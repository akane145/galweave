// proof_kb.rs — 译注库（校对积累知识库）独立 SQLite 存储层
//
// 架构决策：
//   - 独立数据库 `proof-kb.db` 存于用户可写的 `app_data_dir()`（避免 MSI 安装到 Program Files 只读失败，且不与词典库 galweave.db 耦合）；
//   - UUID 主键 + 逐条 revision 乐观锁 + SQLite 显式事务 + busy_timeout；
//   - 提供只读扫描 Obsidian 库 `校对案例/*.md` 的安全边界命令（不修改任何外部笔记）。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

pub struct ProofKbState {
    conn: Mutex<Option<(PathBuf, Connection)>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KbListResponse {
    pub db_path: String,
    pub entries: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KbBatchSummary {
    pub inserted: usize,
    pub updated: usize,
    pub skipped: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianCaseFile {
    pub filename: String,
    pub path: String,
    pub content: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianScanResponse {
    pub files: Vec<ObsidianCaseFile>,
    pub skipped: usize,
    pub truncated: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawKbHeader {
    id: String,
    updated_at: Option<String>,
}

fn next_monotonic_revision(tx: &rusqlite::Transaction<'_>, min_rev: i64) -> Result<i64, String> {
    let cur: i64 = tx
        .query_row("SELECT value FROM kb_meta WHERE key = '__rev_seq__'", [], |r| {
            let s: String = r.get(0)?;
            Ok(s.parse::<i64>().unwrap_or(0))
        })
        .optional()
        .map_err(|e| format!("读取全局修订序列失败: {}", e))?
        .unwrap_or(0);
    let next = cur.max(min_rev - 1) + 1;
    tx.execute(
        "INSERT INTO kb_meta(key, value) VALUES('__rev_seq__', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![next.to_string()],
    )
    .map_err(|e| format!("更新全局修订序列失败: {}", e))?;
    Ok(next)
}

fn open_db_at(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("无法创建译注库目录: {}", e))?;
        }
    }
    let conn = Connection::open(path).map_err(|e| format!("无法打开译注库 {}: {}", path.display(), e))?;
    conn.execute_batch(
        "PRAGMA busy_timeout = 3000;
         PRAGMA synchronous = FULL;
         CREATE TABLE IF NOT EXISTS kb_entries (
           id TEXT PRIMARY KEY,
           revision INTEGER NOT NULL DEFAULT 1,
           payload TEXT NOT NULL,
           updated_at TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_kb_updated_at ON kb_entries(updated_at DESC);
         CREATE TABLE IF NOT EXISTS kb_meta (
           key TEXT PRIMARY KEY,
           value TEXT NOT NULL
         );
         INSERT INTO kb_meta(key, value)
         SELECT '__rev_seq__', CAST(COALESCE(MAX(revision), 0) AS TEXT) FROM kb_entries
         WHERE NOT EXISTS (SELECT 1 FROM kb_meta WHERE key = '__rev_seq__');",
    )
    .map_err(|e| format!("初始化译注库表结构失败: {}", e))?;
    Ok(conn)
}

fn patch_revision_in_json(raw: &str, new_rev: i64) -> Result<(String, String, String), String> {
    let mut val: serde_json::Value = serde_json::from_str(raw).map_err(|e| format!("译注 JSON 格式无效: {}", e))?;
    let obj = val.as_object_mut().ok_or_else(|| "译注记录必须是 JSON 对象".to_string())?;
    let id = obj
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "译注记录缺少有效 id".to_string())?;
    let updated_at = obj
        .get("updatedAt")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    obj.insert("revision".to_string(), serde_json::Value::Number(new_rev.into()));
    let encoded = serde_json::to_string(&val).map_err(|e| format!("序列化译注失败: {}", e))?;
    Ok((id, updated_at, encoded))
}

fn save_entry_in_conn(conn: &mut Connection, entry_json: &str, expected_revision: Option<i64>) -> Result<String, String> {
    let header: RawKbHeader = serde_json::from_str(entry_json).map_err(|e| format!("译注 JSON 无效: {}", e))?;
    if header.id.trim().is_empty() {
        return Err("译注记录缺少有效 id".into());
    }
    let tx = conn.transaction().map_err(|e| format!("开启译注保存事务失败: {}", e))?;
    let cur_rev: Option<i64> = tx
        .query_row("SELECT revision FROM kb_entries WHERE id = ?1", params![header.id], |r| r.get(0))
        .optional()
        .map_err(|e| format!("查询译注版本失败: {}", e))?;

    let next_rev = match expected_revision {
        None => {
            if cur_rev.is_some() {
                return Err("KB_CONFLICT: 译注库中已存在同 ID 条目".into());
            }
            next_monotonic_revision(&tx, 1)?
        }
        Some(exp) => match cur_rev {
            Some(c) if c == exp => next_monotonic_revision(&tx, c + 1)?,
            _ => return Err("KB_CONFLICT: 该译注已被其他窗口修改或删除，请刷新后重试".into()),
        },
    };

    let (id, updated_at, encoded) = patch_revision_in_json(entry_json, next_rev)?;
    let ts = if updated_at.is_empty() {
        header.updated_at.unwrap_or_default()
    } else {
        updated_at
    };
    tx.execute(
        "INSERT INTO kb_entries(id, revision, payload, updated_at) VALUES(?1, ?2, ?3, ?4)
         ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, payload = excluded.payload, updated_at = excluded.updated_at",
        params![id, next_rev, encoded, ts],
    )
    .map_err(|e| format!("写入译注记录失败: {}", e))?;
    tx.commit().map_err(|e| format!("提交译注保存事务失败: {}", e))?;
    Ok(encoded)
}

fn delete_entry_in_conn(conn: &mut Connection, id: &str, expected_revision: Option<i64>) -> Result<bool, String> {
    let tx = conn.transaction().map_err(|e| format!("开启删除事务失败: {}", e))?;
    let cur_rev: Option<i64> = tx
        .query_row("SELECT revision FROM kb_entries WHERE id = ?1", params![id], |r| r.get(0))
        .optional()
        .map_err(|e| format!("查询待删除译注失败: {}", e))?;
    let Some(c) = cur_rev else {
        tx.commit().map_err(|e| e.to_string())?;
        return Ok(false);
    };
    if let Some(exp) = expected_revision {
        if c != exp {
            return Err("KB_CONFLICT: 该译注已被修改，已中止删除，请刷新后重试".into());
        }
    }
    let _ = next_monotonic_revision(&tx, c)?;
    tx.execute("DELETE FROM kb_entries WHERE id = ?1", params![id])
        .map_err(|e| format!("删除译注失败: {}", e))?;
    tx.commit().map_err(|e| format!("提交删除事务失败: {}", e))?;
    Ok(true)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConditionalUpsertItem {
    pub entry_json: String,
    pub expected_revision: Option<i64>,
}

fn batch_upsert_in_conn(
    conn: &mut Connection,
    entries_json: &[String],
    skip_existing: bool,
) -> Result<KbBatchSummary, String> {
    let tx = conn.transaction().map_err(|e| format!("开启批量导入事务失败: {}", e))?;
    let mut inserted = 0usize;
    let mut updated = 0usize;
    let mut skipped = 0usize;

    for raw in entries_json {
        let Ok(header) = serde_json::from_str::<RawKbHeader>(raw) else {
            skipped += 1;
            continue;
        };
        if header.id.trim().is_empty() {
            skipped += 1;
            continue;
        }
        let cur_rev: Option<i64> = tx
            .query_row("SELECT revision FROM kb_entries WHERE id = ?1", params![header.id], |r| r.get(0))
            .optional()
            .map_err(|e| format!("批量查询版本失败: {}", e))?;
        let next_rev = match cur_rev {
            Some(_) if skip_existing => {
                skipped += 1;
                continue;
            }
            Some(c) => {
                updated += 1;
                next_monotonic_revision(&tx, c + 1)?
            }
            None => {
                inserted += 1;
                next_monotonic_revision(&tx, 1)?
            }
        };
        let (id, updated_at, encoded) = patch_revision_in_json(raw, next_rev)?;
        tx.execute(
            "INSERT INTO kb_entries(id, revision, payload, updated_at) VALUES(?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, payload = excluded.payload, updated_at = excluded.updated_at",
            params![id, next_rev, encoded, updated_at],
        )
        .map_err(|e| format!("批量写入译注失败: {}", e))?;
    }

    tx.commit().map_err(|e| format!("提交批量导入事务失败: {}", e))?;
    Ok(KbBatchSummary { inserted, updated, skipped })
}

fn batch_save_conditional_in_conn(
    conn: &mut Connection,
    items: &[ConditionalUpsertItem],
) -> Result<KbBatchSummary, String> {
    let tx = conn.transaction().map_err(|e| format!("开启导回事务失败: {}", e))?;
    let mut inserted = 0usize;
    let mut updated = 0usize;
    let mut skipped = 0usize;

    for item in items {
        let header: RawKbHeader = serde_json::from_str(&item.entry_json).map_err(|e| format!("译注 JSON 无效: {}", e))?;
        if header.id.trim().is_empty() {
            return Err("译注记录缺少有效 id".into());
        }
        let cur_rev: Option<i64> = tx
            .query_row("SELECT revision FROM kb_entries WHERE id = ?1", params![header.id], |r| r.get(0))
            .optional()
            .map_err(|e| format!("查询译注版本失败: {}", e))?;
        let next_rev = match item.expected_revision {
            None => {
                if cur_rev.is_some() {
                    skipped += 1;
                    continue;
                }
                inserted += 1;
                next_monotonic_revision(&tx, 1)?
            }
            Some(exp) => match cur_rev {
                Some(c) if c == exp => {
                    updated += 1;
                    next_monotonic_revision(&tx, c + 1)?
                }
                _ => {
                    skipped += 1;
                    continue;
                }
            },
        };
        let (id, updated_at, encoded) = patch_revision_in_json(&item.entry_json, next_rev)?;
        tx.execute(
            "INSERT INTO kb_entries(id, revision, payload, updated_at) VALUES(?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, payload = excluded.payload, updated_at = excluded.updated_at",
            params![id, next_rev, encoded, updated_at],
        )
        .map_err(|e| format!("写入译注记录失败: {}", e))?;
    }

    tx.commit().map_err(|e| format!("提交导回事务失败: {}", e))?;
    Ok(KbBatchSummary { inserted, updated, skipped })
}

const MAX_OBSIDIAN_SINGLE_BYTES: u64 = 1024 * 1024;
const MAX_OBSIDIAN_TOTAL_BYTES: usize = 32 * 1024 * 1024;
const MAX_OBSIDIAN_FILES: usize = 5000;

fn open_regular_nofollow(path: &Path, expected_parent: &Path) -> Result<fs::File, String> {
    let mut opts = fs::OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        opts.custom_flags(0x0020_0000);
    }
    #[cfg(not(windows))]
    let pre_md = fs::symlink_metadata(path).map_err(|e| format!("读取元数据失败: {}", e))?;
    #[cfg(not(windows))]
    if pre_md.file_type().is_symlink() || !pre_md.file_type().is_file() {
        return Err("跳过符号链接或非普通文件".into());
    }
    let file = opts.open(path).map_err(|e| format!("打开文件失败: {}", e))?;
    let md = file.metadata().map_err(|e| format!("读取句柄元数据失败: {}", e))?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if (md.file_attributes() & 0x0400) != 0 {
            return Err("跳过重解析点/符号链接文件".into());
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if pre_md.dev() != md.dev() || pre_md.ino() != md.ino() {
            return Err("打开期间文件被替换，已跳过".into());
        }
    }
    if !md.is_file() {
        return Err("不是普通文件".into());
    }
    let canon = fs::canonicalize(path).map_err(|e| format!("规范化路径失败: {}", e))?;
    if canon.parent() != Some(expected_parent) {
        return Err("文件路径越界出校对案例目录".into());
    }
    Ok(file)
}

fn verify_cases_dir_handle(cases_dir: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        let dir_file = fs::OpenOptions::new()
            .read(true)
            .custom_flags(0x0220_0000)
            .open(cases_dir)
            .map_err(|e| format!("无法打开校对案例目录句柄: {}", e))?;
        let md = dir_file.metadata().map_err(|e| format!("无法检查目录句柄属性: {}", e))?;
        if (md.file_attributes() & 0x0400) != 0 || !md.is_dir() {
            return Err("校对案例目录是重解析点或非目录，已拒绝读取。".into());
        }
    }
    #[cfg(not(windows))]
    {
        let md = fs::symlink_metadata(cases_dir).map_err(|e| format!("无法检查目录属性: {}", e))?;
        if md.file_type().is_symlink() || !md.file_type().is_dir() {
            return Err("校对案例目录不能是符号链接或普通文件。".into());
        }
    }
    Ok(())
}

fn read_obsidian_cases_in_dir(vault_path: &str) -> Result<ObsidianScanResponse, String> {
    use std::io::Read;
    let root = Path::new(vault_path);
    if !root.is_absolute() || !root.is_dir() || !root.join(".obsidian").is_dir() {
        return Err("请选择有效的 Obsidian 库根目录（包含 .obsidian 文件夹）。".into());
    }
    let canonical_root = fs::canonicalize(root).map_err(|e| format!("无法解析库路径: {}", e))?;
    let cases_dir = root.join("校对案例");
    if !cases_dir.exists() {
        return Ok(ObsidianScanResponse { files: Vec::new(), skipped: 0, truncated: false });
    }
    verify_cases_dir_handle(&cases_dir)?;
    let canonical_cases = fs::canonicalize(&cases_dir).map_err(|e| format!("无法解析校对案例目录: {}", e))?;
    if canonical_cases != canonical_root.join("校对案例") {
        return Err("校对案例目录指向库外，已拒绝读取。".into());
    }

    let mut files = Vec::new();
    let mut skipped = 0usize;
    let mut total_bytes = 0usize;
    let mut truncated = false;
    let rd = fs::read_dir(&canonical_cases).map_err(|e| format!("读取校对案例目录失败: {}", e))?;
    for entry_res in rd {
        let Ok(entry) = entry_res else {
            skipped += 1;
            continue;
        };
        let filename = entry.file_name().to_string_lossy().to_string();
        if !filename.to_ascii_lowercase().ends_with(".md") {
            continue;
        }
        if files.len() >= MAX_OBSIDIAN_FILES || total_bytes >= MAX_OBSIDIAN_TOTAL_BYTES {
            truncated = true;
            break;
        }
        let path = canonical_cases.join(&filename);
        let Ok(file) = open_regular_nofollow(&path, &canonical_cases) else {
            skipped += 1;
            continue;
        };
        let mut buf = Vec::new();
        let read_ok = file.take(MAX_OBSIDIAN_SINGLE_BYTES + 1).read_to_end(&mut buf);
        let Ok(n) = read_ok else {
            skipped += 1;
            continue;
        };
        if (n as u64) > MAX_OBSIDIAN_SINGLE_BYTES {
            skipped += 1;
            continue;
        }
        if total_bytes.saturating_add(n) > MAX_OBSIDIAN_TOTAL_BYTES {
            truncated = true;
            break;
        }
        let Ok(content) = String::from_utf8(buf) else {
            skipped += 1;
            continue;
        };
        total_bytes += n;
        files.push(ObsidianCaseFile {
            filename,
            path: path.to_string_lossy().into_owned(),
            content,
        });
    }
    Ok(ObsidianScanResponse { files, skipped, truncated })
}

impl ProofKbState {
    pub fn new() -> Self {
        Self { conn: Mutex::new(None) }
    }

    fn resolve_db_path(app: &AppHandle) -> Result<PathBuf, String> {
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("无法定位应用数据目录: {}", e))?;
        Ok(dir.join("proof-kb.db"))
    }

    fn with_conn<F, T>(&self, app: &AppHandle, f: F) -> Result<T, String>
    where
        F: FnOnce(&Path, &mut Connection) -> Result<T, String>,
    {
        let mut guard = self.conn.lock().map_err(|_| "译注库锁获取失败".to_string())?;
        if guard.is_none() {
            let path = Self::resolve_db_path(app)?;
            let conn = open_db_at(&path)?;
            *guard = Some((path, conn));
        }
        let (path, conn) = guard.as_mut().unwrap();
        f(path, conn)
    }
}

#[tauri::command]
pub fn proof_kb_list(app: AppHandle, state: State<'_, ProofKbState>) -> Result<KbListResponse, String> {
    state.with_conn(&app, |path, conn| {
        let mut stmt = conn
            .prepare("SELECT payload FROM kb_entries ORDER BY updated_at DESC")
            .map_err(|e| format!("准备译注列表查询失败: {}", e))?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| format!("读取译注列表失败: {}", e))?;
        let mut entries = Vec::new();
        for row in rows {
            let payload = row.map_err(|e| format!("读取译注行损坏或失败: {}", e))?;
            entries.push(payload);
        }
        Ok(KbListResponse {
            db_path: path.to_string_lossy().into_owned(),
            entries,
        })
    })
}

#[tauri::command]
pub fn proof_kb_save(
    app: AppHandle,
    state: State<'_, ProofKbState>,
    entry_json: String,
    expected_revision: Option<i64>,
) -> Result<String, String> {
    state.with_conn(&app, |_path, conn| save_entry_in_conn(conn, &entry_json, expected_revision))
}

#[tauri::command]
pub fn proof_kb_delete(
    app: AppHandle,
    state: State<'_, ProofKbState>,
    id: String,
    expected_revision: Option<i64>,
) -> Result<bool, String> {
    state.with_conn(&app, |_path, conn| delete_entry_in_conn(conn, &id, expected_revision))
}

#[tauri::command]
pub fn proof_kb_batch_upsert(
    app: AppHandle,
    state: State<'_, ProofKbState>,
    entries_json: Vec<String>,
    skip_existing: Option<bool>,
) -> Result<KbBatchSummary, String> {
    state.with_conn(&app, |_path, conn| {
        batch_upsert_in_conn(conn, &entries_json, skip_existing.unwrap_or(false))
    })
}

#[tauri::command]
pub fn proof_kb_batch_save_conditional(
    app: AppHandle,
    state: State<'_, ProofKbState>,
    items: Vec<ConditionalUpsertItem>,
) -> Result<KbBatchSummary, String> {
    state.with_conn(&app, |_path, conn| batch_save_conditional_in_conn(conn, &items))
}

#[tauri::command]
pub fn proof_kb_meta_get(app: AppHandle, state: State<'_, ProofKbState>, key: String) -> Result<Option<String>, String> {
    state.with_conn(&app, |_path, conn| {
        conn.query_row("SELECT value FROM kb_meta WHERE key = ?1", params![key], |r| r.get(0))
            .optional()
            .map_err(|e| format!("读取译注库配置失败: {}", e))
    })
}

#[tauri::command]
pub fn proof_kb_meta_set(
    app: AppHandle,
    state: State<'_, ProofKbState>,
    key: String,
    value: String,
) -> Result<(), String> {
    state.with_conn(&app, |_path, conn| {
        conn.execute(
            "INSERT INTO kb_meta(key, value) VALUES(?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(|e| format!("保存译注库配置失败: {}", e))?;
        Ok(())
    })
}

#[tauri::command]
pub fn proof_kb_read_obsidian_cases(vault_path: String) -> Result<ObsidianScanResponse, String> {
    read_obsidian_cases_in_dir(&vault_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db(tag: &str) -> (PathBuf, Connection) {
        let dir = std::env::temp_dir().join(format!("galweave-kb-test-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let p = dir.join("proof-kb.db");
        let conn = open_db_at(&p).unwrap();
        (dir, conn)
    }

    #[test]
    fn optimistic_revision_lock_blocks_stale_writes_and_deletes() {
        let (dir, mut conn) = temp_db("revlock");
        let raw = r#"{"id":"01234567-89ab-4def-8123-456789abcdef","type":"case","original":"a","after":"b","updatedAt":"2026-12-02T00:00:00Z"}"#;
        let saved1 = save_entry_in_conn(&mut conn, raw, None).unwrap();
        assert!(saved1.contains("\"revision\":1"));
        assert!(save_entry_in_conn(&mut conn, raw, None).unwrap_err().contains("KB_CONFLICT"));

        let saved2 = save_entry_in_conn(&mut conn, &saved1, Some(1)).unwrap();
        assert!(saved2.contains("\"revision\":2"));
        assert!(save_entry_in_conn(&mut conn, &saved1, Some(1)).unwrap_err().contains("KB_CONFLICT"));
        assert!(delete_entry_in_conn(&mut conn, "01234567-89ab-4def-8123-456789abcdef", Some(1)).unwrap_err().contains("KB_CONFLICT"));
        assert!(delete_entry_in_conn(&mut conn, "01234567-89ab-4def-8123-456789abcdef", Some(2)).unwrap());
        // 删除后重建同 UUID 必须分配新的单调递增修订号（>2），阻断旧窗口 rev.1 误命中
        let recreated = save_entry_in_conn(&mut conn, raw, None).unwrap();
        assert!(recreated.contains("\"revision\":4"));
        assert!(save_entry_in_conn(&mut conn, &recreated, Some(1)).unwrap_err().contains("KB_CONFLICT"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn batch_upsert_and_obsidian_readonly_scan() {
        let (dir, mut conn) = temp_db("batch");
        let items = vec![
            r#"{"id":"11111111-1111-4111-8111-111111111111","updatedAt":"2026-12-02T01:00:00Z"}"#.to_string(),
            r#"{"id":"11111111-1111-4111-8111-111111111111","updatedAt":"2026-12-02T02:00:00Z"}"#.to_string(),
            "not-json".to_string(),
        ];
        let summary = batch_upsert_in_conn(&mut conn, &items, true).unwrap();
        assert_eq!(summary.inserted, 1);
        assert_eq!(summary.updated, 0);
        assert_eq!(summary.skipped, 2);

        let vault = dir.join("vault");
        fs::create_dir_all(vault.join(".obsidian")).unwrap();
        fs::create_dir_all(vault.join("校对案例")).unwrap();
        fs::write(vault.join("校对案例").join("sample.md"), "---\ngalnote: 1\n---\n").unwrap();
        let scan = read_obsidian_cases_in_dir(vault.to_str().unwrap()).unwrap();
        assert_eq!(scan.files.len(), 1);
        assert_eq!(scan.files[0].filename, "sample.md");
        let _ = fs::remove_dir_all(&dir);
    }
}

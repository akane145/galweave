<div align="center">
  <img src="src-tauri/icons/128x128.png" width="72" height="72" alt="Galweave" />
  <h1>Galweave</h1>
  <p>面向视觉小说（Galgame）日译中与校对的本地工作台</p>
  <p>
    <a href="https://github.com/akane145/galweave/releases/latest">
      <img src="https://img.shields.io/github/v/release/akane145/galweave?display_name=tag&style=flat-square" alt="Release" />
    </a>
    <img src="https://img.shields.io/badge/Platform-Windows%20x64%20%7C%20Browser-0078D4?style=flat-square" alt="Platform" />
    <a href="LICENSE">
      <img src="https://img.shields.io/github/license/akane145/galweave?style=flat-square" alt="License" />
    </a>
  </p>
</div>

Galweave 专注视觉小说台本的逐行翻译与校对。数据完全本地存储，提供 **Windows 桌面版**、零机翻入口的 **NoMT 纯净版**，以及打开即用的 **单文件 HTML 版**。

## 下载

前往 [GitHub Releases](https://github.com/akane145/galweave/releases/latest) 下载：

| 版本 | 说明 |
|---|---|
| `Galweave_*_x64-setup.exe` / `.msi` | Windows 安装版（推荐，支持完整桌面能力） |
| `Galweave_*_x64.exe` | Windows 免安装便携版 |
| `Galweave_NoMT_*` | 无机翻纯净版（完全移除机翻功能，适合纯人工翻译与校对） |
| `Galweave_*_single.html` | 单文件网页版，双击即可在浏览器运行 |

## 主要功能

- **多格式兼容与安全写回**：原文只读，保护引擎控制符与原文件编码（UTF-8 / Shift-JIS / UTF-16 等）；支持 `☆/★` 文本、双语/单语 JSON 脚本及离线自定义格式向导，带外改冲突检测、自动保存与版本快照。
- **台本编辑体验**：区分对白、旁白与人名行，支持纵排/双栏切换、字位折行预览、编码字节计量与纯键盘连续编辑。
- **查词、术语与语料**：支持 MDX/MDD（桌面端内存映射，流畅加载大型离线词典）、JSON、HTTP 词典，划词即查并自动还原日语活用形；内置术语人设管理、按说话人隔离的翻译记忆（TM）与参考语料检索。
- **系统化校对**：支持待校对/问题/定稿队列、**按角色通读**、自动 QA（术语、控制符、标点、假名残留等）、跨文件搜索与同源异译排查、批注对比及 Markdown 校对报告导出。
- **可选 AI 辅助（标准版）**：支持通用大模型（结合上下文与角色人设）与本地翻译模型接口，支持单行试译与批量任务（优先套用 TM、不覆盖人工修改）。
- **交付与扩展**：支持原格式回写、双语、纯译文、CSV、Markdown 批量导出与 `.galweave.json` 跨设备迁移；内置译注库，支持外部笔记库联动与制卡接口，仓库另附可独立使用的[编辑器辅助扩展](vscode-extension/README.md)。

## 本地数据

桌面版数据保存在源文件同目录的 `.galweave/` 中，浏览器版保存在本地 IndexedDB。无账号、无云端上传，仅在主动使用在线机翻或 HTTP 词典时联网。

## 文档

- [使用指南](docs/USER_GUIDE.md)
- [词典插件格式](docs/dictionary-plugins.md)
- [笔记库联动说明](docs/obsidian-integration.md)
- [开发说明](docs/DEVELOPMENT.md)
- [更新日志](CHANGELOG.md)

## 从源码构建

需要 Node.js 20.19+（或 22.12+）、Rust stable，以及 Windows C++ Build Tools 与 WebView2。

```sh
npm ci
npm run tauri -- dev                     # 桌面开发模式
npm test && npm run lint                 # 测试与检查
npm run tauri -- build --bundles nsis    # 构建 Windows 标准安装包
npm run tauri:build:no-mt                # 构建无机翻纯净版
npm run build:html                       # 构建单文件 HTML 版（dist-single/index.html）
```

## 开源协议

[MIT License](LICENSE)

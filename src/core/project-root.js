/** Normalize separators for storage keys while preserving spelling and drive roots. */
export function normalizePath(path) {
  if (!path) return '';
  const unified = String(path).replace(/\\/g, '/');
  if (unified === '/' || /^[A-Za-z]:\/+$/.test(unified)) return unified.slice(0, unified === '/' ? 1 : 3);
  return unified.replace(/\/+$/, '');
}

export function dirnameOf(filePath) {
  const path = normalizePath(filePath);
  const idx = path.lastIndexOf('/');
  if (idx < 0) return null;
  if (idx === 0) return '/';
  const head = path.slice(0, idx);
  return /^[A-Za-z]:$/.test(head) ? `${head}/` : head;
}

function pathRoot(path) {
  return path.match(/^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+|\/)/)?.[0] || '';
}

// Resolve dot segments for containment without changing existing per-file storage keys.
function projectPath(path) {
  const normalized = normalizePath(path);
  if (!normalized) return '';
  const root = pathRoot(normalized);
  const parts = [];
  for (const part of normalized.slice(root.length).split('/')) {
    if (!part || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.length && parts.at(-1) !== '..') parts.pop();
    else if (!root) parts.push(part);
  }
  if (!parts.length) return root;
  return (root && !root.endsWith('/') ? `${root}/` : root) + parts.join('/');
}

export function isPathInsideDir(filePath, dirPath) {
  const file = projectPath(filePath);
  const dir = projectPath(dirPath);
  if (!file || !dir) return false;
  const prefix = dir.endsWith('/') ? dir : `${dir}/`;
  if (/^(?:[A-Za-z]:\/|\/\/)/.test(dir)) {
    return file.length > prefix.length && file.toLowerCase().startsWith(prefix.toLowerCase());
  }
  return file.length > prefix.length && file.startsWith(prefix);
}

export function resolveProjectRootForPath(filePath, { openFolderPath, probedRoot } = {}) {
  if (isPathInsideDir(filePath, openFolderPath)) return projectPath(openFolderPath);
  if (isPathInsideDir(filePath, probedRoot)) return projectPath(probedRoot);
  return dirnameOf(filePath);
}

export function relativeProjectPath(filePath, rootDir) {
  const file = projectPath(filePath);
  if (!isPathInsideDir(filePath, rootDir)) return file.split('/').pop() || '';
  const root = projectPath(rootDir);
  return file.slice(root.endsWith('/') ? root.length : root.length + 1);
}

/** Return up to maxLevels directories, starting with dirPath and stopping at its root. */
export function ancestorDirs(dirPath, maxLevels = 4) {
  const dirs = [];
  let dir = projectPath(dirPath);
  while (dir && dirs.length < maxLevels) {
    dirs.push(dir);
    if (dir === pathRoot(dir)) break;
    dir = dirnameOf(dir);
  }
  return dirs;
}

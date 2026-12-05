import { normalizeSessionSnapshot } from '../core/session-resume.js';

const STORAGE_KEY = 'gw_last_session_v1';
let lastSession = $state.raw(null);
let startupSession = null;
let pending = false;
let timer;

export function loadLastSession() {
  try {
    startupSession = normalizeSessionSnapshot(localStorage.getItem(STORAGE_KEY));
    lastSession = startupSession;
  } catch { /* Storage can be unavailable. */ }
}

export function getLastSession() {
  return lastSession;
}

export function getStartupSession() {
  return startupSession;
}

export function queueSessionSnapshot(snapshot) {
  // Keep the last working session available after the final file is closed.
  if (!snapshot.openDocs.length && (lastSession?.openDocs.length || !snapshot.projectRoot)) return;
  if (lastSession?.projectRoot === snapshot.projectRoot
    && lastSession.activeKey === snapshot.activeKey
    && JSON.stringify(lastSession.openDocs) === JSON.stringify(snapshot.openDocs)) return;

  lastSession = snapshot;
  pending = true;
  clearTimeout(timer);
  timer = setTimeout(flushSessionSnapshot, 250);
}

export function flushSessionSnapshot() {
  clearTimeout(timer);
  if (!pending) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(lastSession));
    pending = false;
  } catch { /* Keep the in-memory session available and retry on exit. */ }
}

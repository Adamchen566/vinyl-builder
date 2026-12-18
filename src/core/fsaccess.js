// 记住用户选过的文件夹（Chromium 的 File System Access API），刷新后不用重新选。
// 别的浏览器没有这个接口，界面会退回到 <input webkitdirectory>。

export const canPickDirectory = () => typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';

/**
 * 走一遍文件夹，返回 [{ name, path, file }]。path 以文件夹自己的名字开头，用「/」分隔。
 * wanted(name) 为真的文件才取；onProgress(done, total) 每 500 个文件回调一次。
 * 最多往下走 maxDepth 层，名字以「.」开头的文件夹（.Trash、.git 这类）不进去；某个子文件夹读不了就跳过它，不影响别的。
 */
export async function walkDirectory(root, wanted = () => true, onProgress, maxDepth = 12) {
  const jobs = [];
  async function walk(dir, prefix, depth) {
    try {
      for await (const [name, h] of dir.entries()) {
        if (h.kind === 'directory') { if (depth < maxDepth && !name.startsWith('.')) await walk(h, prefix + name + '/', depth + 1); }
        else if (wanted(name)) jobs.push({ h, name, path: prefix + name });
      }
    } catch (e) { if (depth === 0) throw e; }
  }
  await walk(root, (root.name || 'folder') + '/', 0);
  const out = new Array(jobs.length);
  let next = 0, done = 0;
  await Promise.all(Array.from({ length: Math.min(16, jobs.length) }, async () => {
    while (next < jobs.length) {
      const i = next++, j = jobs[i];
      try { out[i] = { name: j.name, path: j.path, file: await j.h.getFile() }; } catch (e) { out[i] = null; }
      if (onProgress && ++done % 500 === 0) onProgress(done, jobs.length);
    }
  }));
  return out.filter(Boolean);
}

/** 读权限：'granted'（可以直接读）、'prompt'（要用户点一下）、'denied'。 */
export async function permissionOf(handle, ask = false) {
  try {
    if (typeof handle.queryPermission !== 'function') return 'granted';
    let p = await handle.queryPermission({ mode: 'read' });
    if (p === 'prompt' && ask) p = await handle.requestPermission({ mode: 'read' });
    return p;
  } catch (e) { return 'denied'; }
}

// ---------- 文件夹句柄存在 IndexedDB 里 ----------
const DB = 'vinyl-builder', STORE = 'folders';
function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const db = await open();
  try {
    return await new Promise((res, rej) => {
      const t = db.transaction(STORE, mode), req = fn(t.objectStore(STORE));
      t.oncomplete = () => res(req && req.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  } finally { db.close(); }
}
export async function saveHandle(name, handle) { try { await tx('readwrite', s => s.put(handle, name)); return true; } catch (e) { return false; } }
export async function loadHandles() {
  try {
    const db = await open();
    try {
      return await new Promise((res, rej) => {
        const out = [], cur = db.transaction(STORE, 'readonly').objectStore(STORE).openCursor();
        cur.onsuccess = () => { const c = cur.result; if (!c) { res(out); return; } out.push({ name: c.key, handle: c.value }); c.continue(); };
        cur.onerror = () => rej(cur.error);
      });
    } finally { db.close(); }
  } catch (e) { return []; }
}
export async function clearHandles() { try { await tx('readwrite', s => s.clear()); } catch (e) {} }

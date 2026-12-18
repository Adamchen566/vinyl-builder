// 存在浏览器里的记录、备份文件里的内容，用之前先过一遍：类型不对的丢掉，缺的补齐。
// 备份文件可能是别人给的，也可能被手改过，里面的东西不能原样拿来用（尤其是歌曲 id：它会被写进页面）。
import { PRESETS, DEFAULT_PRESET, presetOf } from './presets.js';

/** 一个没有原型的空对象。用它当「歌手名 → 数据」的表，名叫 constructor、toString 的歌手就和别的歌手一样。 */
export const dict = () => Object.create(null);

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
/** 对象的键 → 歌曲 id：非零的整数才算，「1e3」「01」「1.0」这类写法不认。 */
const idOf = k => { const n = Number(k); return Number.isSafeInteger(n) && n !== 0 && String(n) === String(k) ? n : null; };
const text = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const names = (v, max = 20000) => (Array.isArray(v) ? [...new Set(v.map(x => text(x)).filter(Boolean))].slice(0, max) : []);
const num = (v, lo, hi, dflt) => (typeof v === 'number' && isFinite(v) && v >= lo && v <= hi ? v : dflt);

/** 一首歌：{ id, n, ar, al, dt, at?, year?, nid?, no?, local? }。不像样的返回 null。 */
export function cleanSong(x, local = false) {
  if (!isObj(x)) return null;
  const id = Number.isSafeInteger(x.id) && x.id !== 0 ? x.id : null;
  const n = text(x.n), ar = names(x.ar, 20);
  if (id == null || !n || !ar.length) return null;
  const s = { id, n, ar, al: text(x.al), dt: Math.round(num(x.dt, 0, 24 * 3600 * 1000, 0)) };
  if (Number.isInteger(x.year) && x.year > 0 && x.year < 3000) s.year = x.year;
  if (local) {
    s.ar = [ar[0]]; s.al = s.al || '单曲'; s.year = s.year || null;
    s.no = Math.round(num(x.no, 0, 1e6, 0)); s.local = 1;
  } else {
    if (typeof x.at === 'number' && isFinite(x.at)) s.at = x.at;
    if (Number.isSafeInteger(x.nid) && x.nid > 0) s.nid = x.nid;
  }
  return s;
}

/** 歌单：{ name, songs, demo? }。没有可用的歌返回 null。 */
export function cleanPlaylist(raw) {
  if (!isObj(raw) || !Array.isArray(raw.songs)) return null;
  const seen = new Set(), songs = [];
  for (const x of raw.songs.slice(0, 50000)) {
    const s = cleanSong(x);
    if (!s || seen.has(s.id)) continue;
    seen.add(s.id); songs.push(s);
  }
  if (!songs.length) return null;
  const pl = { name: text(raw.name, 80) || '我的歌单', songs };
  if (raw.demo === true) pl.demo = true;
  return pl;
}

const FILTERS = ['all', 'todo', 'done', 'rec', 'fav', 'folder'], SORTS = ['liked', 'old', 'rating', 'dur'];

/** 听歌记录、评分、唱片、设置。传进来什么都行，返回一份结构完整的。 */
export function cleanState(raw) {
  const o = isObj(raw) ? raw : {};
  const S = { listened: dict(), rating: dict(), records: dict(), settings: {}, localSongs: dict(), lyricOffset: dict() };
  const each = (v, fn) => { if (isObj(v)) for (const k of Object.keys(v)) fn(k, v[k]); };

  each(o.listened, (k, v) => {
    const id = idOf(k); if (id == null || !isObj(v)) return;
    const sec = num(v.sec, 0, 1e6, 0), done = v.done === true;
    if (sec > 0 || done) S.listened[id] = { sec, done };
  });
  each(o.rating, (k, v) => { const id = idOf(k); if (id != null && Number.isInteger(v) && v >= 1 && v <= 5) S.rating[id] = v; });
  each(o.lyricOffset, (k, v) => { const id = idOf(k), n = num(v, -600, 600, 0); if (id != null && n) S.lyricOffset[id] = Math.round(n * 10) / 10; });
  each(o.localSongs, (k, v) => { const id = idOf(k), s = cleanSong(v, true); if (id != null && s && s.id === id) S.localSongs[id] = s; });
  each(o.records, (k, v) => {
    const a = text(k); if (!a || a !== k || !isObj(v)) return;
    const used = new Set();
    const side = list => (Array.isArray(list) ? list : []).filter(id => Number.isSafeInteger(id) && id !== 0 && !used.has(id) && used.add(id)).slice(0, 500);
    const A = side(v.A), B = side(v.B);
    if (A.length || B.length) S.records[a] = { A, B };
  });

  const st = isObj(o.settings) ? o.settings : {};
  const preset = presetOf(st.preset) ? st.preset : DEFAULT_PRESET;
  S.settings = {
    preset,
    limit: num(st.limit, 1, 120, presetOf(preset).minutes),
    gap: Math.round(num(st.gap, 0, 10, 3)),
    volume: Math.round(num(st.volume, 0, 100, 80)),
    muted: st.muted === true,
  };
  S.pinned = names(o.pinned);
  S.folderArtists = names(o.folderArtists);
  S.localArtists = names(o.localArtists);
  S.folderOff = names(o.folderOff);
  S.localFolders = names(Array.isArray(o.localFolders) ? o.localFolders : text(o.localFolder) ? [o.localFolder] : [], 50);
  S.current = text(o.current) || null;
  S.filter = FILTERS.includes(o.filter) ? o.filter : 'all';
  S.sort = SORTS.includes(o.sort) ? o.sort : 'liked';
  if (typeof o.helpHidden === 'boolean') S.helpHidden = o.helpHidden;
  S.lyricsOpen = o.lyricsOpen === true;
  return S;
}

/**
 * 读过的文件时长：{ 键: [秒, 年份, 校验值?] }。键和校验值是两个不同的哈希，两个都对上才算同一个文件；
 * 1.0 版存的只有前两项，照样认。
 */
export function cleanDurations(raw) {
  const out = dict();
  if (!isObj(raw)) return out;
  for (const k of Object.keys(raw)) {
    const v = raw[k];
    if (idOf(k) == null || !Array.isArray(v)) continue;
    const dur = num(v[0], 0.1, 24 * 3600, 0); if (!dur) continue;
    const e = [dur, Number.isInteger(v[1]) && v[1] > 0 && v[1] < 3000 ? v[1] : 0];
    if (Number.isSafeInteger(v[2])) e.push(v[2]);
    out[k] = e;
  }
  return out;
}

/**
 * 两个标签页差不多同时改了记录时用：以另一边刚存下的（theirs）为底，这边从上次对齐（base）以后改过的条目用这边的。
 * 三份都得是 cleanState 出来的；改的是 theirs，也返回它。只管要存下来的记录，
 * 看哪位歌手、怎么筛选排序这些各个标签页各管各的，本地歌曲清单另外存，都不在这里。
 */
export function mergeState(base, mine, theirs) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  for (const k of ['listened', 'rating', 'lyricOffset', 'records']) {
    for (const id of new Set(Object.keys(base[k]).concat(Object.keys(mine[k])))) {
      if (same(base[k][id], mine[k][id])) continue;      // 这一条这边没动过
      if (has(mine[k], id)) theirs[k][id] = mine[k][id]; else delete theirs[k][id];
    }
  }
  for (const k of ['settings', 'pinned', 'folderArtists', 'localArtists', 'folderOff', 'localFolders']) {
    if (!same(base[k], mine[k])) theirs[k] = mine[k];
  }
  return theirs;
}

/** 这个文件像不像本工具的备份：至少要有听歌记录和唱片两个表。 */
export const looksLikeBackup = o => isObj(o) && isObj(o.listened) && isObj(o.records);

export { PRESETS };

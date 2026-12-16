// 导入歌单：把 JSON 或一段文字变成内部用的歌单，再算出歌手排行。
import { nz, hashId, splitDash } from './text.js';
import { splitArtists } from './library.js';

/** 「4:32」「1:02:03」「272」（秒）→ 秒数；认不出返回 0。 */
export function parseDuration(v) {
  if (typeof v === 'number') return v > 0 && isFinite(v) ? v : 0;
  const t = String(v || '').trim();
  const m = t.match(/^(?:(\d{1,2}):)?(\d{1,3}):(\d{2})$/);
  if (m) return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]);
  return /^\d+(\.\d+)?$/.test(t) ? +t : 0;
}

const str = v => (v == null ? '' : String(v).trim());
const artistList = v => (Array.isArray(v) ? v.map(str).filter(Boolean) : str(v) ? splitArtists(str(v).replace(/\s*\/\s*/g, ',')) : []);

/**
 * 各种来源 → 内部歌单 { name, songs: [{ id, n, ar, al, dt, at?, year?, nid? }] }，dt 是毫秒，0 表示不知道时长。
 * 认三种写法：
 *   1. 本工具的格式：{ name, songs: [{ title, artists, album, duration | durationSec | durationMs, id?, neteaseId?, addedAt?, year? }] }
 *   2. 直接一个歌曲数组
 *   3. 旧的紧凑格式：{ songs: [{ id, n, ar, al, dt, at }] }，也认前面带着 window.PLAYLIST_DATA = 的
 * 返回 { playlist, dropped, noDuration }：dropped 是缺歌名或歌手被丢掉的条数。
 */
export function normalizePlaylist(raw, fallbackName = '导入的歌单') {
  let o = raw;
  if (typeof o === 'string') o = JSON.parse(o.trim().replace(/^window\.PLAYLIST_DATA\s*=\s*/, '').replace(/;\s*$/, ''));
  const list = Array.isArray(o) ? o : o && Array.isArray(o.songs) ? o.songs : null;
  if (!list) throw new Error('没有找到歌曲列表（需要一个数组，或者带 songs 的对象）');
  const songs = [], seen = new Map();
  let dropped = 0, noDuration = 0;
  for (const x of list) {
    if (!x || typeof x !== 'object') { dropped++; continue; }
    const title = str(x.title ?? x.n ?? x.name), ar = artistList(x.artists ?? x.ar ?? x.artist);
    if (!title || !ar.length) { dropped++; continue; }
    const legacy = x.n != null && x.title == null;
    let dt = x.durationMs ?? x.dt;
    if (dt == null && x.durationSec != null) dt = x.durationSec * 1000;
    if (dt == null && x.duration != null) dt = parseDuration(x.duration) * 1000;
    dt = Math.max(0, Math.round(+dt || 0));
    // 自带正整数 id 的沿用；没有的按「歌手 + 歌名 + 专辑」算一个固定的负数 id，同一首歌每次导入都一样
    const sig = ar.map(nz).join('/') + ':' + nz(title) + ':' + nz(str(x.album ?? x.al));
    let id = Number.isInteger(x.id) && x.id > 0 ? x.id : hashId('pl:' + sig);
    if (seen.get(id) === sig) continue;            // 同一首歌写了两遍
    while (seen.has(id)) id = id > 0 ? id + 1 : id - 1;   // 极少见：两首不同的歌算出了同一个 id
    seen.set(id, sig);
    const s = { id, n: title, ar, al: str(x.album ?? x.al), dt };
    const at = x.addedAt ?? x.at; if (typeof at === 'number') s.at = at;
    if (Number.isInteger(x.year)) s.year = x.year;
    const nid = x.neteaseId ?? (legacy && id > 0 ? id : null); if (Number.isInteger(nid) && nid > 0) s.nid = nid;
    if (!dt) noDuration++;
    songs.push(s);
  }
  if (!songs.length) throw new Error('列表里没有可用的歌（每首至少要有歌名和歌手）');
  const name = str(!Array.isArray(o) && o.name) || fallbackName;
  return { playlist: { name, songs }, dropped, noDuration };
}

// ---------- 文字 / 表格 ----------

function csvRow(line, sep) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === sep) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map(x => x.trim());
}
const COLS = {
  title: /^(歌名|歌曲|歌曲名|标题|曲名|title|name|track( name)?|song)$/i,
  artist: /^(歌手|艺人|艺术家|演唱|artists?|artist name\(s\)|singer)$/i,
  album: /^(专辑|专辑名|album( name)?)$/i,
  duration: /^(时长|长度|duration|time|length|duration \(ms\)|duration_ms)$/i,
};

/**
 * 一段文字 → [{ title, artists, album, duration（秒） }]。
 * 带表头的表格（逗号或制表符分隔，表头里有「歌名 / title」和「歌手 / artist」）按列读；
 * 否则每行一首，用「 - 」分开：歌名 - 歌手 [- 专辑] [- 4:32]。order 为 'artist-title' 时前两段对调。
 * 返回 { songs, skipped }：skipped 是认不出来的行。
 */
export function parseSongText(text, order = 'title-artist') {
  const lines = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
  const songs = [], skipped = [];
  if (!lines.length) return { songs, skipped };
  const sep = lines[0].includes('\t') ? '\t' : ',';
  const head = csvRow(lines[0], sep);
  const col = k => head.findIndex(h => COLS[k].test(h));
  if (head.length >= 2 && col('title') >= 0 && col('artist') >= 0) {
    const ti = col('title'), ai = col('artist'), li = col('album'), di = col('duration');
    const ms = di >= 0 && /ms/i.test(head[di]);
    lines.slice(1).forEach(l => {
      const c = csvRow(l, sep);
      if (!c[ti] || !c[ai]) { skipped.push(l); return; }
      const d = di >= 0 ? parseDuration(c[di]) : 0;
      songs.push({ title: c[ti], artists: artistList(c[ai]), album: li >= 0 ? c[li] || '' : '', duration: ms ? d / 1000 : d });
    });
    return { songs, skipped };
  }
  lines.forEach(l => {
    const parts = l.includes('\t') ? l.split('\t').map(p => p.trim()).filter(Boolean) : splitDash(l.replace(/\s+[–—]\s+/g, ' - '));
    let duration = 0;
    if (parts.length > 2 && /^\d{1,3}:\d{2}$/.test(parts[parts.length - 1])) duration = parseDuration(parts.pop());
    if (parts.length < 2) { skipped.push(l); return; }
    const [a, b] = parts, title = order === 'artist-title' ? b : a, artist = order === 'artist-title' ? a : b;
    songs.push({ title, artists: artistList(artist), album: parts[2] || '', duration });
  });
  return { songs, skipped };
}

// ---------- 歌手排行 ----------

/**
 * 歌单里每个歌手有几首：{ count, top, more }。
 * top：首数最多的前 topN 位，和第 topN 位并列的也算进来（并列太多就不算）；more：其余的。
 * 首数一样时，最近收藏过的排前面；没有收藏时间就按在歌单里出现的先后。
 */
export function rankArtists(songs, topN = 10) {
  const count = {}, latest = {};
  songs.forEach((s, i) => s.ar.forEach(a => {
    count[a] = (count[a] || 0) + 1;
    const at = typeof s.at === 'number' ? s.at : -i;
    if (!(latest[a] >= at)) latest[a] = at;
  }));
  const ranked = Object.keys(count).sort((x, y) => count[y] - count[x] || latest[y] - latest[x] || x.localeCompare(y, 'zh'));
  let top = ranked.slice(0, topN);
  if (ranked.length > topN) {
    const tied = ranked.filter(a => count[a] >= count[ranked[topN - 1]]);
    if (tied.length <= topN + 5) top = tied;
  }
  return { count, top, more: ranked.filter(a => !top.includes(a)) };
}

// 导入歌单：把 JSON 或一段文字变成内部用的歌单，再算出歌手排行。
import { nz, hashId, splitDash } from './text.js';
import { splitArtists } from './library.js';

// 光是一个数字的时长按秒算。但没有哪首歌长过 6 小时：比这还大的数字，是把毫秒写进来了
const MS_FROM = 6 * 3600;
const plainSeconds = n => (n > 0 && isFinite(n) ? (n > MS_FROM ? n / 1000 : n) : 0);

/** 「4:32」「1:02:03」「4分32秒」「4m32s」「272」（秒）「272000」（毫秒）→ 秒数；认不出返回 0。 */
export function parseDuration(v) {
  if (typeof v === 'number') return plainSeconds(v);
  const t = String(v || '').trim().slice(0, 40);
  let m = t.match(/^(?:(\d{1,2}):)?(\d{1,3}):(\d{2})$/);
  if (m) return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]);
  m = t.match(/^(?:(\d{1,2})\s*(?:小时|时|h))?\s*(?:(\d{1,3})\s*(?:分钟|分|m|min|['′]))?\s*(?:(\d{1,2})\s*(?:秒|s|sec|["″])?)?$/i);
  if (m && (m[1] || m[2]) ) return (+(m[1] || 0)) * 3600 + (+(m[2] || 0)) * 60 + (+(m[3] || 0));
  m = t.match(/^(\d{1,5})\s*(?:秒|s|sec)$/i);
  if (m) return +m[1];
  return /^\d+(\.\d+)?$/.test(t) ? plainSeconds(+t) : 0;
}

// 歌名、歌手名、专辑名的长度上限：正常的名字远远用不到，挡的是故意塞进来的超长内容
const MAX_TEXT = 200;
const MAX_SONGS = 50000;
const MAX_INPUT = 8 << 20;     // 贴进来的文字最多看 8 MB
const MAX_LINE = 1000;         // 一行最多这么长
const str = (v, max = MAX_TEXT) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');
// 名字里自己带着「/」或逗号的歌手，不能拆开
const WHOLE_NAMES = ['AC/DC', 'Tyler, The Creator', 'Earth, Wind & Fire', 'Emerson, Lake & Palmer', 'Crosby, Stills, Nash & Young',
  'Crosby, Stills & Nash', 'Blood, Sweat & Tears', 'Peter, Paul and Mary', 'Peter, Paul & Mary', 'AC／DC'];
/** 「周杰伦/费玉清」「A, B」「A feat. B」→ 一个个歌手名；数组原样用。 */
export function artistList(v) {
  if (Array.isArray(v)) return [...new Set(v.map(x => str(x)).filter(Boolean))].slice(0, 20);
  let t = str(v, 400); if (!t) return [];
  const kept = [];
  for (const name of WHOLE_NAMES) {
    const i = t.toLowerCase().indexOf(name.toLowerCase());
    if (i >= 0) { kept.push(t.slice(i, i + name.length)); t = t.slice(0, i) + '\u0000' + (kept.length - 1) + '\u0000' + t.slice(i + name.length); }
  }
  const back = x => x.replace(/\u0000(\d+)\u0000/g, (m, n) => kept[+n]);
  return [...new Set(splitArtists(t.replace(/\s*\/\s*/g, ',')).map(back).map(x => x.trim()).filter(Boolean))].slice(0, 20);
}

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
  if (list.length > MAX_SONGS) throw new Error(`歌太多了：一份歌单最多 ${MAX_SONGS} 首`);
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
    dt = Math.round(+dt || 0);
    if (!(dt > 0 && dt < 24 * 3600 * 1000)) dt = 0;
    // 自带正整数 id 的沿用；没有的按「歌手 + 歌名 + 专辑」算一个固定的负数 id，同一首歌每次导入都一样
    const sig = ar.map(nz).join('/') + ':' + nz(title) + ':' + nz(str(x.album ?? x.al));
    // 太大的数字加 1 还是它自己，下面错开 id 的循环会停不下来，所以只认 2^50 以内的
    let id = Number.isSafeInteger(x.id) && x.id > 0 && x.id < 2 ** 50 ? x.id : hashId('pl:' + sig);
    if (seen.get(id) === sig) continue;            // 同一首歌写了两遍
    while (seen.has(id)) id = id > 0 ? id + 1 : id - 1;   // 极少见：两首不同的歌算出了同一个 id
    seen.set(id, sig);
    const s = { id, n: title, ar, al: str(x.album ?? x.al), dt };
    const at = x.addedAt ?? x.at; if (typeof at === 'number' && isFinite(at)) s.at = at;
    if (Number.isInteger(x.year) && x.year > 0 && x.year < 3000) s.year = x.year;
    const nid = x.neteaseId ?? (legacy && id > 0 ? id : null); if (Number.isSafeInteger(nid) && nid > 0) s.nid = nid;
    if (!dt) noDuration++;
    songs.push(s);
  }
  if (!songs.length) throw new Error('列表里没有可用的歌（每首至少要有歌名和歌手）');
  const name = (Array.isArray(o) ? '' : str(o.name, 80)) || fallbackName;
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
  // 一行里连着的空白并成一个（制表符留着，表格要靠它分列）；太长的行不是歌，直接算认不出
  const lines = String(text || '').slice(0, MAX_INPUT).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')
    .map(l => l.replace(/[^\S\t]+/g, ' ').trim()).filter(Boolean).slice(0, MAX_SONGS + 1);
  const songs = [], skipped = [];
  if (!lines.length) return { songs, skipped };
  const sep = lines[0].includes('\t') ? '\t' : ',';
  const head = csvRow(lines[0], sep);
  const col = k => head.findIndex(h => COLS[k].test(h));
  if (head.length >= 2 && col('title') >= 0 && col('artist') >= 0) {
    const ti = col('title'), ai = col('artist'), li = col('album'), di = col('duration');
    const ms = di >= 0 && /ms/i.test(head[di]);
    lines.slice(1).forEach(l => {
      const c = l.length > MAX_LINE ? [] : csvRow(l, sep);
      if (!c[ti] || !c[ai]) { skipped.push(l.slice(0, 80)); return; }
      const d = di < 0 ? 0 : ms ? (parseFloat(c[di]) > 0 ? parseFloat(c[di]) / 1000 : 0) : parseDuration(c[di]);
      songs.push({ title: c[ti], artists: artistList(c[ai]), album: li >= 0 ? c[li] || '' : '', duration: d });
    });
    return { songs, skipped };
  }
  // 「1. 晴天 - 周杰伦」「2、遇见 - 孙燕姿」：每行开头的数字正好一个接一个往上数，才当成序号去掉（「7 Years」不会被误伤）
  const numOf = l => { const m = l.match(/^(\d{1,4})\s*(?:[.、．)）:：]\s*|\s+)(?=\S)/); return m ? [+m[1], m[0].length] : null; };
  const nums = lines.map(numOf);
  const listed = lines.length >= 2 && nums.every((x, i) => x && (i === 0 || x[0] === nums[i - 1][0] + 1));
  lines.forEach((raw, i) => {
    if (raw.length > MAX_LINE) { skipped.push(raw.slice(0, 80)); return; }
    const l = listed ? raw.slice(nums[i][1]) : raw;
    let parts;
    if (l.includes('\t')) parts = l.split('\t').map(p => p.trim()).filter(Boolean);
    else {
      // 两个连着的破折号「——」一定是分隔；单个的长破折号、全角连字符，两边有空格才算
      parts = splitDash(l.replace(/\s*(?:——|—{2,}|－－|――)\s*/g, ' - ').replace(/ [–—－―] | [–—－―]|[–—－―] /g, ' - '));
      // 整行只有一个没带空格的连字符：「十年-陈奕迅」「遇见－孙燕姿」
      if (parts.length < 2) { const one = l.split(/[-–—－―]/); if (one.length === 2 && one[0].trim() && one[1].trim()) parts = one.map(p => p.trim()); }
    }
    let duration = 0;
    // 最后一栏像时长就当时长。纯数字的不算（可能是专辑名「1989」），只写了「3m」「24h」的也不算（更像专辑名）
    if (parts.length > 2) { const last = parts[parts.length - 1], d = parseDuration(last); if (d && /\D/.test(last) && !/^\d+\s*[hm]$/i.test(last)) { duration = d; parts.pop(); } }
    if (parts.length < 2) { skipped.push(raw.slice(0, 80)); return; }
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
  const count = Object.create(null), latest = Object.create(null);   // 不用普通对象：歌手可以叫 constructor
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

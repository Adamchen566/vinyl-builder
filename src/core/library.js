// 本地曲库：从文件路径认出歌手、曲名、专辑，把文件对到歌上。
// 这里只看文件名和路径（entry = { name, path, file }），不读文件内容，也不碰 DOM。
// path 用「/」分隔，第一段是用户选的那个文件夹的名字。
import { nz, stripNo, stripJunk, stripVer, escRe, splitDash, hashId, fmt } from './text.js';

export const PLAYABLE_EXT = ['mp3', 'm4a', 'flac', 'wav', 'ogg', 'aac', 'opus'];
export const LOCAL_ONLY_EXT = ['ncm', 'dsf', 'dff', 'dts', 'ape', 'wma'];   // 认得出是这首歌，但浏览器放不了
export const IMG_EXT = ['jpg', 'jpeg', 'png', 'webp'];
const EXT_RANK = { flac: 3, wav: 2, m4a: 1, mp3: 1 };
/** 不是歌手也不是专辑的文件夹名。 */
export const GENERIC_DIR = /^(vipsongsdownload|downloads?|music|songs?|下载|音乐|歌曲|mp3|flac|cd ?\d*|disc ?\d*)$/i;
const NOT_SONG = /伴奏|instrumental|纯音乐|inst\.|karaoke|\+|＋/i;   // 伴奏、串烧不算
const VER_WORDS = /live|demo|remix|mix|版|rehearsal|version|演唱会|acoustic|伴奏|inst|现场|edit|reprise|remaster|session|piano|unplugged|伴唱|翻唱|original|ideas|take\b|guitar|acappella|a cappella|ballad|extended|orchestra|overture|intro|interlude|outro|prelude|\bver\b/i;
const COVER_NAME = /cover|folder|front|封面/i;

export const extOf = name => { const dot = name.lastIndexOf('.'); return dot < 0 ? '' : name.slice(dot + 1).toLowerCase(); };
export const isAudioExt = ext => PLAYABLE_EXT.includes(ext) || LOCAL_ONLY_EXT.includes(ext);
const stemOf = name => { const dot = name.lastIndexOf('.'); return dot < 0 ? name : name.slice(0, dot); };
const dirsOf = path => path.split('/').slice(0, -1);

// ---------- 把文件对到歌单里的歌 ----------

/**
 * 用歌单里的歌建一个匹配器。songs: [{ id, n: 歌名, ar: [歌手] }]。
 * matchAudio(entry) 返回 null（不是音频）或 { songs, ext, playable, ver, rank }：
 * songs 是对上的歌（可能为空），ver 表示是靠去掉「(Live)」这类后缀才对上的。
 */
export function createMatcher(songs) {
  const byTitle = new Map(), artists = new Set();
  const titles = songs.map(s => [nz(s.n), s]);
  titles.forEach(([k, s]) => {
    if (!byTitle.has(k)) byTitle.set(k, []);
    byTitle.get(k).push(s);
    s.ar.forEach(a => { const ka = nz(a); if (ka.length >= 2) artists.add(ka); });
  });
  const namesArtist = nctx => { for (const a of artists) if (nctx.includes(a)) return true; return false; };

  // 一个文件名主干 → 对得上的歌（ctx 是文件夹路径，用来确认歌手）
  function find(stem, ctx, subDirs) {
    const parts = splitDash(stem);
    if (parts.length >= 2) {
      // 常见的是「歌手 - 歌名」，也兼容「歌名 - 歌手」；歌手也可以只写在文件夹名里
      for (let i = parts.length - 1; i >= 0; i--) {
        const cand = byTitle.get(nz(parts[i])) || [];
        const rest = nz(parts.filter((_, j) => j !== i).join(' ') + ' ' + ctx);
        const found = cand.filter(s => s.ar.some(a => rest.includes(nz(a))));
        if (found.length) return found;
      }
    }
    const k = nz(stem);
    const exact = byTitle.get(k) || [];
    // 文件名里没写歌手：文件夹名里有歌手就只认这个歌手的歌（梁静茹文件夹里的「情歌」不是别人翻唱的那首）
    const nctx = nz(ctx), named = namesArtist(nctx) || subDirs.length > 0;
    const pick = list => { const by = list.filter(s => s.ar.some(a => nctx.includes(nz(a)))); return by.length ? by : (named ? [] : list); };
    if (exact.length) return pick(exact);
    if (k.length >= 2) {
      // 文件名少了最后一个字的情况，如「七里.mp3」→ 七里香
      const pre = pick(titles.filter(([t]) => t.startsWith(k) && t.length - k.length <= 1).map(x => x[1]));
      if (pre.length === 1) return pre;
    }
    return [];
  }

  function matchAudio(entry) {
    const ext = extOf(entry.name);
    if (!isAudioExt(ext) || /\/resource\//i.test(entry.path)) return null;
    const dirs = dirsOf(entry.path), ctx = dirs.join(' ');
    // 根目录下面还有专辑/歌手文件夹（不算 VipSongsDownload 这类）：文件名没写歌手时，按文件夹认歌手
    const subDirs = dirs.slice(1).filter(d => !GENERIC_DIR.test(d.trim()));
    const raw = stripJunk(stemOf(entry.name)), noNo = stripNo(raw);
    const stems = noNo === raw ? [raw] : [noNo, raw];
    let found = [], ver = false;
    for (const st of stems) { found = find(st, ctx, subDirs); if (found.length) break; }
    if (!found.length && !NOT_SONG.test(noNo)) {
      for (const st of stems) {
        const v = stripVer(st);
        if (v && v !== st) { found = find(v, ctx, subDirs); if (found.length) { ver = true; break; } }
      }
    }
    const playable = PLAYABLE_EXT.includes(ext);
    return { songs: found, ext, playable, ver, rank: (ver ? 0 : 100) + (playable ? 10 : 0) + (EXT_RANK[ext] || 0) };
  }

  return { find, matchAudio };
}

/** 同一首歌有好几份文件时：rank 最高的当主文件，其余挂在 alts 里。 */
export function mergeLocal(LOCAL, id, ent) {
  const old = LOCAL.get(id);
  if (!old) { LOCAL.set(id, ent); return; }
  if (old.path === ent.path || old.alts.some(a => a.path === ent.path)) return;
  const all = [old, ...old.alts, ent].sort((a, b) => b.rank - a.rank);
  all.forEach(e => { e.alts = []; });
  all[0].alts = all.slice(1);
  LOCAL.set(id, all[0]);
}

// ---------- 从文件名、文件夹名里取曲名、专辑、歌手 ----------

/** 文件名 → 曲名：去掉曲目号、歌手名、下载站尾巴，括号里的英文译名也去掉（Live、钢琴版这类版本说明保留）。 */
export function folderTitle(stem, artist) {
  const na = nz(artist);
  // 「邓紫棋」「G.E.M.」也算 G.E.M.邓紫棋 的名字
  const isArt = p => { const k = nz(p); return k.length >= 2 && (k.includes(na) || na.includes(k)); };
  let t = stripNo(stripJunk(stem)).replace(/^0\d(?=[A-Za-z])/, '');   // 「01AIRPORT TAKE OFF」
  const parts = splitDash(t);
  if (parts.length >= 2) { const i = parts.findIndex(isArt); if (i >= 0) t = parts.filter((_, j) => j !== i).join(' - '); }
  else { const m = t.match(/^(.{1,24}?)\s*[-－—:：]\s*(.+)$/); if (m && isArt(m[1])) t = m[2]; }   // 「梁静茹-以你的名字呼喊我」
  t = stripNo(t).replace(/^0\d(?=[A-Za-z])/, '');                       // 「张震岳 - 01 我会想念你」
  let d = t.replace(/\s*[(（\[【]([^)）\]】]*)[)）\]】]/g, (m, x) => VER_WORDS.test(x) ? m : ' ').replace(/\s+/g, ' ').trim();
  const m = d.match(/^(.*[㐀-鿿].*?)\s+([A-Za-z0-9'’.,!?&_\- ]+)$/);   // 「谁的奥斯卡 Whose Oscar」
  if (m && !VER_WORDS.test(m[2])) d = m[1].trim();
  if ((d.match(/\)/g) || []).length > (d.match(/\(/g) || []).length) d = d.replace(/\)\s*$/, '').trim();
  d = d || t;
  return d.replace(/(\d)_(\d)/g, '$1:$2');   // 文件名里不能有冒号：「飞机场的10_30」→ 10:30
}

/** 文件夹名 → 专辑名和年份：「2003-乐之路」「陶喆 乐之路」「王力宏 二十周年唯一精选(Hi-Res)」。 */
export function albumOf(dir, artist) {
  let al = dir.trim(), year = null;
  const m = al.match(/^((?:19|20)\d\d)\s*[-_.]\s*(.+)$/); if (m) { year = +m[1]; al = m[2]; }
  al = al.replace(new RegExp('^' + escRe(artist) + '\\s+'), '').replace(/\s*[(（](hi-?res|cd|dsd|flac|wav|dts|黑胶唱片)[)）]$/i, '');
  // 「18…」和「18」、「第二人生（明日版）」和「第二人生 (明日版)」是同一张
  al = al.replace(/(…|\.\.\.)+$/, '').replace(/\s*（\s*/g, ' (').replace(/\s*）/g, ')').replace(/\s+/g, ' ').trim();
  return { al, year };
}

/** 文件夹名 → 歌手名：先找已经认识的歌手（「G.E.M. 邓紫棋」→ G.E.M.邓紫棋），找不到就从文件夹名里取。 */
export function folderArtistName(dir, known = []) {
  const k = nz(dir); let best = null;
  for (const a of known) { const ka = nz(a); if (ka.length >= 2 && k.includes(ka) && (!best || ka.length > nz(best).length)) best = a; }
  if (best) return best;
  const par = dir.match(/[(（]([^)）]+)[)）]/);
  if (par && /[一-鿿]/.test(par[1]) && !/hi-?res|cd|dsd/i.test(par[1])) return par[1].trim();   // 「よねづ けんし(米津玄師)」
  let n = dir.replace(/\s*[(（\[【][^)）\]】]*[)）\]】]/g, '').trim();
  if (/\s/.test(n) && /[一-鿿]/.test(n.split(/\s+/)[0])) n = n.split(/\s+/)[0];                // 「隔壁老樊 我曾」
  n = n.replace(/^(.*[一-鿿])[A-Za-z]+$/, '$1');                                              // 「南征北战NZBZ」
  return n || dir;
}

// ---------- 认出曲库的结构 ----------

/** 放不进任何歌手名下的文件（文件名里没写歌手、也不在歌手文件夹里）归到这里。 */
export const UNSORTED = '未归类';

// 「A - B」这样的文件名：拆成两侧，再猜哪一侧是歌手。
// 歌手会在很多文件里重复出现，歌名基本不重复，所以不同取值更少的那一侧是歌手；
// 两侧一样多时按「歌手 - 歌名」算。known 里有的名字（歌单里的歌手）优先。
function dashRows(entries, known = []) {
  const rows = [];
  for (const f of entries) {
    const parts = splitDash(stripNo(stripJunk(stemOf(f.name))));
    if (parts.length >= 2) rows.push({ f, left: parts[0], right: parts[parts.length - 1] });
  }
  const L = new Map(), R = new Map();
  rows.forEach(r => { const l = nz(r.left), k = nz(r.right); L.set(l, (L.get(l) || 0) + 1); R.set(k, (R.get(k) || 0) + 1); });
  const kn = new Set(known.map(nz));
  const hits = m => { let n = 0; for (const [k, c] of m) if (kn.has(k)) n += c; return n; };
  const hl = hits(L), hr = hits(R);
  const artistFirst = hl !== hr ? hl > hr : L.size <= R.size;
  return { rows, artistFirst };
}

const ART_SEP = /\s*[,，、;；]\s*|\s+(?:feat\.?|ft\.?)\s+|\s+_\s+/i;
/** 「周杰伦,费玉清」「A feat. B」→ 一个个歌手名。 */
export const splitArtists = t => t.split(ART_SEP).map(x => x.trim()).filter(Boolean);

// 文件夹里大多是「歌手 - 歌名」，而且歌手各不相同：这是一个合辑文件夹，不是某位歌手的文件夹。
// 文件夹名本身就是其中的歌手、或者有一位歌手出现在一半以上的文件里（其余是合唱），就还是歌手文件夹。
function isCompilation(dir, files) {
  const { rows, artistFirst } = dashRows(files);
  if (rows.length < 3 || rows.length < files.length * 0.6) return false;
  const nd = nz(dir), count = new Map();
  let named = 0;
  for (const r of rows) {
    const names = [...new Set(splitArtists(artistFirst ? r.left : r.right).map(nz).filter(Boolean))];
    names.forEach(k => count.set(k, (count.get(k) || 0) + 1));
    if (names.some(k => k.length >= 2 && (nd.includes(k) || k.includes(nd)))) named++;
  }
  if (named >= rows.length * 0.5 || Math.max(0, ...count.values()) >= rows.length * 0.5) return false;
  return count.size >= 3;
}

/**
 * 把一批文件分成三类：
 *   covers      文件夹路径 → 封面图片（文件名带 cover / folder / front / 封面 的优先）
 *   artistDirs  [{ dir, files, minor }]：根目录下的一级子文件夹，一个算一位歌手；minor 表示里面不到 3 个音频
 *   loose       其余的音频：直接放在根目录的、放在 Downloads 这类文件夹里的、放在合辑文件夹里的
 */
export function scanFolders(entries) {
  const covers = new Map(), audioIn = new Map(), loose = [];
  for (const f of entries) {
    const ext = extOf(f.name); if (!ext) continue;
    const dirs = dirsOf(f.path);
    if (IMG_EXT.includes(ext)) {
      const dir = dirs.join('/'), old = covers.get(dir);
      if (!old || (COVER_NAME.test(f.name) && !COVER_NAME.test(old.name))) covers.set(dir, f);
      continue;
    }
    if (!isAudioExt(ext) || /\/resource\//i.test(f.path)) continue;
    if (dirs.length >= 2) { const k = dirs[0] + '/' + dirs[1]; if (!audioIn.has(k)) audioIn.set(k, []); audioIn.get(k).push(f); }
    else loose.push(f);
  }
  const artistDirs = [];
  for (const [k, files] of audioIn) {
    const dir = k.split('/')[1];
    if (GENERIC_DIR.test(dir.trim()) || isCompilation(dir, files)) loose.push(...files);
    else artistDirs.push({ dir, files, minor: files.length < 3 });
  }
  return { covers, artistDirs, loose };
}

/**
 * 散放的文件各自是谁的歌。「歌手 - 歌名.mp3」取文件名里的歌手，没写歌手的归到「未归类」。
 * known：已经认识的歌手名，写法不同但规整后一样的（繁简、空格、标点）统一成它。
 * 返回 { artistFirst, byPath: Map(path → [歌手名]), counts: Map(歌手名 → 文件数) }。
 */
export function flatArtists(entries, known = []) {
  const { rows, artistFirst } = dashRows(entries, known);
  const canon = new Map(known.map(a => [nz(a), a]));
  const byPath = new Map(), counts = new Map();
  const put = (f, names) => { byPath.set(f.path, names); names.forEach(a => counts.set(a, (counts.get(a) || 0) + 1)); };
  for (const r of rows) {
    const names = [];
    for (const raw of splitArtists(artistFirst ? r.left : r.right)) {
      const k = nz(raw); if (!k) continue;
      if (!canon.has(k)) canon.set(k, raw);
      const name = canon.get(k);
      if (!names.includes(name)) names.push(name);
    }
    if (names.length) put(r.f, names);
  }
  for (const f of entries) if (!byPath.has(f.path)) put(f, [UNSORTED]);
  return { artistFirst, byPath, counts };
}

/** 散放文件的索引：按歌手名、按文件夹名都能找到文件。 */
export function createLooseIndex() {
  const byArtist = new Map();   // 规整后的歌手名 → [entry]
  const byDir = new Map();      // 规整后的文件夹名（不含根目录）→ [entry]
  const push = (map, k, f) => { if (!map.has(k)) map.set(k, []); map.get(k).push(f); };
  return {
    /** entries：所有音频；flat：flatArtists().byPath。 */
    add(entries, flat) {
      for (const f of entries) {
        if (!isAudioExt(extOf(f.name))) continue;
        (flat.get(f.path) || []).forEach(a => push(byArtist, nz(a), f));
        dirsOf(f.path).slice(1).forEach(d => push(byDir, nz(d), f));
      }
    },
    /** 这个歌手散放的文件。withDirs：连「文件夹名里带歌手名」的也算上。 */
    find(artist, withDirs) {
      const na = nz(artist), seen = new Set(), out = [];
      const take = list => list.forEach(f => { if (!seen.has(f.path)) { seen.add(f.path); out.push({ f, art: null }); } });
      take(byArtist.get(na) || []);
      if (withDirs) for (const [k, list] of byDir) if (k.includes(na)) take(list);
      return out;
    },
  };
}

// ---------- 一个歌手的文件 → 歌 ----------

/**
 * 一个歌手的文件 → 按曲名分组（这一步还没读时长）。
 * cands: [{ f: entry, art: 所在的歌手文件夹名或 null }]；favKeys：歌单里已经有的歌（规整后的曲名），不重复加。
 * 返回 Map(规整后的曲名 → [同一首歌的各份文件])。
 */
export function groupArtistFiles(artist, cands, favKeys = new Set()) {
  const na = nz(artist), groups = new Map();
  for (const { f, art } of cands) {
    const ext = extOf(f.name);
    if (!isAudioExt(ext) || /\/resource\//i.test(f.path)) continue;
    const dirs = dirsOf(f.path), stem = stemOf(f.name);
    if (/伴奏|karaoke|instrumental/i.test(stem)) continue;
    const title = folderTitle(stem, artist), key = nz(title);
    if (!key || favKeys.has(key)) continue;
    let albDir = dirs.length > 1 ? dirs[dirs.length - 1] : '';
    if (/^(cd|disc)\s*\d+$/i.test(albDir) && dirs.length > 2) albDir = dirs[dirs.length - 2];
    // 专辑名：歌所在的文件夹；直接放在歌手文件夹里的算单曲，
    // 但「焦迈奇 我的名字(Hi-Res)」「隔壁老樊 我曾」这种歌手文件夹本身带专辑名
    let alb = { al: '', year: null };
    if (dirs.length > 1 && albDir && nz(albDir) !== na && !GENERIC_DIR.test(albDir.trim())) {
      if (art && albDir === art) {
        const sp = albDir.replace(/\s*[(（\[【][^)）\]】]*[)）\]】]/g, '').trim().split(/\s+/);
        if (sp.length > 1 && nz(sp[0]) === na) alb = { al: sp.slice(1).join(' '), year: null };
      } else alb = albumOf(albDir, artist);
    }
    const playable = PLAYABLE_EXT.includes(ext);
    const no = +((stem.match(/^\s*(?:\[\d+\]\s*)?(\d{1,3})(?!\d)/) || [])[1] || 0);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ file: f.file, ext, playable, path: f.path, ver: false, rank: 110 * (playable ? 1 : 0) + (EXT_RANK[ext] || 0), alts: [],
      title, al: alb.al, year: alb.year, no, dir: dirs.join('/') });
  }
  return groups;
}

/**
 * 分好组、读好时长（每份文件的 dur，秒；fy 是文件标签里的年份）之后，生成歌曲。
 * oldSongs：上次存下的 { id: 歌 }，这次读不到时长或年份时沿用。
 * 返回 { songs: [{ meta, local, coverDirs }], skipped }：
 *   meta 是歌的信息，local 是主文件（其余在 local.alts），coverDirs 是找封面时依次看的文件夹。
 */
export function buildFolderSongs(artist, groups, oldSongs = {}) {
  const na = nz(artist);
  const ALBUM_YEAR = new Map();
  for (const copies of groups.values()) copies.forEach(c => { if (c.al && c.year && !(ALBUM_YEAR.get(c.al) <= c.year)) ALBUM_YEAR.set(c.al, c.year); });
  const clusters = []; let skipped = 0;
  for (const [key, copies] of groups) {
    if (!copies.some(c => c.playable)) { skipped++; continue; }   // 只有 DSD/DTS/APE 这类浏览器放不了的
    // 曲名一样但时长差 10 秒以上：算不同版本，分开列
    const parts = [];
    copies.slice().sort((x, y) => y.rank - x.rank).forEach(c => {
      const hit = parts.find(g => !c.dur || !g[0].dur || Math.abs(g[0].dur - c.dur) <= 10);
      if (hit) hit.push(c); else parts.push([c]);
    });
    parts.forEach((g, i) => { if (g.some(c => c.playable)) clusters.push({ key: i ? key + '#' + Math.round(g[0].dur) : key, copies: g, other: i > 0 }); });
  }
  const songs = [];
  for (const { key, copies, other } of clusters) {
    copies.sort((x, y) => y.rank - x.rank);
    const best = copies[0];
    const id = hashId(na + ':' + key), old = oldSongs[id];
    const dur = best.dur || (copies.find(c => c.dur) || {}).dur || (old && old.dt ? old.dt / 1000 : 0);
    if (!dur) { skipped++; continue; }
    // 专辑：同一首歌有好几份时，用年份最早的那张（原专辑，不是精选集）
    const yr = c => c.year || ALBUM_YEAR.get(c.al) || null;
    const withAl = copies.filter(c => c.al);
    const info = withAl.sort((x, y) => (yr(x) || 9999) - (yr(y) || 9999) || (y.year ? 1 : 0) - (x.year ? 1 : 0))[0] || best;
    const year = yr(info) || (old && old.year) || info.fy || best.fy || null;
    const name = other ? `${info.title}（另一版本 ${fmt(dur)}）` : info.title;
    const meta = { id, n: name, ar: [artist], al: info.al || '单曲', year, no: info.no || 0, dt: Math.round(dur * 1000), local: 1 };
    songs.push({ meta, local: Object.assign({}, best, { alts: copies.slice(1).map(c => Object.assign({}, c, { alts: [] })) }), coverDirs: [info.dir, best.dir] });
  }
  return { songs, skipped };
}

#!/usr/bin/env node
// 体检：看看黑胶装盘台会怎么认一个音乐文件夹、一份歌单。只读，不改任何文件，不联网。
//
// 用法：
//   node tools/check.mjs <音乐文件夹>                      这个文件夹连接进去以后，会认出哪些歌手、多少首歌
//   node tools/check.mjs <歌单文件>                        这份歌单（JSON、CSV、文本）导入以后是什么样
//   node tools/check.mjs <音乐文件夹> --playlist <歌单>    再看歌单里的歌有多少能对上本地文件
//   加 --json 输出给程序读的 JSON；加 --all 把每位歌手都列出来（默认只列前 30 位）
//
// 认文件夹、认歌单用的就是页面里那套代码（src/core/），所以这里说的和页面上看到的一致。
// 时长要在浏览器里才读得到，这里不读文件内容，只看文件名和文件夹名。
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { sortIntoArtists, createLooseIndex, groupArtistFiles, createMatcher, extOf, isAudioExt, isJunkFile,
  PLAYABLE_EXT, IMG_EXT, UNSORTED } from '../src/core/library.js';
import { normalizePlaylist, parseSongText } from '../src/core/importers.js';
import { decodeText } from '../src/core/tags.js';
import { nz, hasNo } from '../src/core/text.js';

const dirsOf = p => p.split('/').slice(0, -1);
const stemOf = name => { const dot = name.lastIndexOf('.'); return dot < 0 ? name : name.slice(0, dot); };
const pct = (n, total) => (total ? n / total : 0);

/**
 * 一批文件（[{ name, path }]，path 以所选文件夹的名字开头、用「/」分隔）→ 体检结果。
 * playlistSongs：内部格式的歌单（normalizePlaylist().playlist.songs），可以不给。
 */
export function inspectLibrary(entries, playlistSongs = []) {
  const audio = [], lrc = [], images = [], junk = [], other = [], resource = [];
  for (const f of entries) {
    const ext = extOf(f.name);
    if (isJunkFile(f.name)) junk.push(f);
    else if (ext === 'lrc') lrc.push(f);
    else if (IMG_EXT.includes(ext)) images.push(f);
    else if (!isAudioExt(ext)) other.push(f);
    else if (/\/resource\//i.test(f.path)) resource.push(f);
    else audio.push(f);
  }
  const byExt = {};
  audio.forEach(f => { const e = extOf(f.name); byExt[e] = (byExt[e] || 0) + 1; });
  const playableFiles = audio.filter(f => PLAYABLE_EXT.includes(extOf(f.name))).length;

  // 和页面一样的认法：歌单里的歌手名用来统一写法、判断「歌手 - 歌名」的顺序
  const plArtists = [...new Set(playlistSongs.flatMap(s => s.ar))];
  const usable = entries.filter(f => !isJunkFile(f.name));
  const sorted = sortIntoArtists(usable, plArtists);
  const loose = createLooseIndex(); loose.add(usable, sorted.flat.byPath);
  const names = [...new Set([...sorted.dirArtists.keys(), ...sorted.flat.counts.keys()])];
  const artists = names.map(name => {
    const own = sorted.dirArtists.get(name) || [], seen = new Set(own.map(c => c.f.path));
    const cands = own.concat(loose.find(name, !own.length).filter(c => !seen.has(c.f.path)));
    const groups = groupArtistFiles(name, cands);
    let songs = 0, unplayable = 0; const albums = new Set(), titles = [];
    for (const copies of groups.values()) {
      if (copies.some(c => c.playable)) { songs++; if (titles.length < 5) titles.push(copies[0].title); } else unplayable++;
      copies.forEach(c => { if (c.al) albums.add(c.al); });
    }
    return { name, folder: own.length > 0, files: cands.length, songs, unplayable, albums: [...albums].sort(), sample: titles };
  }).sort((x, y) => (x.name === UNSORTED) - (y.name === UNSORTED) || y.songs - x.songs || x.name.localeCompare(y.name, 'zh'));
  const unsorted = sorted.loose.filter(f => (sorted.flat.byPath.get(f.path) || [])[0] === UNSORTED);

  const warnings = [];
  const warn = (code, text, examples = []) => warnings.push({ code, text, examples: examples.slice(0, 5) });
  const rootName = entries.length ? entries[0].path.split('/')[0] : '';
  const dirNames = [...sorted.dirArtists.entries()].map(([a, files]) => ({ a, dir: files[0].art, files }));

  if (!audio.length) warn('no-audio', '没有找到音频文件。认的格式：' + PLAYABLE_EXT.join('、') + '（能播放），以及 ncm、ape、dsf、dff、dts、wma（认得出但放不了）。');
  // 选的文件夹本身像是一位歌手的文件夹：第一层子文件夹看着像专辑
  const yearDirs = dirNames.filter(d => /^\s*[(（\[【]?(19|20)\d\d(?!\d)/.test(d.dir));
  const flatNumbered = dirNames.filter(d => d.files.every(c => dirsOf(c.f.path).length === 2) && pct(d.files.filter(c => hasNo(stemOf(c.f.name))).length, d.files.length) >= 0.8);
  if (dirNames.length >= 2 && (pct(yearDirs.length, dirNames.length) >= 0.5 || pct(flatNumbered.length, dirNames.length) >= 0.8))
    warn('root-is-artist', `「${rootName}」下面的文件夹看着像专辑，不像歌手（名字以年份开头，或者里面的歌都带曲目号）。页面会把第一层文件夹当成歌手：如果「${rootName}」本身是一位歌手，请改选它的上一层文件夹。`,
      (yearDirs.length ? yearDirs : flatNumbered).map(d => d.dir));
  // 多了一层：流派／歌手／专辑
  const deep = dirNames.filter(d => {
    const sub = new Set(d.files.map(c => dirsOf(c.f.path)[2]).filter(Boolean));
    return sub.size >= 2 && pct(d.files.filter(c => dirsOf(c.f.path).length >= 4).length, d.files.length) >= 0.6;
  });
  if (deep.length) warn('extra-level', '这些文件夹下面还有两层文件夹，像是「流派／歌手／专辑」的放法。页面只把第一层当歌手，所以它们会被当成一位歌手，里面真正的歌手会被当成专辑。把歌手文件夹提到第一层就好。', deep.map(d => d.dir));
  if (unsorted.length) warn('no-artist', `${unsorted.length} 个散放的文件，文件名里没写歌手，会归到「${UNSORTED}」名下。改名成「歌手 - 歌名」，或者放进歌手的文件夹里。`, unsorted.map(f => f.path));
  const unplayableFiles = audio.length - playableFiles;
  if (unplayableFiles) warn('unplayable', `${unplayableFiles} 个文件是浏览器放不了的格式（${Object.entries(byExt).filter(([e]) => !PLAYABLE_EXT.includes(e)).map(([e, n]) => `${e} ${n}`).join('、')}）。只有这类格式的歌不会列出来；歌单里有的歌会显示「放不了」，只能在别处听完再手动标记。`);
  // 同一位歌手写成了几种样子
  const spell = new Map();
  artists.forEach(a => { const k = nz(a.name); if (!spell.has(k)) spell.set(k, []); spell.get(k).push(a.name); });
  const dup = [...spell.values()].filter(v => v.length > 1);
  if (dup.length) warn('artist-spelling', '同一位歌手有几种写法（大小写、繁简、空格、标点不一样），会被当成不同的歌手。统一成一种写法。', dup.map(v => v.join(' / ')));
  const odd = artists.filter(a => a.name !== UNSORTED && (a.name.length > 40 || /^\d+$/.test(a.name) || / - /.test(a.name)));
  if (odd.length) warn('odd-artist', '这些「歌手」的名字不太像歌手名，可能是文件名的顺序认反了，或者文件夹不是歌手文件夹。', odd.map(a => a.name));
  // 歌词旁边没有同名的音频
  const stems = new Set(audio.map(f => f.path.slice(0, f.path.lastIndexOf('.')).toLowerCase()));
  const orphan = lrc.filter(f => !stems.has(f.path.slice(0, -4).toLowerCase()));
  if (orphan.length) warn('lrc-orphan', `${orphan.length} 个 .lrc 歌词旁边没有同名的音频文件，用不上。歌词要和歌放在同一个文件夹、主文件名一样。`, orphan.map(f => f.path));
  if (resource.length) warn('resource-dir', `${resource.length} 个音频在名叫 resource 的文件夹里，页面会跳过它们。`, resource.map(f => f.path));
  if (junk.length) warn('junk', `${junk.length} 个系统自动生成的文件（「._」开头的、.DS_Store、Thumbs.db）会被忽略，不用管。`);

  const report = {
    root: rootName,
    files: { audio: audio.length, playable: playableFiles, unplayable: unplayableFiles, byExt, lrc: lrc.length, images: images.length, other: other.length },
    artists, artistCount: artists.filter(a => a.name !== UNSORTED && a.songs + a.unplayable > 0).length,
    songCount: artists.reduce((n, a) => n + a.songs, 0),
    unsorted: unsorted.length, warnings,
  };
  if (playlistSongs.length) {
    const m = createMatcher(playlistSongs), hit = new Set();
    for (const f of usable) { const r = m.matchAudio(f); if (r) r.songs.forEach(s => hit.add(s.id)); }
    const missed = playlistSongs.filter(s => !hit.has(s.id));
    report.playlist = { songs: playlistSongs.length, matched: hit.size, missed: missed.slice(0, 10).map(s => `${s.n} - ${s.ar.join('/')}`) };
  }
  return report;
}

/** 一份歌单的文字（JSON、CSV 或每行一首）→ 体检结果。order：每行一首时是 'title-artist' 还是 'artist-title'。 */
export function inspectPlaylist(text, order = 'title-artist') {
  const t = String(text || '').trim();
  let r, skipped = [], format = 'text';
  try {
    if (/^(\{|\[|window\.PLAYLIST_DATA)/.test(t)) { format = 'json'; r = normalizePlaylist(t, ''); }
    else {
      const p = parseSongText(t, order); skipped = p.skipped;
      if (!p.songs.length) throw new Error('没有认出歌来：每行写成「歌名 - 歌手」，或者用带表头的表格，或者用 JSON');
      r = normalizePlaylist(p.songs, '');
    }
  } catch (e) {
    return { ok: false, format, error: e instanceof SyntaxError ? 'JSON 的格式不对：' + e.message : e.message };
  }
  const songs = r.playlist.songs, count = new Map();
  songs.forEach(s => s.ar.forEach(a => count.set(a, (count.get(a) || 0) + 1)));
  const top = [...count.entries()].sort((x, y) => y[1] - x[1]).slice(0, 10).map(([name, n]) => ({ name, songs: n }));
  const warnings = [];
  if (r.dropped) warnings.push({ code: 'dropped', text: `${r.dropped} 条缺歌名或歌手，不会被导入。` });
  if (skipped.length) warnings.push({ code: 'skipped', text: `${skipped.length} 行没认出来。`, examples: skipped.slice(0, 5) });
  if (r.noDuration) warnings.push({ code: 'no-duration', text: `${r.noDuration} 首没有时长。没有时长的歌能标记听完、能打分，但要对上本地文件（或者在歌单里补上时长）才能装盘。` });
  const one = [...count.values()].filter(n => n === 1).length;
  if (format === 'text' && songs.length >= 6 && one / count.size > 0.9 && new Set(songs.map(s => nz(s.n))).size < songs.length * 0.5)
    warnings.push({ code: 'order', text: '「歌手」几乎每行都不一样，「歌名」却重复很多：这份清单多半是「歌手 - 歌名」的顺序，导入时把顺序切换一下（这里加 --artist-first 再检查一次）。' });
  return { ok: true, format, name: r.playlist.name || '', songs: songs.length, artists: count.size, top, noDuration: r.noDuration, dropped: r.dropped,
    skipped: skipped.length, sample: songs.slice(0, 5).map(s => ({ title: s.n, artists: s.ar, album: s.al, seconds: Math.round(s.dt / 1000) })), warnings, playlist: r.playlist };
}

// ---------- 命令行 ----------
async function walk(rootDir, maxDepth = 12) {
  const out = [], rootName = path.basename(path.resolve(rootDir));
  async function go(dir, prefix, depth) {
    let items;
    try { items = await readdir(dir, { withFileTypes: true }); } catch (e) { if (depth === 0) throw e; return; }
    for (const it of items) {
      if (it.isDirectory()) { if (depth < maxDepth && !it.name.startsWith('.')) await go(path.join(dir, it.name), prefix + it.name + '/', depth + 1); }
      else if (it.isFile()) out.push({ name: it.name, path: prefix + it.name, file: null });
    }
  }
  await go(rootDir, rootName + '/', 0);
  return out;
}
const readText = async file => decodeText(new Uint8Array(await readFile(file)));

function printPlaylist(p, file) {
  const out = [];
  out.push(`歌单文件：${file}`);
  if (!p.ok) { out.push(`  ✕ 导入不了：${p.error}`); return out.join('\n'); }
  out.push(`  ✓ 能导入：${p.songs} 首、${p.artists} 位歌手${p.name ? `，歌单名「${p.name}」` : ''}（按${p.format === 'json' ? ' JSON ' : '文字清单或表格'}读的）`);
  out.push(`  歌最多的歌手：${p.top.slice(0, 6).map(a => `${a.name}（${a.songs}）`).join('、')}`);
  out.push('  开头几首：');
  p.sample.forEach(s => out.push(`    ${s.title} - ${s.artists.join('/')}${s.album ? '《' + s.album + '》' : ''}${s.seconds ? ` ${Math.floor(s.seconds / 60)}:${String(s.seconds % 60).padStart(2, '0')}` : '（没有时长）'}`));
  if (p.warnings.length) { out.push('  要留意：'); p.warnings.forEach(w => { out.push(`    ⚠ ${w.text}`); (w.examples || []).forEach(x => out.push(`        ${x}`)); }); }
  return out.join('\n');
}
function printLibrary(r, all) {
  const out = [], f = r.files;
  out.push(`文件夹：${r.root}`);
  out.push(`  音频 ${f.audio} 个（能播放 ${f.playable}${f.unplayable ? `，浏览器放不了 ${f.unplayable}` : ''}）：${Object.entries(f.byExt).sort((x, y) => y[1] - x[1]).map(([e, n]) => `${e} ${n}`).join('、') || '无'}`);
  out.push(`  歌词 .lrc ${f.lrc} 个，图片 ${f.images} 张${f.other ? `，别的文件 ${f.other} 个（不认，不影响）` : ''}`);
  out.push('');
  out.push(`会认出 ${r.artistCount} 位歌手，一共列出大约 ${r.songCount} 首歌（同一首歌的几份文件算一首；最后的数目要等浏览器读出时长才确定）`);
  const list = r.artists.filter(a => a.songs + a.unplayable > 0);
  (all ? list : list.slice(0, 30)).forEach(a => out.push(`  ${a.folder ? '📁' : '♪ '} ${a.name}：${a.songs} 首${a.unplayable ? `（另有 ${a.unplayable} 首放不了）` : ''}${a.albums.length ? `，专辑 ${a.albums.length} 张` : ''}${a.sample.length ? `　例：${a.sample.slice(0, 3).join('、')}` : ''}`));
  if (!all && list.length > 30) out.push(`  …… 还有 ${list.length - 30} 位（加 --all 全部列出）`);
  out.push('  （📁 = 有自己的文件夹；♪ = 从散放文件的文件名里认出来的）');
  if (r.playlist) {
    out.push('');
    out.push(`对歌单：${r.playlist.songs} 首里有 ${r.playlist.matched} 首对上了本地文件`);
    if (r.playlist.missed.length) { out.push('  没对上的（前 10 首）：'); r.playlist.missed.forEach(x => out.push(`    ${x}`)); }
  }
  out.push('');
  if (!r.warnings.length) out.push('没有发现要调整的地方。');
  else { out.push('要留意：'); r.warnings.forEach(w => { out.push(`  ⚠ ${w.text}`); w.examples.forEach(x => out.push(`      ${x}`)); }); }
  return out.join('\n');
}

async function main(argv) {
  const flags = new Set(argv.filter(a => a.startsWith('--')));
  const pi = argv.indexOf('--playlist'), plFile = pi >= 0 ? argv[pi + 1] : null;
  const target = argv.find((a, i) => !a.startsWith('--') && (pi < 0 || i !== pi + 1));
  if (!target || flags.has('--help')) {
    console.log('用法：node tools/check.mjs <音乐文件夹 或 歌单文件> [--playlist 歌单文件] [--artist-first] [--all] [--json]');
    return target ? 0 : 2;
  }
  const order = flags.has('--artist-first') ? 'artist-title' : 'title-artist';
  const info = await stat(target).catch(() => null);
  if (!info) { console.error(`找不到：${target}`); return 2; }
  const result = {};
  if (plFile || info.isFile()) {
    const file = plFile || target;
    result.playlist = inspectPlaylist(await readText(file), order);
    result.playlistFile = file;
  }
  if (info.isDirectory()) {
    const songs = result.playlist && result.playlist.ok ? result.playlist.playlist.songs : [];
    result.library = inspectLibrary(await walk(target), songs);
  }
  if (result.playlist) delete result.playlist.playlist;
  if (flags.has('--json')) console.log(JSON.stringify(result, null, 1));
  else console.log([result.library && printLibrary(result.library, flags.has('--all')), result.playlist && printPlaylist(result.playlist, result.playlistFile)].filter(Boolean).join('\n\n'));
  return result.playlist && !result.playlist.ok ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error('出错了：' + (e && e.message || e)); process.exitCode = 2; });
}

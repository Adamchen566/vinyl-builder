// 黑胶装盘台：界面和状态。比对文件名、装盘、解析歌词、校验数据这些纯逻辑在 core/ 里，这里只管页面。
import { nz, hashId, fmt, esc } from './core/text.js';
import { parseLrc } from './core/lrc.js';
import { flacInfo, flacLyrics, id3Lyrics, mp4Lyrics, decodeText } from './core/tags.js';
import { createMatcher, mergeLocal, sortIntoArtists, createLooseIndex, folderTitle,
  groupArtistFiles, buildFolderSongs, dedupeSongIds, extOf, isAudioExt, isJunkFile, IMG_EXT } from './core/library.js';
import { sideTime as sideSec, chooseSide, autoPack as packByRating, recordText as recordTextOf } from './core/pack.js';
import { PRESETS, presetOf, formatOf } from './core/presets.js';
import { normalizePlaylist, parseSongText, rankArtists } from './core/importers.js';
import { canPickDirectory, walkDirectory, permissionOf, saveHandle, loadHandles, clearHandles } from './core/fsaccess.js';
import { demoPlaylist, demoState, demoTone } from './core/demo.js';
import { cleanState, cleanPlaylist, cleanDurations, looksLikeBackup, mergeState, dict } from './core/state.js';

const KEY = 'vinyl-builder-v1';            // 听歌记录、评分、唱片、设置
const LOCAL_KEY = 'vinyl-builder-local';   // 从本地文件夹读到的歌。几千首时有上百 KB，单独存，不跟着每次打分重写
const PL_KEY = 'vinyl-builder-playlist';   // 导入的歌单
const DUR_KEY = 'vinyl-builder-dur';       // 读过的文件时长
const $ = id => document.getElementById(id);
const audio = $('audio');
const root = document.documentElement;

// ---------- state ----------
// 存在浏览器里的东西读出来先校验一遍（core/state.js）：类型不对的丢掉，缺的补齐
const readStore = k => { try { const raw = localStorage.getItem(k); return raw ? JSON.parse(raw) : null; } catch(e) { return null; } };
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
let localDirty = false;             // S.localSongs 改过、还没存
let embedded = false;               // 本地歌曲清单现在还和别的记录存在一起（1.0 版的存法）
function loadState(){
  const raw = readStore(KEY), loc = readStore(LOCAL_KEY), o = isObj(raw) ? raw : {};
  // 1.0 版把本地歌曲和别的记录存在一起；第一次保存时搬到单独的位置
  if (isObj(loc)) o.localSongs = loc; else if (isObj(o.localSongs)) localDirty = embedded = true;
  return cleanState(o);
}
let S = loadState();
// 上次和浏览器里存的那份对齐时，记录是什么样（JSON 文字）。另一个标签页同时在改时，靠它看出这边改了哪些
let BASE = (() => { try { return localStorage.getItem(KEY); } catch(e) { return null; } })();
let PL = cleanPlaylist(readStore(PL_KEY));   // { name, songs:[{ id, n, ar, al, dt, at?, year?, nid? }], demo? }
let DUR = cleanDurations(readStore(DUR_KEY)), durDirty = false;

const D = { songs: [] };            // 歌单里的歌 + 本地文件夹里的歌
const SONGS = new Map();            // id -> 歌
let COUNT = dict(), TOP = [], MORE = [];
let MATCHER = createMatcher([]);
let IDX = null;                     // 歌手 -> 歌（缓存）

const LOCAL = new Map();            // songId -> { file, ext, playable, path, ver, rank, alts:[] }
const LRC = new Map();              // 小写的相对路径（去掉扩展名）-> .lrc File
let ALL_FILES = [];                 // 这次打开页面后连接过的所有文件：{ name, path, file }
const SEEN = new Set();             // 已经收进来的文件路径
const COVER = new Map();            // 文件夹路径 -> 封面图片
const COVER_URL = new Map();        // 文件夹路径 -> 封面 objectURL
const LOCAL_PIC = new Map();        // 歌曲 id -> 封面 objectURL
const ART_FILES = new Map();        // 歌手 -> 这个歌手文件夹里的文件
const LOOSE = createLooseIndex();   // 散放的文件
const CONNECTED = [];               // 这次打开页面后连上的文件夹名
const PENDING = [];                 // 上次连过、这次还要用户点一下才能读的文件夹
let LAST_FOLDERS = S.localFolders.slice();     // 现在记着的本地歌曲，是从哪些文件夹读来的

let curId = null, curMode = null, lastT = 0, objUrl = null;
let LY = null;            // { id, synced, lines:[{t,text,sub}], source } 或 { id, none:'原因' }
let lyIdx = -1, lyUserScroll = 0, lyToken = 0, rafOn = false;
let PHONE = false, DRAWER = false, TAP = false, MENU = false;   // 手机宽度 / 歌手列表收进抽屉 / 手指操作 / 顶栏的工具收进菜单

// 保存：改动攒一小会儿再一起写，离开页面时马上写
let saveT = 0, saveWarned = false, frozen = false;   // frozen：正在清空所有数据，别再往回写
function putStore(k, str){
  if (frozen) return true;
  try { localStorage.setItem(k, str); return true; } catch(e) { return false; }
}
function writeStore(k, v){
  if (frozen) return true;
  if (v != null) return putStore(k, JSON.stringify(v));
  try { localStorage.removeItem(k); return true; } catch(e) { return false; }
}
function saveFailed(){ if (!saveWarned) { saveWarned = true; toast('浏览器的存储空间满了，新的记录存不下：先点「备份」留一份'); } }
function flush(){
  if (frozen) return;
  if (durDirty) { durDirty = false; writeStore(DUR_KEY, DUR); }
  if (!saveT) return;
  clearTimeout(saveT); saveT = 0;
  // 本地歌曲清单单独存。存不下的话，上次存好的那份还在，这次的改动留到下回再试；
  // 1.0 版是和记录存在一起的，搬不出来就照老样子存
  let localOk = true;
  if (localDirty) {
    if (writeStore(LOCAL_KEY, S.localSongs)) localDirty = embedded = false;
    else localOk = embedded;
  }
  const str = JSON.stringify(embedded ? S : Object.assign({}, S, { localSongs: undefined }));
  const mainOk = putStore(KEY, str);
  if (mainOk) BASE = str;
  if (!mainOk || !localOk) saveFailed();
}
function persist(){ if (!saveT && !frozen) saveT = setTimeout(flush, 300); }
function save(){ IDX = null; persist(); }
function saveLocalSongs(){ localDirty = true; save(); }
function savePlaylist(){ if (!writeStore(PL_KEY, PL)) toast('歌单太大，浏览器存不下：刷新后要重新导入'); }
window.addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

function registerLocal(m){
  IDX = null;
  if (SONGS.has(m.id)) Object.assign(SONGS.get(m.id), m);
  else { D.songs.push(m); SONGS.set(m.id, m); }
}
// 歌单变了、或者恢复了备份之后，重新整理一遍
function rebuildData(){
  D.songs = []; SONGS.clear(); IDX = null;
  const list = PL ? PL.songs : [];
  list.forEach(s => { D.songs.push(s); SONGS.set(s.id, s); });
  const r = rankArtists(list);
  COUNT = r.count; TOP = r.top; MORE = r.more;
  MATCHER = createMatcher(list);
  Object.values(S.localSongs).forEach(m => { if (!SONGS.has(m.id)) registerLocal(m); });
}

// 另一个标签页改了数据：这边跟上，免得两边互相覆盖。看哪位歌手、怎么筛选排序，各个标签页各管各的
// 页面上看得见的那部分记录。另一边只是多听了几秒（进度每 5 秒存一次）时它不变，这边就不用重画
const viewSig = s => JSON.stringify([s.rating, s.records, s.settings, s.pinned, s.folderArtists, s.folderOff, s.localArtists, Object.keys(s.listened).filter(id => s.listened[id].done)]);
const parse = str => { try { return JSON.parse(str); } catch(e) { return null; } };
window.addEventListener('storage', e => {
  if (e.storageArea !== localStorage || frozen) return;
  // 那边清空了所有数据：这边手里还没存的东西不能再写回去
  if (e.key === null || (e.key === KEY && e.newValue == null)) { frozen = true; clearTimeout(saveT); location.reload(); return; }
  if (e.key === KEY) {
    const raw = parse(e.newValue);
    let next = cleanState(raw);
    if (localDirty || !(isObj(raw) && isObj(raw.localSongs))) next.localSongs = S.localSongs;
    // 这边刚改的还没来得及存（保存会攒 0.3 秒）：两边的改动合在一起，这边改过的条目以这边为准
    if (saveT) next = mergeState(cleanState(parse(BASE)), S, next);
    BASE = e.newValue;
    ['current', 'filter', 'sort', 'lyricsOpen', 'helpHidden'].forEach(k => { if (k in S) next[k] = S[k]; else delete next[k]; });
    // 这边正在放的歌：进度取两边大的
    const mine = curId != null && S.listened[curId];
    if (mine) { const t = next.listened[curId] || { sec: 0, done: false }; next.listened[curId] = { sec: Math.max(mine.sec, t.sec), done: mine.done || t.done }; }
    const same = viewSig(S) === viewSig(next);
    S = next;
    if (same) { IDX = null; return; }
    rebuildData(); applyVolume(); renderAll(); renderPlayer();
  } else if (e.key === LOCAL_KEY) {
    const raw = readStore(LOCAL_KEY); if (!isObj(raw)) return;
    S.localSongs = cleanState({ localSongs: raw }).localSongs;
    rebuildData(); dropMissing(); renderAll();
  } else if (e.key === PL_KEY) {
    PL = cleanPlaylist(readStore(PL_KEY));
    rebuildData(); rematch(); dropMissing(); renderAll(); buildAllFolderSongs();
  } else if (e.key === DUR_KEY) {
    Object.assign(DUR, cleanDurations(readStore(DUR_KEY)));
  }
});
// 正在放的歌已经不在了（换了歌单、恢复了备份）：停下来
function dropMissing(){ if (curId != null && !SONGS.has(curId)) stopPlayback(); }

// ---------- helpers ----------
const isDemo = s => !!(PL && PL.demo && !s.local);
// 不同规格的叫法
const WORDS = {
  vinyl: { my: '我的唱片', put: '装进唱片', it: '这张唱片' },
  tape: { my: '我的磁带', put: '装进磁带', it: '这盘磁带' },
  cd: { my: '我的 CD', put: '装进 CD', it: '这张 CD' },
};
const disc = color => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#25221b"/><circle cx="20" cy="20" r="13" fill="#0b0a08"/><circle cx="20" cy="20" r="9" fill="none" stroke="#2e2a22"/><circle cx="20" cy="20" r="4" fill="${color}"/></svg>`);
const NOPIC = disc('#f5c542'), DEMO_PICS = [disc('#84a9d6'), disc('#5cc98a'), disc('#ff9a4d')];
function coverFor(dir){
  if (!dir) return null;
  if (!COVER.has(dir)) {
    const up = dir.split('/');
    if (up.length > 2 && /^(cd|disc)\s*\d+$/i.test(up[up.length - 1])) return coverFor(up.slice(0, -1).join('/'));   // 封面放在 CD1 的上一层
    return null;
  }
  if (!COVER_URL.has(dir)) COVER_URL.set(dir, URL.createObjectURL(COVER.get(dir).file));
  return COVER_URL.get(dir);
}
function pic(s){
  if (LOCAL_PIC.has(s.id)) return LOCAL_PIC.get(s.id);
  const loc = LOCAL.get(s.id), u = loc ? coverFor(loc.path.split('/').slice(0, -1).join('/')) : null;
  if (u) { LOCAL_PIC.set(s.id, u); return u; }
  return isDemo(s) ? DEMO_PICS[Math.max(0, TOP.indexOf(s.ar[0])) % DEMO_PICS.length] : NOPIC;
}
// 一位歌手的歌：歌单里的 + 本地文件夹里的（这位歌手打开了「按文件夹加曲目」才算）
function songsOf(a){
  if (!IDX) {
    IDX = new Map(); const fa = new Set(S.folderArtists);
    D.songs.forEach(s => s.ar.forEach(x => { if (s.local && !fa.has(x)) return; if (!IDX.has(x)) IDX.set(x, []); IDX.get(x).push(s); }));
  }
  return IDX.get(a) || [];
}
const albumSort = (x, y) => (x.year || 9999) - (y.year || 9999) || String(x.al).localeCompare(String(y.al), 'zh') || (x.no || 0) - (y.no || 0);
const L = id => S.listened[id] || (S.listened[id] = { sec:0, done:false });
const isDone = id => !!(S.listened[id] && S.listened[id].done);
const NO_REC = { A: [], B: [] };
const recOf = a => S.records[a] || NO_REC;                                   // 只看
function rec(a){ return S.records[a] || (S.records[a] = { A:[], B:[] }); }   // 要改
const durS = id => { const s = SONGS.get(id); return s ? s.dt / 1000 : 0; };
// 唱片里记着、但现在找不到的歌（比如换过歌单）：不显示也不删，歌回来了还在原位
const known = list => list.filter(id => SONGS.has(id));
function sideTime(list){ return sideSec(known(list).map(durS), S.settings.gap); }
const limitS = () => S.settings.limit * 60;
function inRecord(a, id){ const r = S.records[a]; return r ? (r.A.includes(id) ? 'A' : r.B.includes(id) ? 'B' : null) : null; }
let toastT;
function toast(msg){
  const t = $('toast'); t.textContent = msg;
  // 放到最上层（popover）：开着对话框的时候也看得见。不支持的浏览器里它就是页面上的一个浮层
  if (t.showPopover) { try { if (t.matches(':popover-open')) t.hidePopover(); t.showPopover(); } catch(e) {} }
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => { t.classList.remove('show'); if (t.hidePopover) { try { t.hidePopover(); } catch(e) {} } }, Math.min(8000, 2400 + msg.length * 60));
}
const canModal = d => typeof d.showModal === 'function';
// 要用户拿主意的时候：两个按钮都写明点了会怎样
function ask({ title, text, yes, no, danger }){
  return new Promise(res => {
    const d = $('askDlg');
    if (!canModal(d)) { res(window.confirm(title + '\n' + text)); return; }
    $('askTitle').textContent = title; $('askText').textContent = text;
    $('askYes').textContent = yes; $('askNo').textContent = no;
    $('askYes').className = 'btn ' + (danger ? 'danger' : 'primary');
    let fin = false;
    const done = v => { if (fin) return; fin = true; res(v); if (d.open) d.close(); };
    $('askYes').onclick = () => done(true);
    $('askNo').onclick = () => done(false);
    d.onclose = () => done(false);
    d.showModal();
  });
}

// ---------- sidebar ----------
// 歌单排行 = 首数最多的前几位 + 自己加进来的；本地歌手 = 有自己的文件夹、或本地有 3 首以上的；其余的收在「更多歌手」里
const pinned = () => S.pinned.filter(a => COUNT[a] && !TOP.includes(a));
const ranked = () => TOP.concat(pinned()).map((a, i) => [a, i]).sort((x, y) => COUNT[y[0]] - COUNT[x[0]] || x[1] - y[1]).map(x => x[0]);
function sideModel(){
  const R = ranked(), inR = new Set(R), n = new Map();
  // 本地有歌的歌手都列出来，关掉了「文件夹曲目」的也一样：不列的话就没地方把它再打开了
  Object.values(S.localSongs).forEach(m => { const a = m.ar[0], s = SONGS.get(m.id); if (s && s.local) n.set(a, (n.get(a) || 0) + 1); });
  const big = new Set(S.localArtists.filter(a => n.has(a))); for (const [a, c] of n) if (c >= 3) big.add(a);
  const byCount = (x, y) => y[1] - x[1] || x[0].localeCompare(y[0], 'zh');
  const LA = [...big].filter(a => !inR.has(a)).map(a => [a, songsOf(a).length]).sort(byCount).map(x => x[0]);
  const inLA = new Set(LA), pin = new Set(pinned());
  const more = MORE.filter(a => !pin.has(a) && !inLA.has(a)), inMore = new Set(more);
  const minor = [...n.keys()].filter(a => !inR.has(a) && !inLA.has(a) && !inMore.has(a)).map(a => [a, n.get(a)]).sort(byCount).map(x => x[0]);
  return { R, LA, UR: more.concat(minor) };
}
let moreOpen = null;   // 「更多歌手」展开着没有。null = 还没定，第一次按当前歌手在不在里面来定
function renderSide(m){
  const { R, LA, UR } = m, cur = S.current, pin = pinned();
  let h = '';
  if (R.length) {
    const tieCount = COUNT[TOP[TOP.length-1]];
    const tied = TOP.filter(a => COUNT[a] === tieCount).length > 1 && TOP.length > 10;
    const songTotal = new Set(R.flatMap(a => songsOf(a).map(s => s.id))).size;
    h += `<div class="side-h"><span>歌单排行</span><span>已听完 / 首数</span></div><div class="side-sum">${R.length} 位歌手 · 共 ${songTotal} 首</div>`;
    let rank = 0, prev = -1;
    R.forEach((a, i) => {
      if (COUNT[a] !== prev) { rank = i + 1; prev = COUNT[a]; }
      h += artBtn(a, rank, pin.includes(a) ? '自选' : tied && TOP.includes(a) && COUNT[a] === tieCount ? '并列' : '');
    });
  }
  if (LA.length) {
    const lt = new Set(LA.flatMap(a => songsOf(a).map(s => s.id))).size;
    h += `<div class="side-h ${R.length ? 'side-h2' : ''}"><span>📁 本地歌手</span><span>已听完 / 首数</span></div><div class="side-sum">${LA.length} 位歌手 · 共 ${lt} 首${R.length ? '（不在排行里）' : ''}</div>`;
    LA.forEach((a, i) => { h += artBtn(a, i + 1, ''); });
  }
  if (UR.length) {
    if (moreOpen === null) moreOpen = UR.includes(cur);
    // 歌少的歌手：收起来的一组，点开就是和上面一样的列表（几百位时用上面的搜索框找）
    h += `<details class="more" id="moreBox" ${moreOpen ? 'open' : ''}><summary>更多歌手（${UR.length} 位）</summary>${UR.map(a => artBtn(a, '·', '')).join('')}</details>`;
  }
  if (pin.includes(cur)) h += `<button class="btn pinBtn" id="pinBtn">移出排行：${esc(cur)}</button>`;
  else if (COUNT[cur] && !TOP.includes(cur)) h += `<button class="btn pinBtn" id="pinBtn">＋ 把 ${esc(cur)} 加入排行</button>`;
  $('sideList').innerHTML = h;
  $('sideQ').hidden = R.length + LA.length + UR.length <= 12 && !$('artQ').value;
  const box = $('moreBox');
  if (box) box.addEventListener('toggle', () => { if (!$('artQ').value.trim()) moreOpen = box.open; });
  filterSide();
}
function artBtn(a, rank, tag){
  const list = songsOf(a), done = list.filter(s => isDone(s.id)).length;
  const r = S.records[a], n = r ? known(r.A).length + known(r.B).length : 0;
  return `<button class="art ${a===S.current?'on':''}" data-a="${esc(a)}" ${a===S.current?'aria-current="true"':''}>
    <span class="rk">${rank}</span><span class="nm" title="${esc(a)}">${esc(a)}</span>
    <span class="ct">${tag?`<span class="tie">${tag}</span> `:''}${done}/${list.length}${n?` · 装${n}`:''}</span>
    <span class="bar"><i style="width:${list.length?done/list.length*100:0}%"></i></span></button>`;
}
// 搜索框：按名字筛歌手（不分大小写、繁简、空格）
function filterSide(){
  const q = nz($('artQ').value);
  let shown = 0;
  $('side').classList.toggle('searching', !!q);
  $('sideList').querySelectorAll('.art').forEach(b => { const hit = !q || nz(b.dataset.a).includes(q); b.hidden = !hit; if (hit) shown++; });
  const box = $('moreBox');
  if (box) box.open = q ? true : !!moreOpen;
  $('sideNone').hidden = !(q && !shown);
}
$('artQ').addEventListener('input', filterSide);
$('side').addEventListener('click', e => {
  const b = e.target.closest('.art');
  if (b) {
    if (b.closest('.more')) moreOpen = true;
    S.current = b.dataset.a; selTrk = null; save();
    if (DRAWER) { $('artQ').value = ''; closeDlg('sideDlg'); window.scrollTo(0, 0); }
    if (PHONE) setView('songs');
    renderAll(); return;
  }
  if (e.target.closest('#pinBtn')) {
    const cur = S.current;
    if (S.pinned.includes(cur)) { S.pinned = S.pinned.filter(x => x !== cur); toast(`${cur} 移出了排行（还能在「更多歌手」里找到）`); }
    else { S.pinned.push(cur); toast(`${cur} 加进了排行`); }
    save(); renderAll();
  }
});

// ---------- song list ----------
const playingNow = id => curId === id && curMode !== 'ext' && !audio.paused;
function renderSongs(){
  const a = S.current, F = formatOf(S.settings), W = WORDS[F.kind];
  const all = songsOf(a);
  // 歌单里的歌在前（按歌单顺序），文件夹里的歌在后（按专辑年份、曲目号）
  const fav = all.filter(s => !s.local), folder = all.filter(s => s.local).sort(albumSort);
  const favN = fav.length, folderN = folder.length;
  let list = fav.concat(folder);
  const total = list.length, done = list.filter(s => isDone(s.id)).length;
  const mins = list.reduce((t,s) => t + s.dt, 0) / 60000;
  if (!(folderN && favN) && (S.filter === 'fav' || S.filter === 'folder')) S.filter = 'all';
  if (!favN && S.sort === 'old') S.sort = 'liked';
  if (S.filter === 'todo') list = list.filter(s => !isDone(s.id));
  if (S.filter === 'done') list = list.filter(s => isDone(s.id));
  if (S.filter === 'rec') list = list.filter(s => inRecord(a, s.id));
  if (S.filter === 'fav') list = list.filter(s => !s.local);
  if (S.filter === 'folder') list = list.filter(s => s.local);
  if (S.sort === 'rating') list = list.slice().sort((x,y) => (S.rating[y.id]||0) - (S.rating[x.id]||0));
  if (S.sort === 'dur') list = list.slice().sort((x,y) => x.dt - y.dt);
  if (S.sort === 'old') list = list.filter(s => !s.local).reverse().concat(list.filter(s => s.local));
  const grouped = folderN && (S.sort === 'liked' || S.sort === 'old');
  const chip = (k, t) => `<button class="chip ${S.filter===k?'on':''}" data-f="${k}" aria-pressed="${S.filter===k}">${t}</button>`;
  const folderOn = S.folderArtists.includes(a);
  const folderBtn = PL && PL.demo ? ''
    : folderOn ? (favN ? `<button class="btn sm on" id="folderArt" aria-pressed="true" title="点一下关掉，只看歌单里的歌">📁 文件夹曲目 ✓</button>` : '')
    : `<button class="btn sm" id="folderArt" aria-pressed="false" title="把本地文件夹里这位歌手的所有歌都列出来">📁 按文件夹加曲目</button>`;
  const statTxt = folderN && favN ? `${total} 首（歌单 ${favN} + 文件夹 ${folderN}）` : `${total} 首`;
  let h = `<div class="sh"><div class="sh-t"><h2>${esc(a)}</h2><button class="btn sm only-drawer" id="artOpen" aria-haspopup="dialog">☰ 换歌手</button></div>
    <span class="stat">${statTxt} · ${Math.round(mins)} 分钟 · 已听完 ${done}</span>${folderBtn}
    <div class="spacer"></div>
    <div class="chips">${chip('all','全部')}${folderN && favN ? chip('fav','歌单里的') + chip('folder','文件夹') : ''}${chip('todo','未听完')}${chip('done','已听完')}${chip('rec','已装盘')}</div>
    <label class="ctl">排序 <select id="sortSel">
      <option value="liked">${favN ? '歌单顺序' : '按专辑'}</option>${favN ? '<option value="old">歌单倒序</option>' : ''}
      <option value="rating">评分高在前</option><option value="dur">时长短在前</option></select></label></div>`;
  if (!total) h += `<div class="empty">${folderOn ? '这位歌手名下还没有歌。' : '这位歌手在文件夹里的歌现在没有列出来，点上面的「📁 按文件夹加曲目」。'}</div>`;
  else if (!list.length) h += '<div class="empty">这个筛选下没有歌。</div>';
  let lastGroup = null;
  const noW = String(list.length).length;
  list.forEach((s, i) => {
    if (grouped) {
      const g = s.local ? (s.year ? s.year + ' · ' : '') + s.al : '♥ 歌单里的歌';
      if (g !== lastGroup) { h += `<div class="alb-h">${esc(g)}</div>`; lastGroup = g; }
    }
    const id = Number(s.id), st = S.listened[id] || { sec:0, done:false };
    const pct = s.dt ? Math.min(100, Math.round(st.sec / (s.dt/1000) * 100)) : 0;
    const side = inRecord(a, id);
    const loc = LOCAL.get(id);
    const srcPill = loc ? `<span class="pill" title="${esc(loc.path)}">${loc.playable ? '本地可播' + (loc.ver ? '·其他版本' : '') : '本地 .' + esc(loc.ext) + '（放不了）'}</span>`
      : isDemo(s) ? '<span class="pill">示例音</span>' : `<span class="pill">${s.local ? '文件夹没连上' : '没有本地文件'}</span>`;
    const pillState = st.done ? '<span class="pill done">✓ 已听完</span>' : pct > 0 ? `<span class="pill part">听了 ${pct}%</span>` : srcPill;
    const r = S.rating[id] || 0;
    const stars = `<span class="stars ${st.done?'':'locked'}" role="group" aria-label="${r ? r + ' 星' : '还没打分'}" title="${st.done?'给这首打分':'听完才能打分'}">` +
      [1,2,3,4,5].map(n => `<button data-star="${n}" data-id="${id}" ${st.done?'':'disabled'} class="${n<=r?'on':''}" aria-label="${n} 星" aria-pressed="${n===r}">★</button>`).join('') + '</span>';
    const canAdd = st.done && s.dt > 0;
    const addBtn = side ? `<span class="pill inrec">${F.sides === 1 && side === 'A' ? '已装盘' : '在 ' + side + ' 面'}</span><button class="btn sm" data-del="${id}">移出</button>`
      : `<button class="btn sm ${canAdd?'em':''}" data-add="${id}" ${canAdd?'':'disabled'} title="${!st.done ? '听完才能装盘' : !s.dt ? '还不知道这首歌多长：连接本地文件，或者在歌单里写上时长' : W.put}">${W.put}</button>`;
    const others = s.ar.filter(x => x !== a);
    const sub = [s.al, others.length ? '合作：' + others.join('/') : ''].filter(Boolean).join(' · ');
    const on = playingNow(id);
    h += `<div class="row ${curId===id?'playing':''}" data-id="${id}">
      <span class="no" style="min-width:${noW}ch">${i+1}</span>
      <button class="pbtn" data-play="${id}" data-n="${esc(s.n)}" aria-label="${on ? '暂停' : '播放'} ${esc(s.n)}">${on ? '❚❚' : '▶'}</button>
      <img loading="lazy" src="${esc(pic(s))}" alt="">
      <div class="tx"><div class="t" title="${esc(s.n)}">${esc(s.n)}</div><div class="m">${esc(sub)}</div></div>
      <span class="dur">${s.dt ? fmt(s.dt/1000) : '--:--'}</span>
      <div class="r">${pillState}${stars}${addBtn}</div></div>`;
  });
  $('songs').innerHTML = h;
  $('sortSel').value = S.sort;
  updateTabs();
}
// 整个列表只挂一处点击处理：列表重画多少次都不用重新绑
$('songs').addEventListener('click', e => {
  const t = e.target.closest('button,a,input,select,.stars');
  if (t) {
    const d = t.dataset;
    if (t.id === 'folderArt') toggleFolderArtist(S.current);
    else if (t.id === 'artOpen') openSide();
    else if (d.f) { S.filter = d.f; save(); renderSongs(); }
    else if (d.play) play(+d.play);
    else if (d.star && !t.disabled) { const id = +d.id, n = +d.star; if (S.rating[id] === n) delete S.rating[id]; else S.rating[id] = n; save(); renderSongs(); renderRec(); }
    else if (d.add) addToRecord(+d.add);
    else if (d.del) removeFromRecord(+d.del);
    return;
  }
  const row = e.target.closest('.row');
  if (!row || e.detail > 1) return;                                  // 双击的第二下不算，免得刚开始放又暂停
  if (window.getSelection && String(window.getSelection())) return;   // 正在选文字
  play(+row.dataset.id);
});
$('songs').addEventListener('change', e => { if (e.target.id === 'sortSel') { S.sort = e.target.value; save(); renderSongs(); } });
// 开始放、暂停、换歌：只改正在放的那一行，不重画整个列表
function markPlaying(){
  $('songs').querySelectorAll('.row').forEach(r => {
    const id = +r.dataset.id, b = r.querySelector('.pbtn'), on = playingNow(id);
    r.classList.toggle('playing', curId === id);
    if (b) { b.textContent = on ? '❚❚' : '▶'; b.setAttribute('aria-label', (on ? '暂停 ' : '播放 ') + b.dataset.n); }
  });
  const a = S.current, r = a && recOf(a), d = $('rec').querySelector('.disc');
  if (d) d.classList.toggle('spin', curId != null && !audio.paused && (r.A.includes(curId) || r.B.includes(curId)));
}

// ---------- record ----------
const packOpts = () => ({ limit: limitS(), gap: S.settings.gap, sides: formatOf(S.settings).sides });
let selTrk = null;   // 手指操作时点中的那首（点一下才出现上移、下移这些按钮）
function addToRecord(id){
  const a = S.current, r = rec(a), s = SONGS.get(id);
  if (!s) return;
  if (!isDone(id)) { toast('先完整听完这首，才能装盘'); return; }
  if (!s.dt) { toast('还不知道这首歌多长：连接本地文件，或者在歌单里写上时长'); return; }
  if (inRecord(a, id)) return;
  const o = packOpts();
  const { side, overflow } = chooseSide({ A: known(r.A).map(durS), B: known(r.B).map(durS) }, durS(id), o);
  r[side].push(id); save(); renderAll();
  if (overflow) toast(o.sides === 1 ? '已经放不下了，先放进去（会超时，请调整）' : `两面都放不下了，先放进 ${side} 面（会超时，请调整）`);
  else if (PHONE) toast(o.sides === 1 ? `已装盘：${s.n}` : `已装进 ${side} 面：${s.n}`);
}
function removeFromRecord(id){
  const r = S.records[S.current]; if (!r) return;
  r.A = r.A.filter(x => x !== id); r.B = r.B.filter(x => x !== id);
  if (selTrk === id) selTrk = null;
  save(); renderAll();
}
function autoPack(){
  const a = S.current, old = recOf(a);
  // 这位歌手听完的歌，加上已经装在盘里、但现在不在列表里的（比如关掉了「文件夹曲目」）
  const list = [...new Set(songsOf(a).concat(known(old.A.concat(old.B)).map(id => SONGS.get(id))))].filter(s => isDone(s.id) && s.dt > 0);
  if (!list.length) { toast('还没有听完的歌，先去听几首吧'); return; }
  const r = packByRating(list.map(s => ({ id: s.id, dur: s.dt / 1000, rating: S.rating[s.id] || 0 })), packOpts());
  // 现在找不到的歌（换过歌单、没连上文件夹）留在原来那一面的末尾，歌回来了还在
  const lost = list => list.filter(id => !SONGS.has(id));
  S.records[a] = { A: r.A.concat(lost(old.A)), B: r.B.concat(lost(old.B)) }; selTrk = null; save(); renderAll();
  const skipped = r.skipped.map(id => SONGS.get(id).n);
  toast(skipped.length ? `已按评分装盘；放不下：${skipped.slice(0,4).join('、')}${skipped.length>4?' 等 '+skipped.length+' 首':''}` : '已按评分装盘');
}
let recInfo = { n: 0, time: 0, over: false };
function renderRec(){
  const a = S.current, r = recOf(a), lim = limitS(), F = formatOf(S.settings), one = F.sides === 1, W = WORDS[F.kind];
  const shownIds = { A: known(r.A), B: known(r.B) }, lost = r.A.length + r.B.length - shownIds.A.length - shownIds.B.length;
  const tA = sideTime(r.A), tB = sideTime(r.B);
  const ids = shownIds.A.concat(shownIds.B);
  if (selTrk != null && !ids.includes(selTrk)) selTrk = null;
  const best = ids.slice().sort((x,y) => (S.rating[y]||0) - (S.rating[x]||0))[0];
  const first = songsOf(a)[0];
  const cover = best != null ? pic(SONGS.get(best)) : first ? pic(first) : NOPIC;
  const spinning = curId != null && ids.includes(curId) && !audio.paused;
  let h = `<div class="rec-top"><div class="disc ${spinning?'spin':''}"><div class="lbl" style="background-image:url('${esc(cover)}')"></div></div>
    <div><h3>${esc(a)} · ${W.my}</h3><div class="tot">${ids.length} 首 · 共 ${fmt(tA + tB)}</div>
    <div class="tot">${esc(F.name)} · ${one ? '' : '每面'}上限 ${fmt(lim)} · 歌间 ${S.settings.gap} 秒</div></div></div>
    <div class="rec-actions">
      <button class="btn primary" id="autoBtn">按评分自动装盘</button>
      <button class="btn" id="copyBtn" ${ids.length?'':'disabled'}>复制歌单</button>
      <button class="btn" id="clearBtn" ${ids.length?'':'disabled'}>清空</button>
    </div>`;
  let anyOver = false;
  (one && !shownIds.B.length ? ['A'] : ['A','B']).forEach(sd => {
    const t = sd === 'A' ? tA : tB, list = shownIds[sd];
    const unused = one && sd === 'B';                 // 只有一面的规格，B 面用不上
    const over = unused ? list.length > 0 : t > lim;
    if (over) anyOver = true;
    const title = one ? (sd === 'A' ? '曲目' : 'B 面（这个规格用不上）') : sd + ' 面';
    const tm = unused ? '请移到上面或移出' : `${fmt(t)} / ${fmt(lim)}${over ? ' ⚠ 超时 ' + fmt(t - lim) : ' 剩 ' + fmt(lim - t)}`;
    h += `<div class="sideblk ${over?'over':''}"><div class="hd"><span>${title}</span><span class="tm">${tm}</span></div>
      <div class="meter"><i style="width:${unused ? 100 : Math.min(100, t/lim*100)}%"></i></div>
      <div class="drop" data-side="${sd}">` +
      (list.length ? list.map((raw, i) => {
        const id = Number(raw), s = SONGS.get(id), st = S.rating[id] || 0;
        const op = (mv, ic, lb, off, full) => `<button data-mv="${mv}" aria-label="${full || lb}" title="${full || lb}" ${off?'disabled':''}><span class="ic">${ic}</span><span class="lb">${lb}</span></button>`;
        return `<div class="trk ${selTrk===id?'sel':''}" draggable="true" data-id="${id}" data-side="${sd}">
          <span class="no">${i+1}</span>
          <span class="tt" title="${esc(s.n)}">${esc(s.n)}${st?`<small>${'★'.repeat(st)}</small>`:''}</span>
          <span class="dur">${fmt(s.dt/1000)}</span>
          <button class="pick" data-pick aria-expanded="${selTrk===id}" aria-label="调整「${esc(s.n)}」的位置" title="调整位置">⋯</button>
          <span class="ops">${op('up', '↑', '上移', i === 0)}${op('down', '↓', '下移', i === list.length - 1)}${one && sd === 'A' ? '' : op('flip', '⇄', one ? '移到上面' : '换面', false, one ? '' : '换到另一面')}${op('del', '✕', '移出')}</span></div>`;
      }).join('') : '<div class="hint">把听完的歌装进来' + (TAP ? '' : '，或者拖到这里') + '</div>') + '</div></div>';
  });
  const left = songsOf(a).filter(s => isDone(s.id) && !inRecord(a, s.id)).length;
  if (anyOver) h += `<div class="warnbox">⚠ ${
    one && shownIds.B.length ? '这个规格只有一面，B 面的歌用不上：换到上面，或者移出。'
    : F.kind === 'vinyl' ? `有一面超过 ${fmt(lim)}。刻制黑胶每面越长，音量越小、低音越弱，建议移出一两首或换到另一面。`
    : F.kind === 'tape' ? `有一面超过 ${fmt(lim)}，磁带录不下，移出一两首或换到另一面。`
    : `超过 ${fmt(lim)}，一张放不下，移出一两首。`}</div>`;
  if (lost) h += `<div class="hint">${W.it}里还有 ${lost} 首歌现在找不到（可能换过歌单或没连上文件夹），先不显示，歌回来了还在原位。</div>`;
  const tip = F.kind === 'vinyl' ? '每面开头放节奏强的歌，结尾放安静的抒情歌，内圈音质更稳。'
    : F.kind === 'tape' ? '两面尽量排得一样长，翻面时不用快进。' : '按你想听的顺序排就行，开头放最抓耳的一首。';
  h += `<div class="hint">${ids.length && TAP ? '点一首歌，可以上移、下移、换面或移出 · ' : ''}${left ? `还有 ${left} 首听完但没装盘的歌 · ` : ''}提示：${tip}</div>`;
  // 重画之前记下焦点在哪首歌的哪个按钮上，画完放回去：用键盘连着按「上移」不会丢焦点
  const fe = document.activeElement, ft = fe && fe.closest && $('rec').contains(fe) ? fe.closest('.trk') : null;
  const keep = ft ? { id: ft.dataset.id, mv: fe.dataset.mv || '' } : null;
  $('rec').innerHTML = h;
  if (keep) {
    const bs = [...$('rec').querySelectorAll(`.trk[data-id="${keep.id}"] button`)].filter(b => !b.disabled && b.offsetParent);
    const b = bs.find(x => (x.dataset.mv || '') === keep.mv) || bs[0];
    if (b) b.focus({ preventScroll: true });
  }
  recInfo = { n: ids.length, time: tA + tB, over: anyOver };
  updateTabs();
  $('autoBtn').onclick = async () => {
    if (ids.length && !(await ask({ title: '按评分重新装盘？', text: '会按评分从高到低重新排，覆盖现在的顺序。', yes: '重新装盘', no: '保留现在的顺序' }))) return;
    autoPack();
  };
  $('copyBtn').onclick = () => showText(`${a} · 曲目单`, recordText(a));
  $('clearBtn').onclick = async () => {
    if (await ask({ title: `清空${W.it}？`, text: '只清掉排好的曲目，听歌记录和评分都会保留。', yes: '清空曲目', no: '不清空', danger: true })) { delete S.records[a]; selTrk = null; save(); renderAll(); }
  };
  $('rec').querySelectorAll('.trk').forEach(el => {
    const id = +el.dataset.id, sd = el.dataset.side;
    el.addEventListener('click', e => {
      const b = e.target.closest('[data-mv]');
      if (b) { move(id, sd, b.dataset.mv); return; }
      if (TAP) { selTrk = selTrk === id ? null : id; renderRec(); }
    });
    el.addEventListener('dragstart', e => { el.classList.add('dragging'); e.dataTransfer.setData('text/plain', JSON.stringify({ id, sd })); e.dataTransfer.effectAllowed = 'move'; });
    el.addEventListener('dragend', () => el.classList.remove('dragging'));
  });
  $('rec').querySelectorAll('.drop').forEach(z => {
    z.addEventListener('dragover', e => { e.preventDefault(); z.classList.add('dragover'); });
    z.addEventListener('dragleave', () => z.classList.remove('dragover'));
    z.addEventListener('drop', e => {
      e.preventDefault(); z.classList.remove('dragover');
      let p; try { p = JSON.parse(e.dataTransfer.getData('text/plain')); } catch(err) { return; }
      const to = z.dataset.side, list = rec(a);
      if (!p || !list[p.sd] || !list[p.sd].includes(p.id)) return;
      // 放在哪一首前面：按屏幕上看得见的曲目算（唱片里可能还记着几首现在不显示的歌）
      const items = [...z.querySelectorAll('.trk')].filter(it => +it.dataset.id !== p.id);
      const next = items.find(it => { const b = it.getBoundingClientRect(); return e.clientY < b.top + b.height/2; });
      list[p.sd].splice(list[p.sd].indexOf(p.id), 1);
      const at = next ? list[to].indexOf(+next.dataset.id) : -1;
      if (at < 0) list[to].push(p.id); else list[to].splice(at, 0, p.id);
      save(); renderAll();
    });
  });
}
function move(id, sd, mv){
  const r = rec(S.current), list = r[sd], i = list.indexOf(id);
  if (i < 0) return;
  // 上移、下移是和屏幕上的上一首、下一首换位置；中间夹着的、现在不显示的歌不算
  if (mv === 'up') { let j = i - 1; while (j >= 0 && !SONGS.has(list[j])) j--; if (j < 0) return; list.splice(i, 1); list.splice(j, 0, id); }
  else if (mv === 'down') { let j = i + 1; while (j < list.length && !SONGS.has(list[j])) j++; if (j >= list.length) return; list.splice(i, 1); list.splice(j, 0, id); }
  else if (mv === 'flip') { list.splice(i, 1); r[sd === 'A' ? 'B' : 'A'].push(id); }
  else if (mv === 'del') { list.splice(i, 1); if (selTrk === id) selTrk = null; }
  save(); renderAll();
}
function recordText(a){
  const r = S.records[a]; if (!r) return '';
  const F = formatOf(S.settings), one = F.sides === 1;
  const tracks = list => known(list).map(id => { const s = SONGS.get(id); return { n: s.n, ar: s.ar, al: s.al && s.al !== '单曲' ? s.al : '', dur: s.dt / 1000 }; });
  return recordTextOf({ artist: a, label: F.label, gap: S.settings.gap, sides: [
    { title: one ? '曲目' : 'A 面', prefix: one ? '' : 'A', tracks: tracks(r.A) },
    { title: 'B 面', prefix: 'B', tracks: tracks(r.B) } ] });
}
function showText(title, text){
  $('dlgTitle').textContent = title; $('dlgText').value = text;
  if (canModal($('dlg'))) $('dlg').showModal(); else alert(text);
}
$('dlgClose').onclick = () => $('dlg').close();
$('dlgCopy').onclick = async () => {
  const t = $('dlgText').value;
  try { await navigator.clipboard.writeText(t); toast('已复制'); }
  catch(e) { $('dlgText').select(); try { document.execCommand('copy'); toast('已复制'); } catch(e2) { toast('复制失败，请手动全选复制'); } }
};
$('dlgDl').onclick = () => download(($('dlgTitle').textContent || '歌单').replace(/[\\/:*?"<>|]/g, ' ') + '.txt', $('dlgText').value, 'text/plain');
function download(name, text, type){
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
  a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
$('exportAll').onclick = () => {
  const m = sideModel();
  const texts = [...new Set(m.R.concat(m.LA, m.UR, Object.keys(S.records)))].map(recordText).filter(Boolean);
  if (!texts.length) { toast('还没有装好的唱片'); return; }
  showText('全部歌单', texts.map((t, i) => `Vol.${i+1} ` + t).join('\n────────────\n\n'));
};
$('backupBtn').onclick = () => download('黑胶装盘台-备份.json', JSON.stringify(Object.assign({ app: 'vinyl-builder', version: __VERSION__ }, S, { playlist: PL }), null, 1), 'application/json');
$('restoreBtn').onclick = () => $('restoreFile').click();
$('restoreFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  // 先把文件校验完、问过了，再动现在的数据
  let o;
  try { if (f.size > 64 << 20) throw new Error(); o = JSON.parse(await f.text()); if (!looksLikeBackup(o)) throw new Error(); }
  catch(err) { toast('这个文件不是有效的备份'); return; }
  const next = cleanState(o), pl = cleanPlaylist(o.playlist);
  const have = Object.keys(S.listened).length, got = Object.keys(next.listened).length;
  if (have && !(await ask({ title: '用这份备份覆盖现在的记录？', text: `备份里有 ${got} 首歌的听歌记录；现在这个浏览器里有 ${have} 首的记录，会被备份里的替换掉。`, yes: '恢复备份', no: '保留现在的' }))) return;
  S = next; moreOpen = null; selTrk = null;
  LAST_FOLDERS = next.localFolders.slice();             // 备份里的本地歌曲是从这些文件夹读来的
  if (CONNECTED.length) S.localFolders = CONNECTED.slice();
  if (pl) { PL = pl; savePlaylist(); }
  saveLocalSongs(); rebuildData(); rematch(); dropMissing(); applyVolume(); renderAll(); toast('已恢复备份');
  buildAllFolderSongs();
};

// ---------- local files ----------
// 让浏览器读一个文件有多长。探测用的播放器用完要还回去：浏览器同时能开的播放器有上限，不还的话读到一千来个文件就读不动了
const probes = [];
function mediaDuration(file){
  return new Promise(res => {
    let u; try { u = URL.createObjectURL(file); } catch(e) { res(0); return; }
    const a = probes.pop() || new Audio(); let fin = false, timer = 0;
    const done = v => {
      if (fin) return; fin = true; clearTimeout(timer);
      a.onloadedmetadata = a.onerror = null;
      a.removeAttribute('src'); try { a.load(); } catch(e) {}
      URL.revokeObjectURL(u); probes.push(a); res(v);
    };
    a.preload = 'metadata';
    a.onloadedmetadata = () => done(isFinite(a.duration) ? a.duration : 0);
    a.onerror = () => done(0);
    timer = setTimeout(() => done(0), 8000);
    a.src = u;
  });
}
// 时长和年份：FLAC 读文件头，其他格式让浏览器读；读过的记在本机，下次连接不用再读
async function fileInfo(c){
  const sz = c.file.size, k = hashId(c.path + '|' + sz), chk = hashId(sz + '|' + (c.file.lastModified || 0) + '|' + c.path);
  const e = DUR[k];
  if (e && (e.length < 3 || e[2] === chk)) { c.dur = e[0]; c.fy = e[1] || null; return; }
  c.dur = 0; c.fy = null;
  try { const fi = c.ext === 'flac' ? await flacInfo(c.file) : null; if (fi) { c.dur = fi.dur; c.fy = fi.year; } } catch(e2) {}
  if (!c.dur && c.playable) { try { c.dur = await mediaDuration(c.file); } catch(e2) { c.dur = 0; } }
  // 第一次读到就取到 0.1 秒：和下次从记录里拿到的一样，「另一版本」的编号才不会变
  c.dur = c.dur > 0 && isFinite(c.dur) ? Math.round(c.dur * 10) / 10 : 0;
  if (c.dur) { DUR[k] = [c.dur, c.fy || 0, chk]; durDirty = true; }
}
async function pool(items, n, fn){
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const j = i++; await fn(items[j], j); } }));
}
const saveDur = () => { if (durDirty) { durDirty = false; writeStore(DUR_KEY, DUR); } };

// 把文件对到歌单里的歌上
function matchEntries(entries){
  let audioCount = 0, lrcCount = 0;
  for (const f of entries) {
    if (extOf(f.name) === 'lrc') { LRC.set(f.path.slice(0, -4).toLowerCase(), f.file); lrcCount++; continue; }
    const m = MATCHER.matchAudio(f); if (!m) continue;
    audioCount++;
    m.songs.forEach(s => mergeLocal(LOCAL, s.id, { file: f.file, ext: m.ext, playable: m.playable, path: f.path, ver: m.ver, rank: m.rank, alts: [] }));
  }
  return { audioCount, lrcCount };
}
// 歌单换了：用已经连上的文件重新对一遍
function rematch(){
  if (!ALL_FILES.length) return;
  LOCAL.clear(); LOCAL_PIC.clear();
  matchEntries(ALL_FILES);
}
// 认出歌手文件夹和散放的文件
function addFolderEntries(entries){
  const r = sortIntoArtists(entries, Object.keys(COUNT), S.folderArtists, S.localArtists);
  for (const [dir, f] of r.covers) if (!COVER.has(dir)) COVER.set(dir, f);
  const on = a => { if (!S.folderArtists.includes(a) && !S.folderOff.includes(a)) S.folderArtists.push(a); };
  for (const [a, files] of r.dirArtists) { ART_FILES.set(a, (ART_FILES.get(a) || []).concat(files)); on(a); }
  for (const a of r.major) if (!S.localArtists.includes(a)) S.localArtists.push(a);
  LOOSE.add(entries, r.flat.byPath);
  for (const a of r.flat.counts.keys()) on(a);
}
// 一位歌手的文件：自己的文件夹 + 散放在别处、文件名里写着这位歌手的
function candsOf(artist){
  const own = ART_FILES.get(artist) || [], seen = new Set(own.map(c => c.f.path));
  return own.concat(LOOSE.find(artist, !own.length).filter(c => !seen.has(c.f.path)));
}
const recordIds = () => new Set(Object.values(S.records).flatMap(r => r.A.concat(r.B)));
const hasRecords = (id, used) => used.has(id) || !!S.rating[id] || !!S.lyricOffset[id] || !!(S.listened[id] && (S.listened[id].done || S.listened[id].sec > 0));
// 一首歌的 id 变了：听歌记录、评分、歌词偏移、装盘位置都跟过去
function moveRecords(from, to, used){
  ['listened', 'rating', 'lyricOffset'].forEach(k => { if (S[k][from] != null) { S[k][to] = S[k][from]; delete S[k][from]; } });
  for (const r of Object.values(S.records)) for (const sd of ['A', 'B']) { const i = r[sd].indexOf(from); if (i >= 0) r[sd][i] = to; }
  if (used.delete(from)) used.add(to);
  if (curId === from) curId = to;
}
let folderBusy = false, folderAgain = false;
async function buildAllFolderSongs(){
  if (!ALL_FILES.length) return;
  if (folderBusy) { folderAgain = true; return; }
  folderBusy = true;
  let msg = '';
  try {
    const plSongs = PL ? PL.songs : [];
    // 歌单里已经有的歌不重复列。歌手 → Map(曲名 → 歌单里叫这个名字的歌)
    const favBy = new Map();
    plSongs.forEach(s => s.ar.forEach(a => {
      const k = nz(folderTitle(s.n, a)); if (!k) return;
      if (!favBy.has(a)) favBy.set(a, new Map());
      const m = favBy.get(a); if (!m.has(k)) m.set(k, []); m.get(k).push(s);
    }));
    const per = [];
    let attached = 0;
    for (const a of S.folderArtists) {
      const c = candsOf(a); if (!c.length) continue;
      const fav = favBy.get(a), hits = new Map();
      per.push([a, groupArtistFiles(a, c, fav ? new Set(fav.keys()) : new Set(), hits)]);
      // 曲名和歌单里某首歌一样的文件：挂到歌单的那首歌上（按文件名没对上的，在这里补上）
      for (const [k, files] of hits) for (const s of fav.get(k)) for (const f of files) {
        const had = LOCAL.has(s.id);
        mergeLocal(LOCAL, s.id, { file: f.file, ext: f.ext, playable: f.playable, path: f.path, ver: false, rank: f.rank, alts: [] });
        if (!had) attached++;
      }
    }
    if (attached) await fillDurations();
    const copies = per.flatMap(([, g]) => [...g.values()].flat());
    let done = 0;
    await pool(copies, 8, async c => {
      await fileInfo(c);
      if (++done % 300 === 0) toast(`正在读取本地歌曲信息 ${done} / ${copies.length}…`);
    });
    saveDur();
    const built = per.map(([a, g]) => [a, buildFolderSongs(a, g, S.localSongs)]);
    const items = built.flatMap(([, r]) => r.songs), rebuilt = new Set(per.map(p => p[0]));
    // 两首不同的歌偶尔会算出同一个 id：错开。歌单里的歌、这次没重新整理的歌手的歌，id 不动
    const reserved = new Set(plSongs.map(s => s.id));
    Object.values(S.localSongs).forEach(m => { if (!rebuilt.has(m.ar[0])) reserved.add(m.id); });
    dedupeSongIds(items, reserved);
    const used = recordIds(), live = new Set(items.map(it => it.meta.id));
    // 曲名的算法在 1.1 版改过（不再削掉歌名开头的数字）：记在旧 id 上的记录搬到现在的 id 上
    for (const it of items) for (const old of it.legacyIds) {
      if (live.has(old) || reserved.has(old) || !hasRecords(old, used) || hasRecords(it.meta.id, used)) continue;
      moveRecords(old, it.meta.id, used);
    }
    // 换了歌单或移除了歌单，原来算歌单里的歌现在只在文件夹里：记录搬到文件夹的那首上
    for (const [from, tos] of CARRY) {
      const to = tos.find(id => live.has(id));
      if (to == null || reserved.has(from) || !hasRecords(from, used) || hasRecords(to, used)) continue;
      moveRecords(from, to, used); CARRY.delete(from);
    }
    const isUsed = id => id === curId || hasRecords(id, used);
    const gone = new Set();
    // 以前按文件夹列出来的歌，现在歌单里有了：记录搬到歌单的那首上，文件夹的那首不再单独列
    for (const [a, m] of favBy) for (const [k, list] of m) {
      const old = hashId(nz(a) + ':' + k), o = S.localSongs[old];
      if (!o || o.ar[0] !== a || live.has(old)) continue;
      if (list.length === 1 && hasRecords(old, used) && !hasRecords(list[0].id, used)) moveRecords(old, list[0].id, used);
      if (!isUsed(old)) gone.add(old);
    }
    // 上次记下、这次在文件夹里已经找不到的歌：没有任何记录的清掉，有记录的留着。
    // 一个个选的文件不算数：这次没选到，不等于那首歌没了
    const picked = CONNECTED.includes(PICKED);
    const oldBy = new Map();
    Object.values(S.localSongs).forEach(m => { const a = m.ar[0]; if (!oldBy.has(a)) oldBy.set(a, []); oldBy.get(a).push(m.id); });
    let added = 0, skipped = 0, unreadable = 0;
    for (const [a, r] of built) {
      const made = new Set();
      for (const { meta, local, coverDirs } of r.songs) {
        S.localSongs[meta.id] = meta; registerLocal(meta); LOCAL.set(meta.id, local); made.add(meta.id);
        if (!LOCAL_PIC.has(meta.id)) { const u = coverFor(coverDirs[0]) || coverFor(coverDirs[1]); if (u) LOCAL_PIC.set(meta.id, u); }
      }
      if (!picked) (oldBy.get(a) || []).forEach(id => { if (!made.has(id) && !isUsed(id)) gone.add(id); });
      added += r.songs.length; skipped += r.skipped; unreadable += r.unreadable;
    }
    // 记着的歌是从哪些文件夹读来的，这次都连上了：整个文件夹都不见了的歌手，也照上面的办法清
    const complete = !picked && !PENDING.length && LAST_FOLDERS.length > 0 && LAST_FOLDERS.every(n => CONNECTED.includes(n));
    if (complete) for (const [a, ids] of oldBy) if (!rebuilt.has(a)) ids.forEach(id => { if (!isUsed(id)) gone.add(id); });
    if (gone.size) {
      D.songs = D.songs.filter(s => !(s.local && gone.has(s.id)));
      gone.forEach(id => { const s = SONGS.get(id); delete S.localSongs[id]; if (s && !s.local) return; SONGS.delete(id); LOCAL.delete(id); LOCAL_PIC.delete(id); });
    }
    if (complete) {
      const has = new Set(Object.values(S.localSongs).map(m => m.ar[0]));
      S.localArtists = S.localArtists.filter(a => has.has(a));
      S.folderArtists = S.folderArtists.filter(a => has.has(a) || rebuilt.has(a) || COUNT[a]);
    }
    if (per.length) {
      const why = [];
      if (skipped - unreadable) why.push(`${skipped - unreadable} 首只有 NCM、DSD、APE 这类浏览器放不了的格式`);
      if (unreadable) why.push(`${unreadable} 首读不出时长（文件可能不完整）`);
      msg = `本地音乐：${per.length} 位歌手，列出 ${added} 首` + (why.length ? `（另有 ${why.join('，')}，没列）` : '');
    }
  } catch(e) { msg = '整理本地歌曲时出了点问题：' + (e && e.message || e); }
  finally { folderBusy = false; }
  saveLocalSongs(); renderAll(); if (curId != null) renderPlayer();
  if (msg) toast(msg);
  if (folderAgain) { folderAgain = false; buildAllFolderSongs(); }
}
// 歌单里没写时长的歌：对上本地文件后，从文件里读
async function fillDurations(){
  if (!PL) return;
  const todo = PL.songs.filter(s => !s.dt && LOCAL.has(s.id) && LOCAL.get(s.id).playable);
  if (!todo.length) return;
  await pool(todo, 8, async s => { const c = LOCAL.get(s.id); if (!c) return; await fileInfo(c); if (c.dur) s.dt = Math.round(c.dur * 1000); });
  saveDur(); savePlaylist(); renderAll();
}
function toggleFolderArtist(a){
  if (S.folderArtists.includes(a)) {
    S.folderArtists = S.folderArtists.filter(x => x !== a);
    if (!S.folderOff.includes(a)) S.folderOff.push(a);
    toast(`${a} 只显示歌单里的歌（文件夹里的歌已隐藏，装盘的不受影响）`);
    save(); renderAll(); return;
  }
  S.folderArtists.push(a); S.folderOff = S.folderOff.filter(x => x !== a); save();
  if (!ALL_FILES.length) {
    const n = Object.values(S.localSongs).filter(m => m.ar.includes(a)).length;
    toast(n ? `${a}：显示上次从文件夹读到的 ${n} 首；连接本地音乐后才能播放` : '先点「📁 连接本地音乐」选音乐文件夹，就会把这位歌手的歌都加进来');
    renderAll(); return;
  }
  buildAllFolderSongs();
}

// ---------- 连接文件夹 ----------
// 能用 showDirectoryPicker 的浏览器（电脑上的 Chrome、Edge）会记住文件夹，下次打开不用重选；
// 别的浏览器每次用 <input webkitdirectory> 选；选不了文件夹的手机浏览器，可以直接选几个音乐文件。
// 开发版加 ?fsa 可以在没有文件夹选择器的环境里测试“记住文件夹”这条路（配合 window.__vb 里的入口）
let legacyPicker = !canPickDirectory() && !(__DEV__ && /[?&]fsa\b/.test(location.search));
const PICKED = '已选文件';
const wanted = name => { if (isJunkFile(name)) return false; const e = extOf(name); return e === 'lrc' || isAudioExt(e) || IMG_EXT.includes(e); };
function localLabel(short){
  const playable = () => [...LOCAL.values()].filter(v => v.playable).length;
  if (PENDING.length) return short ? '📁 重新连接' : `📁 重新连接 ${PENDING.map(p => p.name).join(' + ')}`;
  if (CONNECTED.length) return short ? `📁 ${playable()} 首可播` : `📁 ${CONNECTED.join(' + ')}：${playable()} 首可播`;
  if (S.localFolders.length) return short ? '📁 重新连接' : `📁 重新连接 ${S.localFolders.join(' + ')}`;
  return short ? '📁 连接音乐' : '📁 连接本地音乐';
}
// later：先别整理（后面还有文件夹要读，等都读完一起整理）
async function ingest(entries, name, later){
  if (PL && PL.demo) clearDemo(true);
  const fresh = entries.filter(f => !SEEN.has(f.path));
  fresh.forEach(f => SEEN.add(f.path));
  ALL_FILES = ALL_FILES.concat(fresh);
  const { audioCount, lrcCount } = matchEntries(fresh);
  addFolderEntries(fresh);
  if (!CONNECTED.includes(name)) CONNECTED.push(name);
  S.localFolders = CONNECTED.slice();
  save(); renderAll();
  if (curId != null) lyricsFor(curId);
  const matched = PL ? PL.songs.filter(s => LOCAL.has(s.id)).length : 0;
  toast(!audioCount && !fresh.length && entries.length ? `「${name}」已经连接过了`
    : !audioCount ? `「${name}」里没有找到音频文件（认 mp3、flac、m4a、wav、ogg 等）`
    : `「${name}」里有 ${audioCount} 个音频${lrcCount ? '、' + lrcCount + ' 个 .lrc 歌词' : ''}` + (PL ? `；对上歌单 ${matched} 首` : '') + '，正在整理…');
  if (later) return;
  await fillDurations();
  await buildAllFolderSongs();
}
async function settle(){ await fillDurations(); await buildAllFolderSongs(); }
async function ingestHandle(handle, remember, later){
  toast(`正在读取「${handle.name}」…`);
  const entries = await walkDirectory(handle, wanted, (d, t) => toast(`正在读取「${handle.name}」 ${d} / ${t}…`));
  if (remember) await saveHandle(handle.name, handle);
  await ingest(entries, handle.name, later);
}
function openSrc(){ if (canModal($('srcDlg'))) $('srcDlg').showModal(); else $('filesInput').click(); }
async function connectFolder(){
  if (PENDING.length) { await resumePending(); return; }
  // 手机上不一定选得了文件夹：让用户挑是选文件夹还是选几个文件
  if (legacyPicker) { if (TAP) openSrc(); else $('folderInput').click(); return; }
  let h;
  try { h = await window.showDirectoryPicker({ id: 'vinyl-builder-music', mode: 'read' }); }
  catch(e) {
    if (e && e.name === 'AbortError') return;
    legacyPicker = true; toast('这个环境记不住文件夹：请再点一次「连接本地音乐」来选'); return;
  }
  try { await ingestHandle(h, true); } catch(e) { toast('读取文件夹失败：' + (e && e.message || e)); }
}
// 上次连过的文件夹：浏览器要用户点一下才肯再给读取权限。一次点击只能问一个
async function resumePending(){
  const p = PENDING.shift();
  let got = false;
  const perm = await permissionOf(p.handle, true);
  if (perm === 'granted') { try { await ingestHandle(p.handle, false, true); got = true; } catch(e) { toast(`「${p.name}」读不了，可能被移走或改名了：请重新选一次`); } }
  else if (perm === 'prompt') PENDING.unshift(p);
  else toast(`没有拿到「${p.name}」的读取权限：再点一次可以重新选文件夹`);
  for (const q of PENDING.splice(0)) {
    if ((await permissionOf(q.handle)) === 'granted') { try { await ingestHandle(q.handle, false, true); got = true; } catch(e) {} }
    else PENDING.push(q);
  }
  renderHeader();
  if (got) await settle();
}
async function reconnect(){
  if (legacyPicker) return;
  let got = false;
  for (const { name, handle } of await loadHandles()) {
    const perm = await permissionOf(handle);
    if (perm === 'granted') { try { await ingestHandle(handle, false, true); got = true; } catch(e) { PENDING.push({ name, handle }); } }
    else if (perm === 'prompt') PENDING.push({ name, handle });
  }
  renderHeader();
  if (got) await settle();
}
$('folderBtn').onclick = connectFolder;
$('wFolder').onclick = connectFolder;
$('srcCancel').onclick = () => $('srcDlg').close();
$('srcFolder').onclick = () => { $('srcDlg').close(); $('folderInput').click(); };
$('srcFiles').onclick = () => { $('srcDlg').close(); $('filesInput').click(); };
function ingestPicked(files){
  if (!files.length) return;
  const nested = files.some(f => f.webkitRelativePath && f.webkitRelativePath.includes('/'));
  // 有的手机浏览器选不了文件夹，给回来的是一个个文件：当成散放的文件，靠文件名认歌手
  const entries = files.map(f => ({ name: f.name, path: nested ? f.webkitRelativePath || f.name : PICKED + '/' + f.name, file: f }));
  const run = ingest(entries.filter(f => wanted(f.name)), nested ? entries[0].path.split('/')[0] || '本地' : PICKED);
  run.catch(e => toast('读取文件失败：' + (e && e.message || e)));
}
$('folderInput').onchange = e => { const files = [...e.target.files]; e.target.value = ''; ingestPicked(files); };
$('filesInput').onchange = e => { const files = [...e.target.files]; e.target.value = ''; ingestPicked(files); };

// ---------- 导入歌单 ----------
let impOrder = 'title-artist', impParsed = null, impT;
function parseImport(){
  const t = $('impText').value.trim(), stat = $('impStat'), ok = $('impOk');
  impParsed = null; ok.disabled = true; stat.className = 'imp-stat';
  const replacing = PL && !PL.demo;
  ok.textContent = replacing ? '替换现有歌单' : '导入';
  if (!t) { stat.textContent = ''; return; }
  try {
    let r, skipped = [];
    const fromText = () => {
      const p = parseSongText(t, impOrder); skipped = p.skipped;
      if (!p.songs.length) throw new Error('没有认出歌来：每行写成「歌名 - 歌手」，或者贴一张带表头的表格');
      return normalizePlaylist(p.songs, '');
    };
    if (/^(\{|\[|window\.PLAYLIST_DATA)/.test(t)) {
      try { r = normalizePlaylist(t, ''); }
      catch(e) {
        if (!(e instanceof SyntaxError)) throw e;
        // 「[Live] 晴天 - 周杰伦」这样以方括号开头的清单不是 JSON，按文字清单认
        if (!/^\[[^\]\n"{]{1,30}\][^\n,]/.test(t)) throw new Error('这段 JSON 的格式不对，可能没有贴完整');
        r = fromText();
      }
    } else r = fromText();
    impParsed = r;
    const n = r.playlist.songs.length, artists = new Set(r.playlist.songs.flatMap(s => s.ar)).size;
    if (r.playlist.name && !$('impName').value.trim()) $('impName').value = r.playlist.name;
    const notes = [`认出 ${n} 首、${artists} 位歌手`];
    if (skipped.length) notes.push(`${skipped.length} 行没认出（如「${skipped[0].slice(0, 24)}」）`);
    if (r.dropped) notes.push(`${r.dropped} 条缺歌名或歌手，没有收`);
    if (r.noDuration) notes.push(`${r.noDuration} 首没写时长，对上本地文件后会自动补上`);
    stat.textContent = '✓ ' + notes.join('；');
    ok.textContent = (replacing ? '替换现有歌单，导入 ' : '导入 ') + n + ' 首'; ok.disabled = false;
  } catch(e) { stat.textContent = '✕ ' + (e && e.message || '认不出这段内容'); stat.className = 'imp-stat err'; }
}
function openImport(){
  $('impText').value = ''; $('impName').value = ''; parseImport();
  const rm = $('impRemove');
  rm.hidden = !(PL && !PL.demo);
  if (PL) rm.textContent = `移除现有歌单「${PL.name}」`;
  if (canModal($('impDlg'))) $('impDlg').showModal();
}
// 原来在歌单里、换了歌单以后只剩文件夹里有的歌：歌单那首的 id → 文件夹那首可能的 id。整理文件夹时把记录搬过去
const CARRY = new Map();
function setPlaylist(pl){
  if (PL && PL.demo) clearDemo(true);
  if (PL && ALL_FILES.length) {
    const stay = new Set(pl ? pl.songs.map(s => s.id) : []), used = recordIds();
    PL.songs.forEach(s => {
      if (!stay.has(s.id) && LOCAL.has(s.id) && hasRecords(s.id, used)) CARRY.set(s.id, s.ar.map(a => hashId(nz(a) + ':' + nz(folderTitle(s.n, a)))));
    });
  }
  PL = pl; savePlaylist(); rebuildData(); rematch(); dropMissing();
  if (TOP.length) S.current = TOP[0];
  moreOpen = null; selTrk = null;
  save(); renderAll();
  fillDurations().then(buildAllFolderSongs);
}
$('importBtn').onclick = openImport;
$('wImport').onclick = openImport;
$('impCancel').onclick = () => $('impDlg').close();
$('impText').addEventListener('input', () => { clearTimeout(impT); impT = setTimeout(parseImport, 250); });
$('impDlg').querySelectorAll('[data-order]').forEach(b => b.onclick = () => {
  impOrder = b.dataset.order;
  $('impDlg').querySelectorAll('[data-order]').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
  parseImport();
});
$('impFile').onclick = () => $('impFileInput').click();
$('impFileInput').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  if (f.size > 8 << 20) { toast('这个文件超过 8 MB，不像是歌单'); return; }
  $('impText').value = decodeText(new Uint8Array(await f.arrayBuffer()));
  if (!$('impName').value.trim()) $('impName').value = f.name.replace(/\.[^.]+$/, '').slice(0, 40);
  parseImport();
};
$('impOk').onclick = () => {
  clearTimeout(impT); parseImport();
  if (!impParsed) return;
  const pl = impParsed.playlist;
  pl.name = $('impName').value.trim() || pl.name || '我的歌单';
  $('impDlg').close();
  setPlaylist(pl);
  toast(`已导入「${pl.name}」${pl.songs.length} 首`);
};
$('impRemove').onclick = async () => {
  const name = PL.name;
  $('impDlg').close();
  if (!(await ask({ title: `移除歌单「${name}」？`, text: '只移除歌单本身。听歌记录、评分和排好的唱片都留着，以后导入同一份歌单还能对上。', yes: '移除歌单', no: '留着', danger: true }))) return;
  setPlaylist(null);
  toast(`已移除歌单「${name}」`);
};

// ---------- 示例数据 ----------
function loadDemo(){
  PL = demoPlaylist(); savePlaylist(); rebuildData();
  const st = demoState(PL);
  Object.assign(S.listened, st.listened); Object.assign(S.rating, st.rating);
  S.current = st.current; S.filter = 'all'; S.sort = 'liked';
  save(); renderAll();
  toast('示例已载入：有几首已经“听完”并打了分，试试「唱片」里的「按评分自动装盘」');
}
function clearDemo(quiet){
  if (!(PL && PL.demo)) return;
  const ids = PL.songs.map(s => s.id);
  if (curId != null && ids.includes(curId)) stopPlayback();
  ids.forEach(id => { delete S.listened[id]; delete S.rating[id]; delete S.lyricOffset[id]; });
  new Set(PL.songs.flatMap(s => s.ar)).forEach(a => { delete S.records[a]; });
  PL = null; savePlaylist(); rebuildData(); save();
  if (!quiet) { renderAll(); toast('示例数据已清除'); }
}
$('wDemo').onclick = loadDemo;
$('demoClear').onclick = () => clearDemo(false);

// ---------- player ----------
function applyVolume(){
  const v = Math.max(0, Math.min(100, S.settings.volume)), m = S.settings.muted || v === 0;
  audio.volume = v / 100;
  audio.muted = m;
  $('volRange').value = v;
  $('volRange').style.opacity = m ? .5 : 1;
  $('volNum').textContent = v + '%';
  $('muteBtn').textContent = m ? '🔇' : v < 35 ? '🔈' : v < 70 ? '🔉' : '🔊';
  $('muteBtn').setAttribute('aria-label', m ? '取消静音' : '静音');
  $('vol').classList.toggle('muted', m);
}
function setVolume(v, quiet){
  S.settings.volume = Math.round(Math.max(0, Math.min(100, v)));
  if (S.settings.volume > 0) S.settings.muted = false;
  applyVolume(); persist();
  if (!quiet) toast('音量 ' + S.settings.volume + '%');
}
$('volRange').addEventListener('input', e => setVolume(+e.target.value, true));
$('muteBtn').onclick = () => {
  if (S.settings.volume === 0) { S.settings.volume = 50; S.settings.muted = false; }
  else S.settings.muted = !S.settings.muted;
  applyVolume(); persist();
};
$('vol').addEventListener('wheel', e => { e.preventDefault(); setVolume(S.settings.volume + (e.deltaY < 0 ? 5 : -5)); }, { passive: false });
// 一首歌从哪儿放：本地文件 / 示例提示音 / 这里放不了（去别处听）
function sourceOf(s){
  const loc = LOCAL.get(s.id);
  if (loc && loc.playable) return 'local';
  if (isDemo(s) && s.dt > 0) return 'demo';
  return 'ext';
}
function extReason(s){
  const loc = LOCAL.get(s.id);
  return loc ? `本地只有 .${loc.ext} 文件${loc.ext === 'ncm' ? '（网易云加密格式）' : ''}，浏览器放不了：用别的播放器听，听完点「我听完了」`
    : s.local ? '这首来自本地文件夹：点「📁 连接本地音乐」重新连上文件夹就能播放'
    : CONNECTED.length ? '连接的文件夹里没有这首歌：在别处听完，回来点「我听完了」'
    : '这首没有本地文件：点「📁 连接本地音乐」，或者在别处听完，回来点「我听完了」';
}
const durNow = () => isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (curId != null && SONGS.has(curId) ? SONGS.get(curId).dt / 1000 : 0);
const togglePlay = () => { if (audio.paused) audio.play().catch(() => {}); else audio.pause(); };
function play(id){
  const s = SONGS.get(id); if (!s) return;
  if (curId === id && curMode !== 'ext' && audio.getAttribute('src') && !audio.error) { togglePlay(); return; }
  curId = id; lastT = 0;
  lyricsFor(id);
  audio.pause(); audio.removeAttribute('src'); audio.load();
  if (objUrl) { URL.revokeObjectURL(objUrl); objUrl = null; }
  const src = sourceOf(s);
  if (src === 'ext') {
    curMode = 'ext'; renderPlayer(); markPlaying();
    if (PHONE) setPlayerOpen(true);     // 小播放条放不下这段说明，展开给用户看
    return;
  }
  curMode = src;
  objUrl = URL.createObjectURL(src === 'local' ? LOCAL.get(id).file : demoTone(s.dt / 1000, id));
  audio.src = objUrl;
  const st = L(id);
  audio.addEventListener('loadedmetadata', function once(){
    audio.removeEventListener('loadedmetadata', once);
    if (curId !== id) return;
    // 歌单里没写时长的歌，放的时候顺手记下来
    if (!s.dt && isFinite(audio.duration) && audio.duration > 0) { s.dt = Math.round(audio.duration * 1000); if (!s.local) savePlaylist(); renderAll(); }
    if (!st.done && st.sec > 5 && st.sec < audio.duration - 5) { audio.currentTime = st.sec; lastT = st.sec; }
  });
  audio.play().catch(() => {});
  renderPlayer(); markPlaying();
}
function stopPlayback(){
  audio.pause(); audio.removeAttribute('src'); audio.load();
  if (objUrl) { URL.revokeObjectURL(objUrl); objUrl = null; }
  curId = null; curMode = null; LY = null;
  $('pImg').src = NOPIC; $('pTitle').textContent = '还没开始听'; $('pMeta').textContent = '在歌曲列表里点 ▶ 开始';
  $('pProg').style.width = '0';
  $('lyrTitle').textContent = '歌词';
  renderPlayer(); updateSeek(); renderLyrics(); markPlaying();
}
function markDone(id, on){
  const st = L(id), dur = SONGS.get(id).dt / 1000;
  if (on) { st.done = true; st.sec = Math.max(st.sec, dur); toast('已标记听完，可以打星、装盘了'); }
  else { st.done = false; st.sec = 0; toast('已取消“听完”'); }
  save(); renderAll(); renderPlayer();
}
// 播放栏的按钮是固定的几个，这里只改它们的字和显隐（不重建，正在点的按钮不会被换掉）
function renderPlayer(){
  const has = curId != null && SONGS.has(curId), ext = curMode === 'ext';
  $('pPlay').hidden = $('pBack').hidden = !has || ext;
  $('pWeb').hidden = !has || !ext;
  $('pDone').hidden = !has;
  if (!has) return;
  const s = SONGS.get(curId), st = L(curId), u = pic(s);
  if ($('pImg').getAttribute('src') !== u) $('pImg').src = u;
  $('pTitle').textContent = s.n;
  $('pDone').className = 'btn' + (st.done ? '' : ' em');
  $('player').classList.toggle('is-done', st.done);   // 小播放条上，听完的歌不再占一个按钮（要取消就展开）
  $('pDoneIc').textContent = st.done ? '↺' : '✓';
  $('pDoneLb').textContent = st.done ? ' 取消听完' : ' 我听完了';
  $('pDoneSb').textContent = ' 听完';
  if (ext) {
    // 只是一个跳转链接，点了才会打开；页面自己不联网
    $('pWeb').href = s.nid ? 'https://music.163.com/#/song?id=' + Number(s.nid) : 'https://music.163.com/#/search/m/?type=1&s=' + encodeURIComponent(s.n + ' ' + s.ar[0]);
    $('pWebLb').textContent = s.nid ? '去网易云听' : '去网易云搜';
  }
  tickPlayer();
}
// 放歌的时候每秒要跑好几次，只改文字和进度
function tickPlayer(){
  if (curId == null || !SONGS.has(curId)) return;
  const s = SONGS.get(curId), st = S.listened[curId] || { sec: 0, done: false }, dur = s.dt / 1000;
  $('pProg').style.width = (dur ? Math.min(100, st.sec / dur * 100) : 0) + '%';
  const who = s.ar.join('/');
  let meta;
  if (curMode === 'ext') meta = `${who} · ` + (st.done ? '✓ 已听完' : extReason(s));
  else {
    const heard = st.done ? '✓ 已听完' : '已听 ' + fmt(st.sec) + ' / ' + fmt(dur || durNow());
    meta = PHONE ? `${heard} · ${who}` : `${who} · ${curMode === 'local' ? '本地文件' : '示例提示音'} · ${heard}${st.done ? '' : '，满 95% 自动算听完'}`;
    $('pPlayIc').textContent = audio.paused ? '▶' : '❚❚';
    $('pPlayLb').textContent = audio.paused ? ' 播放' : ' 暂停';
    $('pPlay').setAttribute('aria-label', audio.paused ? '播放' : '暂停');
  }
  if ($('pMeta').textContent !== meta) { $('pMeta').textContent = meta; $('pMeta').title = curMode === 'ext' ? meta : ''; }
  updateSeek();
}
$('pPlay').onclick = togglePlay;
$('pBack').onclick = () => { audio.currentTime = Math.max(0, audio.currentTime - 10); lastT = audio.currentTime; };
$('pDone').onclick = () => { if (curId != null && SONGS.has(curId)) markDone(curId, !L(curId).done); };
// 手机上的小播放条：点一下展开，出现进度条、退 10 秒、歌词和音量
function setPlayerOpen(open){
  $('player').classList.toggle('open', open);
  $('pExp').setAttribute('aria-expanded', String(open));
  $('pExp').setAttribute('aria-label', open ? '收起播放器' : '展开播放器');
  $('pExpIc').textContent = open ? '⌄' : '⌃';
}
$('pExp').onclick = () => setPlayerOpen(!$('player').classList.contains('open'));
$('pTx').addEventListener('click', () => { if (PHONE) setPlayerOpen(!$('player').classList.contains('open')); });

// ---------- seek bar ----------
const seek = $('seek');
let dragging = false;
function seekReady(){ return curId != null && curMode !== 'ext' && audio.getAttribute('src') && isFinite(audio.duration) && audio.duration > 0; }
function updateSeek(){
  const ok = seekReady(), d = ok ? audio.duration : durS(curId);
  seek.disabled = !ok;
  if (!dragging) seek.value = ok ? Math.round(audio.currentTime / d * 1000) : 0;
  $('tCur').textContent = fmt(ok ? (dragging ? seek.value / 1000 * d : audio.currentTime) : 0);
  $('tDur').textContent = fmt(d);
}
function commitSeek(){
  if (!dragging) return;
  dragging = false;
  if (seekReady()) { audio.currentTime = seek.value / 1000 * audio.duration; lastT = audio.currentTime; }
  updateSeek();
}
seek.addEventListener('input', () => { dragging = true; updateSeek(); });
seek.addEventListener('change', commitSeek);
seek.addEventListener('pointerup', () => setTimeout(commitSeek, 0));
seek.addEventListener('keyup', commitSeek);
seek.addEventListener('blur', commitSeek);
seek.addEventListener('pointercancel', () => { dragging = false; updateSeek(); });   // 拖到一半被系统打断：不算数
['loadedmetadata','durationchange','seeked','emptied'].forEach(ev => audio.addEventListener(ev, updateSeek));
// 只有真的放过去的时间才算“听了”：拖动进度条跳过的部分不算
let progSaved = 0;
audio.addEventListener('timeupdate', () => {
  if (curId == null || curMode === 'ext') return;
  const st = L(curId), t = audio.currentTime, d = t - lastT;
  if (d > 0 && d < 1.5) st.sec += d;
  lastT = t;
  const dur = durNow();
  if (!st.done && dur > 0 && st.sec >= dur * 0.95) { st.done = true; save(); toast('✓ 听完了，可以打星、装盘'); renderAll(); renderPlayer(); return; }
  if (Date.now() - progSaved > 5000) { progSaved = Date.now(); persist(); }   // 进度每 5 秒存一次
  tickPlayer();
});
audio.addEventListener('seeked', () => { lastT = audio.currentTime; });
audio.addEventListener('ended', () => {
  if (curId == null) return; const st = L(curId), dur = durNow();
  if (!st.done && dur > 0 && st.sec >= dur * 0.9) { st.done = true; toast('✓ 听完了'); }
  save(); renderAll(); renderPlayer();
});
audio.addEventListener('play', () => { tickPlayer(); markPlaying(); });
audio.addEventListener('pause', () => { persist(); if (curId != null && curMode !== 'ext') { tickPlayer(); markPlaying(); } });
audio.addEventListener('error', () => {
  if (curId == null || !audio.getAttribute('src')) return;
  const s = SONGS.get(curId);
  if (s && curMode === 'local') {
    const loc = LOCAL.get(s.id);
    if (loc) {
      loc.playable = false;
      const next = loc.alts.find(a => a.playable);
      if (next) {
        // 这份放不了，换同一首歌的另一份文件
        next.alts = loc.alts.filter(a => a !== next).concat([Object.assign(loc, { alts: [] })]);
        LOCAL.set(s.id, next);
        audio.removeAttribute('src'); toast('这份文件放不了，换成 ' + next.path.split('/').pop());
        play(s.id); return;
      }
    }
    toast('这份本地文件浏览器放不了');
  }
  audio.removeAttribute('src');
  curMode = 'ext';
  renderPlayer(); renderSongs();
});

// ---------- lyrics ----------
const lyrBox = $('lyr'), lyrBody = $('lyrBody');
async function lyricsFor(id){
  const token = ++lyToken; lyIdx = -1;
  const song = SONGS.get(id);
  $('lyrTitle').textContent = song.n;
  const loc = LOCAL.get(id);
  if (!loc) {
    LY = { id, none: isDemo(song) ? '示例歌曲没有歌词。连接本地音乐后，这里会显示同名的 .lrc 文件或歌曲文件里内嵌的歌词，带时间轴的会跟着滚动。'
      : LOCAL.size ? '连接的文件夹里没有这首歌的文件，所以没有歌词。'
      : '点「📁 连接本地音乐」选有歌的文件夹，这里就会显示歌词：认同名的 .lrc 文件，也认 FLAC、MP3、M4A 里内嵌的歌词。' };
    renderLyrics(); return;
  }
  LY = { id, loading: true }; renderLyrics();
  let text = null, source = '';
  // 主文件是原版时，不拿 Live/其他版本的歌词（时间轴对不上）
  for (const c of [loc].concat(loc.alts || []).filter(c => loc.ver || !c.ver)) {
    const lf = LRC.get(c.path.replace(/\.[^./]+$/, '').toLowerCase());
    try {
      if (lf) { text = lf.size > 2 << 20 ? null : decodeText(new Uint8Array(await lf.arrayBuffer())); source = '.lrc 文件'; }
      else if (c.ext === 'flac') { text = await flacLyrics(c.file); source = '内嵌歌词（FLAC）'; }
      else if (c.ext === 'mp3') { text = await id3Lyrics(c.file); source = '内嵌歌词（MP3）'; }
      else if (c.ext === 'm4a') { text = await mp4Lyrics(c.file); source = '内嵌歌词（M4A）'; }
    } catch(e) { text = null; }
    if (token !== lyToken) return;
    if (text && text.trim()) { if (c !== loc) source += ' · 来自另一份文件：' + c.path.split('/').slice(-2).join('/'); break; }
    text = null;
  }
  if (!text) { LY = { id, none: loc.playable ? '这首的本地文件里没有歌词，旁边也没有同名的 .lrc 文件。' : `本地只有 .${loc.ext} 文件，读不到歌词。` }; renderLyrics(); return; }
  const p = parseLrc(text);
  // 有的歌词末尾带一行时间戳离谱的内容（如 [89:29]），比歌长出 30 秒以上的行丢掉
  if (p.synced && song.dt) { const lim = song.dt / 1000 + 30; p.lines = p.lines.filter(l => l.t == null || l.t <= lim); }
  if (!p.lines.some(l => l.text)) { LY = { id, none: '歌词是空的。' }; renderLyrics(); return; }
  LY = Object.assign({ id, source }, p);
  renderLyrics();
}
function renderLyrics(){
  if (!LY) { lyrBody.innerHTML = '<div class="lyr-empty">播放一首歌，这里就会显示歌词。</div>'; $('lyrSrc').textContent = ''; updateOffset(); return; }
  if (LY.loading) { lyrBody.innerHTML = '<div class="lyr-empty">正在读取歌词…</div>'; $('lyrSrc').textContent = ''; return; }
  if (LY.none) { lyrBody.innerHTML = `<div class="lyr-empty">${esc(LY.none)}</div>`; $('lyrSrc').textContent = ''; updateOffset(); return; }
  $('lyrSrc').textContent = LY.source + (LY.synced ? ' · 同步' : ' · 纯文本（不同步）');
  lyrBody.innerHTML = '<div class="lyr-pad"></div>' + LY.lines.map((l, i) =>
    `<div class="lyr-line ${LY.synced ? 'can' : ''}" data-i="${i}">${l.text ? esc(l.text) : '<span class="lyr-gap">♪</span>'}${l.sub ? `<div class="lyr-sub">${esc(l.sub)}</div>` : ''}</div>`).join('') +
    '<div class="lyr-pad"></div>';
  lyIdx = -1; updateOffset(); syncLyrics(true); kick();
}
function updateOffset(){
  const o = (curId != null && S.lyricOffset[curId]) || 0;
  $('offVal').textContent = (o > 0 ? '+' : '') + o.toFixed(1) + 's';
  const dis = !LY || !LY.synced;
  $('offMinus').disabled = dis; $('offPlus').disabled = dis; $('offReset').disabled = dis || !o;
}
function lyrTime(){ return audio.currentTime + ((curId != null && S.lyricOffset[curId]) || 0); }
function syncLyrics(force){
  if (!LY || !LY.synced || LY.id !== curId || curMode === 'ext' || !audio.getAttribute('src')) return;
  const t = lyrTime(), arr = LY.lines;
  let lo = 0, hi = arr.length - 1, idx = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m].t <= t) { idx = m; lo = m + 1; } else hi = m - 1; }
  if (idx === lyIdx && !force) return;
  lyrBody.querySelectorAll('.lyr-line.on').forEach(el => el.classList.remove('on'));
  lyIdx = idx;
  if (idx < 0) return;
  const el = lyrBody.querySelector(`.lyr-line[data-i="${idx}"]`);
  if (!el) return;
  el.classList.add('on');
  if (!lyrBox.hidden && Date.now() - lyUserScroll > 3000) {
    const top = el.offsetTop - lyrBody.clientHeight / 2 + el.offsetHeight / 2;
    lyrBody.scrollTo({ top, behavior: force ? 'auto' : 'smooth' });
  }
}
function loop(){ if (audio.paused || !LY || !LY.synced) { rafOn = false; return; } syncLyrics(false); requestAnimationFrame(loop); }
function kick(){ if (!rafOn && !audio.paused && LY && LY.synced) { rafOn = true; requestAnimationFrame(loop); } }
audio.addEventListener('play', kick);
audio.addEventListener('seeked', () => syncLyrics(true));
audio.addEventListener('timeupdate', () => syncLyrics(false));   // 页面在后台时 requestAnimationFrame 会暂停，用它兜底
lyrBody.addEventListener('wheel', () => { lyUserScroll = Date.now(); }, { passive: true });
lyrBody.addEventListener('touchmove', () => { lyUserScroll = Date.now(); }, { passive: true });
lyrBody.addEventListener('click', e => {
  const el = e.target.closest('.lyr-line.can'); if (!el || !LY || !LY.synced || !seekReady()) return;
  const line = LY.lines[+el.dataset.i];
  audio.currentTime = Math.max(0, line.t - ((S.lyricOffset[curId]) || 0));
  lastT = audio.currentTime; lyUserScroll = 0;
  if (audio.paused) audio.play().catch(() => {});
  syncLyrics(true);
});
function nudge(delta){
  if (curId == null) return;
  const v = Math.round(((S.lyricOffset[curId] || 0) + delta) * 10) / 10;
  if (v) S.lyricOffset[curId] = v; else delete S.lyricOffset[curId];
  persist(); updateOffset(); syncLyrics(true);
}
$('offMinus').onclick = () => nudge(-0.5);
$('offPlus').onclick = () => nudge(0.5);
$('offReset').onclick = () => nudge(-((S.lyricOffset[curId]) || 0));
function setLyrOpen(open){
  if (S.lyricsOpen !== open) { S.lyricsOpen = open; persist(); }
  lyrBox.hidden = !open;
  $('lyrBtn').setAttribute('aria-pressed', String(open));
  $('lyrBtn').classList.toggle('on', open);
  if (open) { lyUserScroll = 0; syncLyrics(true); }
}
$('lyrBtn').onclick = () => setLyrOpen(lyrBox.hidden);
$('lyrClose').onclick = () => setLyrOpen(false);

// ---------- 键盘 ----------
// ↑ ↓ 音量，M 静音，L 歌词；← → 快退快进 5 秒，空格 播放/暂停。正在输入、或者开着对话框时不管
document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || !e.target.closest || e.target.closest('input,select,textarea,dialog')) return;
  const k = e.key;
  if (k === 'ArrowUp') { e.preventDefault(); setVolume(S.settings.volume + 5); }
  else if (k === 'ArrowDown') { e.preventDefault(); setVolume(S.settings.volume - 5); }
  else if (k === 'm' || k === 'M') $('muteBtn').click();
  else if (k === 'l' || k === 'L') setLyrOpen(lyrBox.hidden);
  else if (!e.target.closest('button,a,summary') && seekReady()) {
    if (k === 'ArrowLeft') { e.preventDefault(); audio.currentTime = Math.max(0, audio.currentTime - 5); lastT = audio.currentTime; }
    else if (k === 'ArrowRight') { e.preventDefault(); audio.currentTime = Math.min(audio.duration - 0.1, audio.currentTime + 5); lastT = audio.currentTime; }
    else if (k === ' ') { e.preventDefault(); togglePlay(); }
  }
});

// ---------- header / settings ----------
PRESETS.forEach(p => $('presetSel').add(new Option(p.label, p.id)));
$('presetSel').onchange = e => { S.settings.preset = e.target.value; S.settings.limit = presetOf(e.target.value).minutes; save(); renderAll(); };
$('limitInp').onchange = e => {
  const v = Math.round(+e.target.value * 2) / 2;     // 以半分钟为单位
  if (v >= 1 && v <= 120) S.settings.limit = v; else toast('每面时长填 1 到 120 分钟之间的数');
  e.target.value = S.settings.limit; save(); renderAll();
};
$('gapInp').onchange = e => {
  const v = Math.round(+e.target.value);
  if (e.target.value !== '' && v >= 0 && v <= 10) S.settings.gap = v; else toast('歌间空隙填 0 到 10 秒之间的整数');
  e.target.value = S.settings.gap; save(); renderAll();
};
// 说明：电脑上第一次打开是展开的；手机屏幕小，默认收着，在菜单里点「说明」再看
const helpShown = () => !!S.current && (typeof S.helpHidden === 'boolean' ? !S.helpHidden : !PHONE);
$('helpX').onclick = () => { S.helpHidden = true; save(); renderHeader(); };
$('helpBtn').onclick = () => {
  S.helpHidden = helpShown(); save(); renderHeader();
  if (!S.helpHidden) $('help').scrollIntoView({ block: 'nearest' });
};
$('forgetBtn').onclick = async () => {
  await clearHandles(); S.localFolders = []; save(); flush();
  location.reload();
};
$('resetBtn').onclick = async () => {
  if (!(await ask({ title: '清空所有数据？', text: '会删掉这个浏览器里的歌单、听歌记录、评分、排好的唱片和记住的文件夹，删了找不回来。你设备上的音乐文件不会动。需要留底的话，先点「备份」。', yes: '全部清空', no: '不清空', danger: true }))) return;
  frozen = true; clearTimeout(saveT);
  [KEY, LOCAL_KEY, PL_KEY, DUR_KEY].forEach(k => { try { localStorage.removeItem(k); } catch(e) {} });
  await clearHandles();
  location.reload();
};
function renderHeader(){
  const fb = $('folderBtn'), full = localLabel(false);
  fb.textContent = localLabel(PHONE); fb.setAttribute('aria-label', full.replace('📁 ', ''));
  fb.title = PENDING.length ? '点一下，允许读取上次连接的文件夹' : CONNECTED.length ? full + '。再点可以多连一个文件夹' : '选你放歌的文件夹';
  const parts = [];
  if (PL) parts.push(PL.demo ? '示例数据' : `歌单「${PL.name}」${PL.songs.length} 首`);
  const ln = Object.keys(S.localSongs).length; if (ln) parts.push(`本地 ${ln} 首`);
  $('subline').textContent = parts.length ? parts.join(' · ') + ' · 记录只存在这个浏览器里' : '把喜欢的歌听一遍、打分，排进一张自己的唱片';
  $('presetSel').value = S.settings.preset;
  if (document.activeElement !== $('limitInp')) $('limitInp').value = S.settings.limit;
  if (document.activeElement !== $('gapInp')) $('gapInp').value = S.settings.gap;
  // 还没有歌的时候，页面中间那张卡片已经讲了怎么开始，不再重复显示说明
  const helpOn = helpShown();
  $('help').hidden = !helpOn; $('helpBtn').hidden = !S.current;
  $('helpBtn').setAttribute('aria-expanded', String(helpOn));
  $('demoBar').hidden = !(PL && PL.demo);
  $('wTouch').hidden = !(TAP && legacyPicker);
}
function renderAll(){
  const m = sideModel(), all = m.R.concat(m.LA, m.UR);
  if (!all.includes(S.current)) S.current = all[0] || null;
  const empty = !S.current;
  $('welcome').hidden = !empty; $('main').hidden = empty; $('tabs').hidden = empty;
  renderHeader();
  if (empty) { closeDlg('sideDlg'); return; }
  renderSide(m); renderSongs(); renderRec();
}

// ---------- 布局：宽屏三栏 / 窄一些两栏（歌手列表收进抽屉）/ 手机单栏 ----------
const mqPhone = window.matchMedia('(max-width:720px)'), mqMenu = window.matchMedia('(max-width:900px)'), mqDrawer = window.matchMedia('(max-width:1100px)'), mqCoarse = window.matchMedia('(pointer:coarse)');
function closeDlg(id){ const d = $(id); if (d.open) d.close(); }
function openSide(){
  const d = $('sideDlg'); if (!DRAWER || d.open || !canModal(d)) return;
  d.showModal();
  const on = $('side').querySelector('.art.on'); if (on) on.scrollIntoView({ block: 'center' });
}
function setView(v){
  $('main').dataset.view = v;
  $('tabSongs').classList.toggle('on', v === 'songs'); $('tabRec').classList.toggle('on', v === 'rec');
  $('tabSongs').setAttribute('aria-current', String(v === 'songs')); $('tabRec').setAttribute('aria-current', String(v === 'rec'));
}
function updateTabs(){
  if (!PHONE || !S.current) return;
  const list = songsOf(S.current);
  $('tabArtSub').textContent = S.current;
  $('tabSongsSub').textContent = `已听完 ${list.filter(s => isDone(s.id)).length}/${list.length}`;
  $('tabRecSub').textContent = !recInfo.n ? '还没装' : recInfo.over ? `⚠ ${recInfo.n} 首 · 超时` : `${recInfo.n} 首 · ${fmt(recInfo.time)}`;
  $('tabArt').setAttribute('aria-label', `歌手：${S.current}，点开换一位`);
  $('tabSongs').setAttribute('aria-label', '歌曲：' + $('tabSongsSub').textContent);
  $('tabRec').setAttribute('aria-label', '唱片：' + $('tabRecSub').textContent);
  $('tabRec').classList.toggle('warn', recInfo.over);
}
function applyLayout(){
  const phone = mqPhone.matches, drawer = mqDrawer.matches, tap = phone || mqCoarse.matches, menu = phone || mqMenu.matches;
  const changed = phone !== PHONE || drawer !== DRAWER || tap !== TAP || menu !== MENU;
  PHONE = phone; DRAWER = drawer; TAP = tap; MENU = menu;
  root.classList.toggle('phone', phone); root.classList.toggle('drawer', drawer); root.classList.toggle('tap', tap); root.classList.toggle('menu', menu);
  // 歌手列表：宽屏是左边一栏，窄了挪进抽屉；顶栏的工具：一行放不下了就挪进「菜单」。挪的是同一批元素，上面绑的事件都还在
  const side = $('side'), tools = $('tools');
  if (drawer && side.parentNode !== $('sideSlot')) $('sideSlot').appendChild(side);
  if (!drawer && side.parentNode !== $('main')) { closeDlg('sideDlg'); $('main').insertBefore(side, $('main').firstChild); }
  if (menu && tools.parentNode !== $('menuSlot')) $('menuSlot').appendChild(tools);
  if (!menu && tools.parentNode !== $('top')) { closeDlg('menuDlg'); $('top').insertBefore(tools, $('folderInput')); }
  if (!phone) setPlayerOpen(false);
  return changed;
}
[mqPhone, mqMenu, mqDrawer, mqCoarse].forEach(m => m.addEventListener('change', () => { if (applyLayout()) { renderAll(); renderPlayer(); } }));
$('tabArt').onclick = openSide;
$('tabSongs').onclick = () => { setView('songs'); window.scrollTo(0, 0); };
$('tabRec').onclick = () => { setView('rec'); window.scrollTo(0, 0); };
$('sideClose').onclick = () => closeDlg('sideDlg');
$('menuBtn').onclick = () => { if (canModal($('menuDlg'))) $('menuDlg').showModal(); };
$('menuClose').onclick = () => closeDlg('menuDlg');
// 菜单里点了按钮就收起菜单（改规格、分钟数这些输入不收）
let fromMenu = false;
$('menuSlot').addEventListener('click', e => {
  if (!e.target.closest('button')) return;
  fromMenu = !!document.querySelector('dialog[open]:not(#menuDlg)');   // 这个按钮又开了一个对话框
  closeDlg('menuDlg');
});
// 从菜单里开的对话框关掉以后，焦点回到「菜单」按钮上（开它的那个按钮已经跟着菜单收起来了）
document.addEventListener('close', e => {
  if (!fromMenu || e.target.id === 'menuDlg') return;
  setTimeout(() => {
    if (document.querySelector('dialog[open]')) return;
    fromMenu = false;
    const a = document.activeElement;
    if (MENU && (!a || a === document.body || a.closest('dialog:not([open])'))) $('menuBtn').focus();
  }, 0);
}, true);
// 抽屉和菜单：点外面的暗处关掉
['sideDlg', 'menuDlg'].forEach(id => $(id).addEventListener('click', e => { if (e.target === $(id)) closeDlg(id); }));
// 底部那一条（播放栏 + 手机上的页签）有多高，页面就在下面留多少空，歌词面板和提示也跟着它的高度走
const setDock = () => root.style.setProperty('--dock-h', $('dock').offsetHeight + 'px');
if (window.ResizeObserver) new ResizeObserver(setDock).observe($('dock'));
window.addEventListener('resize', setDock);

// ---------- start ----------
applyLayout();
setView('songs');
rebuildData();
applyVolume();
$('pImg').src = NOPIC;
renderAll();
renderPlayer();
renderLyrics();
setLyrOpen(!!S.lyricsOpen && !PHONE);
setDock();
reconnect();

// 开发版才有的测试入口；正式版构建时这一段会被去掉
if (__DEV__) window.__vb = { state: () => S, playlist: () => PL, SONGS, LOCAL, DUR: () => DUR, ingest, ingestHandle, reconnect, saveHandle, loadHandles, clearHandles,
  sideModel, recordText, play, loadDemo, flush, mediaDuration, layout: () => ({ PHONE, DRAWER, TAP, MENU }) };

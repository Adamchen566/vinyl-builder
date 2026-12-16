// 黑胶装盘台：界面和状态。比对文件名、装盘、解析歌词这些纯逻辑在 core/ 里，这里只管页面。
import { nz, hashId, fmt, esc } from './core/text.js';
import { parseLrc } from './core/lrc.js';
import { flacInfo, flacLyrics, id3Lyrics, mp4Lyrics, decodeText } from './core/tags.js';
import { createMatcher, mergeLocal, scanFolders, flatArtists, createLooseIndex, folderTitle, folderArtistName,
  groupArtistFiles, buildFolderSongs, extOf, isAudioExt, IMG_EXT } from './core/library.js';
import { sideTime as sideSec, chooseSide, autoPack as packByRating, recordText as recordTextOf } from './core/pack.js';
import { PRESETS, DEFAULT_PRESET, presetOf, formatOf } from './core/presets.js';
import { normalizePlaylist, parseSongText, rankArtists } from './core/importers.js';
import { canPickDirectory, walkDirectory, permissionOf, saveHandle, loadHandles, clearHandles } from './core/fsaccess.js';
import { demoPlaylist, demoState, demoTone } from './core/demo.js';

const KEY = 'vinyl-builder-v1';            // 听歌记录、评分、唱片、设置
const PL_KEY = 'vinyl-builder-playlist';   // 导入的歌单
const DUR_KEY = 'vinyl-builder-dur';       // 读过的文件时长
const $ = id => document.getElementById(id);
const audio = $('audio');

// ---------- state ----------
let S = { listened:{}, rating:{}, records:{}, settings:{}, current:null, filter:'all', sort:'liked', helpHidden:false };
try { const raw = localStorage.getItem(KEY); if (raw) S = Object.assign(S, JSON.parse(raw)); } catch(e) {}
let PL = null;   // { name, songs:[{ id, n, ar, al, dt, at?, year?, nid? }], demo? }
try { const raw = localStorage.getItem(PL_KEY); if (raw) PL = JSON.parse(raw); } catch(e) {}
if (!PL || !Array.isArray(PL.songs)) PL = null;

const D = { songs: [] };            // 歌单里的歌 + 本地文件夹里的歌
const SONGS = new Map();            // id -> 歌
let COUNT = {}, TOP = [], MORE = [];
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
let DUR = {}; try { DUR = JSON.parse(localStorage.getItem(DUR_KEY) || '{}') || {}; } catch(e) { DUR = {}; }

let curId = null, curMode = null, lastT = 0, objUrl = null;
let LY = null;            // { id, synced, lines:[{t,text,sub}], source } 或 { id, none:'原因' }
let lyIdx = -1, lyUserScroll = 0, lyToken = 0, rafOn = false;

function fixState(){
  ['listened', 'rating', 'records', 'settings', 'localSongs', 'lyricOffset'].forEach(k => { if (!S[k] || typeof S[k] !== 'object' || Array.isArray(S[k])) S[k] = {}; });
  ['pinned', 'folderArtists', 'localArtists', 'folderOff', 'localFolders'].forEach(k => { if (!Array.isArray(S[k])) S[k] = k === 'localFolders' && S.localFolder ? [S.localFolder] : []; });
  delete S.localFolder;
  const st = S.settings;
  if (!presetOf(st.preset)) st.preset = DEFAULT_PRESET;
  if (!(st.limit > 0)) st.limit = presetOf(st.preset).minutes;
  if (!(st.gap >= 0)) st.gap = 3;
  if (typeof st.volume !== 'number') st.volume = 80;
  if (typeof st.muted !== 'boolean') st.muted = false;
}
function save(){ IDX = null; try { localStorage.setItem(KEY, JSON.stringify(S)); } catch(e) {} }
function savePlaylist(){
  try { if (PL) localStorage.setItem(PL_KEY, JSON.stringify(PL)); else localStorage.removeItem(PL_KEY); }
  catch(e) { toast('歌单太大，浏览器存不下：刷新后要重新导入'); }
}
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
  Object.values(S.localSongs).forEach(registerLocal);
}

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
function rec(a){ return S.records[a] || (S.records[a] = { A:[], B:[] }); }
const durS = id => { const s = SONGS.get(id); return s ? s.dt / 1000 : 0; };
// 唱片里记着、但现在找不到的歌（比如换过歌单）：不显示也不删，歌回来了还在原位
const known = list => list.filter(id => SONGS.has(id));
function sideTime(list){ return sideSec(known(list).map(durS), S.settings.gap); }
const limitS = () => S.settings.limit * 60;
function inRecord(a, id){ const r = S.records[a]; return r ? (r.A.includes(id) ? 'A' : r.B.includes(id) ? 'B' : null) : null; }
let toastT;
function toast(msg){ const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3200); }
// 要用户拿主意的时候：两个按钮都写明点了会怎样
function ask({ title, text, yes, no, danger }){
  return new Promise(res => {
    const d = $('askDlg');
    if (typeof d.showModal !== 'function') { res(window.confirm(title + '\n' + text)); return; }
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
  const R = ranked(), inR = new Set(R), fa = new Set(S.folderArtists), n = new Map();
  Object.values(S.localSongs).forEach(m => { const a = m.ar[0]; if (fa.has(a)) n.set(a, (n.get(a) || 0) + 1); });
  const big = new Set(S.localArtists); for (const [a, c] of n) if (c >= 3) big.add(a);
  const byCount = (x, y) => y[1] - x[1] || x[0].localeCompare(y[0], 'zh');
  const LA = [...big].filter(a => !inR.has(a)).map(a => [a, songsOf(a).length]).sort(byCount).map(x => x[0]);
  const inLA = new Set(LA), pin = new Set(pinned());
  const more = MORE.filter(a => !pin.has(a) && !inLA.has(a)), inMore = new Set(more);
  const minor = [...n.keys()].filter(a => !inR.has(a) && !inLA.has(a) && !inMore.has(a)).map(a => [a, n.get(a)]).sort(byCount).map(x => x[0]);
  return { R, LA, UR: more.concat(minor) };
}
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
    h += '<select id="moreSel" aria-label="更多歌手"><option value="">更多歌手（' + UR.length + ' 位）…</option>' +
         UR.map(a => `<option value="${esc(a)}" ${a===cur?'selected':''}>${esc(a)}（${songsOf(a).length}）</option>`).join('') + '</select>';
    if (UR.includes(cur)) h += artBtn(cur, '·', '');
  }
  if (pin.includes(cur)) h += `<button class="btn pinBtn" id="pinBtn">移出排行：${esc(cur)}</button>`;
  else if (COUNT[cur] && !TOP.includes(cur)) h += `<button class="btn pinBtn" id="pinBtn">＋ 把 ${esc(cur)} 加入排行</button>`;
  $('side').innerHTML = h;
  $('side').querySelectorAll('.art').forEach(b => b.onclick = () => { S.current = b.dataset.a; save(); renderAll(); });
  if ($('moreSel')) $('moreSel').onchange = e => { if (e.target.value) { S.current = e.target.value; save(); renderAll(); } };
  const pb = $('pinBtn');
  if (pb) pb.onclick = () => {
    if (S.pinned.includes(cur)) { S.pinned = S.pinned.filter(x => x !== cur); toast(`${cur} 移出了排行（还能在「更多歌手」里找到）`); }
    else { S.pinned.push(cur); toast(`${cur} 加进了排行`); }
    save(); renderAll();
  };
}
function artBtn(a, rank, tag){
  const list = songsOf(a), done = list.filter(s => isDone(s.id)).length;
  const r = S.records[a], n = r ? known(r.A).length + known(r.B).length : 0;
  return `<button class="art ${a===S.current?'on':''}" data-a="${esc(a)}">
    <span class="rk">${rank}</span><span class="nm" title="${esc(a)}">${esc(a)}</span>
    <span class="ct">${tag?`<span class="tie">${tag}</span> `:''}${done}/${list.length}${n?` · 装${n}`:''}</span>
    <span class="bar"><i style="width:${list.length?done/list.length*100:0}%"></i></span></button>`;
}

// ---------- song list ----------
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
  const chip = (k, t) => `<button class="chip ${S.filter===k?'on':''}" data-f="${k}">${t}</button>`;
  const folderOn = S.folderArtists.includes(a);
  const folderBtn = PL && PL.demo ? ''
    : folderOn ? (favN ? `<button class="btn sm on" id="folderArt" title="点一下关掉，只看歌单里的歌">📁 文件夹曲目 ✓</button>` : '')
    : `<button class="btn sm" id="folderArt" title="把本地文件夹里这位歌手的所有歌都列出来">📁 按文件夹加曲目</button>`;
  const statTxt = folderN && favN ? `${total} 首（歌单 ${favN} + 文件夹 ${folderN}）` : `${total} 首`;
  let h = `<div class="sh"><h2>${esc(a)}</h2><span class="stat">${statTxt} · ${Math.round(mins)} 分钟 · 已听完 ${done}</span>${folderBtn}
    <div class="spacer" style="flex:1"></div>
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
    const st = S.listened[s.id] || { sec:0, done:false };
    const pct = s.dt ? Math.min(100, Math.round(st.sec / (s.dt/1000) * 100)) : 0;
    const side = inRecord(a, s.id);
    const loc = LOCAL.get(s.id);
    const srcPill = loc ? `<span class="pill" title="${esc(loc.path)}">${loc.playable ? '本地可播' + (loc.ver ? '·其他版本' : '') : '本地 .' + esc(loc.ext) + '（放不了）'}</span>`
      : isDemo(s) ? '<span class="pill">示例音</span>' : `<span class="pill">${s.local ? '文件夹没连上' : '没有本地文件'}</span>`;
    const pillState = st.done ? '<span class="pill done">✓ 已听完</span>' : pct > 0 ? `<span class="pill part">听了 ${pct}%</span>` : srcPill;
    const r = S.rating[s.id] || 0;
    const stars = `<span class="stars ${st.done?'':'locked'}" title="${st.done?'给这首打分':'听完才能打分'}">` +
      [1,2,3,4,5].map(n => `<button data-star="${n}" data-id="${s.id}" ${st.done?'':'disabled'} class="${n<=r?'on':''}" aria-label="${n} 星">★</button>`).join('') + '</span>';
    const canAdd = st.done && s.dt > 0;
    const addBtn = side ? `<span class="pill inrec">${F.sides === 1 && side === 'A' ? '已装盘' : '在 ' + side + ' 面'}</span><button class="btn sm" data-del="${s.id}">移出</button>`
      : `<button class="btn sm ${canAdd?'em':''}" data-add="${s.id}" ${canAdd?'':'disabled'} title="${!st.done ? '听完才能装盘' : !s.dt ? '还不知道这首歌多长：连接本地文件，或者在歌单里写上时长' : W.put}">${W.put}</button>`;
    const others = s.ar.filter(x => x !== a);
    const sub = [s.al, others.length ? '合作：' + others.join('/') : ''].filter(Boolean).join(' · ');
    h += `<div class="row ${curId===s.id?'playing':''}" data-id="${s.id}" title="点击播放">
      <span class="no" style="min-width:${noW}ch">${i+1}</span>
      <button class="pbtn" data-play="${s.id}" aria-label="播放 ${esc(s.n)}">${curId===s.id && curMode!=='ext' && !audio.paused ? '❚❚' : '▶'}</button>
      <img loading="lazy" src="${pic(s)}" alt="">
      <div style="min-width:0"><div class="t">${esc(s.n)}</div><div class="m">${esc(sub)}</div></div>
      <div class="r"><span class="dur">${s.dt ? fmt(s.dt/1000) : '--:--'}</span>${pillState}${stars}${addBtn}</div></div>`;
  });
  $('songs').innerHTML = h;
  if ($('folderArt')) $('folderArt').onclick = () => toggleFolderArtist(a);
  $('sortSel').value = S.sort;
  $('sortSel').onchange = e => { S.sort = e.target.value; save(); renderSongs(); };
  $('songs').querySelectorAll('[data-f]').forEach(b => b.onclick = () => { S.filter = b.dataset.f; save(); renderSongs(); });
  $('songs').querySelectorAll('[data-play]').forEach(b => b.onclick = () => play(+b.dataset.play));
  $('songs').querySelectorAll('.row').forEach(r => r.onclick = e => {
    // 点到星星、按钮、链接时不触发播放；选中文字时也不触发
    if (e.target.closest('button,a,input,select,.stars')) return;
    const sel = window.getSelection && String(window.getSelection());
    if (sel) return;
    play(+r.dataset.id);
  });
  $('songs').querySelectorAll('[data-star]').forEach(b => b.onclick = () => { const id = +b.dataset.id, n = +b.dataset.star; S.rating[id] = S.rating[id] === n ? 0 : n; save(); renderSongs(); renderRec(); });
  $('songs').querySelectorAll('[data-add]').forEach(b => b.onclick = () => addToRecord(+b.dataset.add));
  $('songs').querySelectorAll('[data-del]').forEach(b => b.onclick = () => removeFromRecord(+b.dataset.del));
}

// ---------- record ----------
const packOpts = () => ({ limit: limitS(), gap: S.settings.gap, sides: formatOf(S.settings).sides });
function addToRecord(id){
  const a = S.current, r = rec(a), s = SONGS.get(id);
  if (!isDone(id)) { toast('先完整听完这首，才能装盘'); return; }
  if (!s.dt) { toast('还不知道这首歌多长：连接本地文件，或者在歌单里写上时长'); return; }
  if (inRecord(a, id)) return;
  const o = packOpts();
  const { side, overflow } = chooseSide({ A: known(r.A).map(durS), B: known(r.B).map(durS) }, durS(id), o);
  if (overflow) toast(o.sides === 1 ? '已经放不下了，先放进去（会超时，请调整）' : `两面都放不下了，先放进 ${side} 面（会超时，请调整）`);
  r[side].push(id); save(); renderAll();
}
function removeFromRecord(id){ const r = rec(S.current); r.A = r.A.filter(x => x !== id); r.B = r.B.filter(x => x !== id); save(); renderAll(); }
function autoPack(){
  const a = S.current;
  const list = songsOf(a).filter(s => isDone(s.id) && s.dt > 0);
  if (!list.length) { toast('还没有听完的歌，先去听几首吧'); return; }
  const r = packByRating(list.map(s => ({ id: s.id, dur: s.dt / 1000, rating: S.rating[s.id] || 0 })), packOpts());
  S.records[a] = { A: r.A, B: r.B }; save(); renderAll();
  const skipped = r.skipped.map(id => SONGS.get(id).n);
  toast(skipped.length ? `已按评分装盘；放不下：${skipped.slice(0,4).join('、')}${skipped.length>4?' 等 '+skipped.length+' 首':''}` : '已按评分装盘');
}
function renderRec(){
  const a = S.current, r = rec(a), lim = limitS(), F = formatOf(S.settings), one = F.sides === 1, W = WORDS[F.kind];
  const shownIds = { A: known(r.A), B: known(r.B) }, lost = r.A.length + r.B.length - shownIds.A.length - shownIds.B.length;
  const tA = sideTime(r.A), tB = sideTime(r.B);
  const ids = shownIds.A.concat(shownIds.B);
  const best = ids.slice().sort((x,y) => (S.rating[y]||0) - (S.rating[x]||0))[0];
  const first = songsOf(a)[0];
  const cover = best ? pic(SONGS.get(best)) : first ? pic(first) : NOPIC;
  const spinning = curId && ids.includes(curId) && !audio.paused;
  let h = `<div class="rec-top"><div class="disc ${spinning?'spin':''}"><div class="lbl" style="background-image:url('${cover}')"></div></div>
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
    const tm = unused ? '请移到上面或移出' : `${fmt(t)} / ${fmt(lim)}${over ? ' 超时 ' + fmt(t - lim) : ' 剩 ' + fmt(lim - t)}`;
    h += `<div class="sideblk ${over?'over':''}"><div class="hd"><span>${title}</span><span class="tm">${tm}</span></div>
      <div class="meter"><i style="width:${unused ? 100 : Math.min(100, t/lim*100)}%"></i></div>
      <div class="drop" data-side="${sd}">` +
      (list.length ? list.map((id, i) => {
        const s = SONGS.get(id), st = S.rating[id] || 0;
        return `<div class="trk" draggable="true" data-id="${id}" data-side="${sd}">
          <span class="no">${i+1}</span>
          <span class="tt">${esc(s.n)}${st?`<small>${'★'.repeat(st)}</small>`:''}</span>
          <span class="ops"><span class="dur">${fmt(s.dt/1000)}</span>
            <button data-mv="up" aria-label="上移">↑</button><button data-mv="down" aria-label="下移">↓</button>
            ${one && sd === 'A' ? '' : '<button data-mv="flip" aria-label="换到另一面">⇄</button>'}<button data-mv="del" aria-label="移出">✕</button></span></div>`;
      }).join('') : '<div class="hint">把听完的歌装进来，或者拖到这里</div>') + '</div></div>';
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
  h += `<div class="hint">${left ? `还有 ${left} 首听完但没装盘的歌 · ` : ''}提示：${tip}</div>`;
  $('rec').innerHTML = h;
  $('autoBtn').onclick = async () => {
    if (ids.length && !(await ask({ title: '按评分重新装盘？', text: '会按评分从高到低重新排，覆盖现在的顺序。', yes: '重新装盘', no: '保留现在的顺序' }))) return;
    autoPack();
  };
  $('copyBtn').onclick = () => showText(`${a} · 曲目单`, recordText(a));
  $('clearBtn').onclick = async () => {
    if (await ask({ title: `清空${W.it}？`, text: '只清掉排好的曲目，听歌记录和评分都会保留。', yes: '清空曲目', no: '不清空', danger: true })) { S.records[a] = { A:[], B:[] }; save(); renderAll(); }
  };
  $('rec').querySelectorAll('.trk').forEach(el => {
    const id = +el.dataset.id, sd = el.dataset.side;
    el.querySelectorAll('[data-mv]').forEach(b => b.onclick = () => move(id, sd, b.dataset.mv));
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
      if (!p || !list[p.sd]) return;
      const items = [...z.querySelectorAll('.trk')];
      let idx = items.findIndex(it => { const b = it.getBoundingClientRect(); return e.clientY < b.top + b.height/2; });
      if (idx < 0) idx = items.length;
      const fromIdx = list[p.sd].indexOf(p.id);
      if (fromIdx < 0) return;
      list[p.sd].splice(fromIdx, 1);
      if (p.sd === to && fromIdx < idx) idx--;
      list[to].splice(idx, 0, p.id);
      save(); renderAll();
    });
  });
}
function move(id, sd, mv){
  const r = rec(S.current), list = r[sd], i = list.indexOf(id);
  if (i < 0) return;
  if (mv === 'up' && i > 0) [list[i-1], list[i]] = [list[i], list[i-1]];
  else if (mv === 'down' && i < list.length - 1) [list[i+1], list[i]] = [list[i], list[i+1]];
  else if (mv === 'flip') { list.splice(i, 1); r[sd === 'A' ? 'B' : 'A'].push(id); }
  else if (mv === 'del') list.splice(i, 1);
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
  if (typeof $('dlg').showModal === 'function') $('dlg').showModal(); else alert(text);
}
$('dlgClose').onclick = () => $('dlg').close();
$('dlgCopy').onclick = async () => {
  const t = $('dlgText').value;
  try { await navigator.clipboard.writeText(t); toast('已复制'); }
  catch(e) { $('dlgText').select(); try { document.execCommand('copy'); toast('已复制'); } catch(e2) { toast('复制失败，请手动全选复制'); } }
};
$('dlgDl').onclick = () => download(($('dlgTitle').textContent || '歌单') + '.txt', $('dlgText').value, 'text/plain');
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
  let o;
  try { o = JSON.parse(await f.text()); if (!o || typeof o.listened !== 'object' || typeof o.records !== 'object') throw new Error(); }
  catch(err) { toast('这个文件不是有效的备份'); return; }
  const have = Object.keys(S.listened).length;
  if (have && !(await ask({ title: '用这份备份覆盖现在的记录？', text: `备份里有 ${Object.keys(o.listened).length} 首歌的听歌记录；现在这个浏览器里有 ${have} 首的记录，会被备份里的替换掉。`, yes: '恢复备份', no: '保留现在的' }))) return;
  const pl = o.playlist; delete o.playlist; delete o.app; delete o.version;
  S = Object.assign(S, o); fixState();
  if (pl && Array.isArray(pl.songs)) { PL = pl; savePlaylist(); }
  save(); rebuildData(); rematch(); renderAll(); toast('已恢复备份');
  buildAllFolderSongs();
};

// ---------- local files ----------
function mediaDuration(file){
  return new Promise(res => {
    let u; try { u = URL.createObjectURL(file); } catch(e) { res(0); return; }
    const a = new Audio(); let fin = false;
    const done = v => { if (fin) return; fin = true; URL.revokeObjectURL(u); a.removeAttribute('src'); res(v); };
    a.preload = 'metadata';
    a.onloadedmetadata = () => done(isFinite(a.duration) ? a.duration : 0);
    a.onerror = () => done(0);
    setTimeout(() => done(0), 8000);
    a.src = u;
  });
}
// 时长和年份：FLAC 读文件头，其他格式让浏览器读；读过的记在本机，下次连接不用再读
async function fileInfo(c){
  const k = hashId(c.path + '|' + c.file.size);
  if (DUR[k]) { c.dur = DUR[k][0]; c.fy = DUR[k][1] || null; return; }
  c.dur = 0; c.fy = null;
  try { const fi = c.ext === 'flac' ? await flacInfo(c.file) : null; if (fi) { c.dur = fi.dur; c.fy = fi.year; } } catch(e) {}
  if (!c.dur && c.playable) { try { c.dur = await mediaDuration(c.file); } catch(e) { c.dur = 0; } }
  if (c.dur) DUR[k] = [Math.round(c.dur * 10) / 10, c.fy || 0];
}
async function pool(items, n, fn){
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const j = i++; await fn(items[j], j); } }));
}
const saveDur = () => { try { localStorage.setItem(DUR_KEY, JSON.stringify(DUR)); } catch(e) {} };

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
  const { covers, artistDirs, loose } = scanFolders(entries);
  for (const [dir, f] of covers) if (!COVER.has(dir)) COVER.set(dir, f);
  const on = a => { if (!S.folderArtists.includes(a) && !S.folderOff.includes(a)) S.folderArtists.push(a); };
  const playlistArtists = Object.keys(COUNT);
  for (const { dir, files, minor } of artistDirs) {
    const a = folderArtistName(dir, playlistArtists);
    ART_FILES.set(a, (ART_FILES.get(a) || []).concat(files.map(f => ({ f, art: dir }))));
    if (!minor && !S.localArtists.includes(a)) S.localArtists.push(a);
    on(a);
  }
  const flat = flatArtists(loose, playlistArtists.concat(S.localArtists, S.folderArtists));
  LOOSE.add(entries, flat.byPath);
  for (const a of flat.counts.keys()) on(a);
}
// 一位歌手的文件：自己的文件夹 + 散放在别处、文件名里写着这位歌手的
function candsOf(artist){
  const own = ART_FILES.get(artist) || [], seen = new Set(own.map(c => c.f.path));
  return own.concat(LOOSE.find(artist, !own.length).filter(c => !seen.has(c.f.path)));
}
let folderBusy = false, folderAgain = false;
async function buildAllFolderSongs(){
  if (!ALL_FILES.length) return;
  if (folderBusy) { folderAgain = true; return; }
  folderBusy = true;
  try {
    // 歌单里已经有的歌不重复列
    const favBy = new Map();
    (PL ? PL.songs : []).forEach(s => s.ar.forEach(a => { if (!favBy.has(a)) favBy.set(a, new Set()); favBy.get(a).add(nz(folderTitle(s.n, a))); }));
    const per = [];
    for (const a of S.folderArtists) { const c = candsOf(a); if (c.length) per.push([a, groupArtistFiles(a, c, favBy.get(a))]); }
    const copies = per.flatMap(([, g]) => [...g.values()].flat());
    let done = 0;
    await pool(copies, 8, async c => {
      await fileInfo(c);
      if (++done % 300 === 0) toast(`正在读取本地歌曲信息 ${done} / ${copies.length}…`);
    });
    saveDur();
    // 上次记下、这次在文件夹里已经找不到的歌：没有任何记录的清掉，有记录的留着
    const oldBy = new Map(), used = new Set(Object.values(S.records).flatMap(r => r.A.concat(r.B)));
    Object.values(S.localSongs).forEach(m => { const a = m.ar[0]; if (!oldBy.has(a)) oldBy.set(a, []); oldBy.get(a).push(m.id); });
    const isUsed = id => used.has(id) || id === curId || !!S.rating[id] || !!(S.listened[id] && (S.listened[id].done || S.listened[id].sec > 0));
    const gone = new Set();
    let added = 0, skipped = 0;
    per.forEach(([a, g]) => {
      const r = buildFolderSongs(a, g, S.localSongs), made = new Set();
      for (const { meta, local, coverDirs } of r.songs) {
        S.localSongs[meta.id] = meta; registerLocal(meta); LOCAL.set(meta.id, local); made.add(meta.id);
        if (!LOCAL_PIC.has(meta.id)) { const u = coverFor(coverDirs[0]) || coverFor(coverDirs[1]); if (u) LOCAL_PIC.set(meta.id, u); }
      }
      (oldBy.get(a) || []).forEach(id => { if (!made.has(id) && !isUsed(id)) gone.add(id); });
      added += r.songs.length; skipped += r.skipped;
    });
    if (gone.size) {
      D.songs = D.songs.filter(s => !gone.has(s.id));
      gone.forEach(id => { SONGS.delete(id); delete S.localSongs[id]; LOCAL.delete(id); LOCAL_PIC.delete(id); });
    }
    if (per.length) toast(`本地文件夹：${per.length} 位歌手，列出 ${added} 首` + (skipped ? `（另有 ${skipped} 首只有 NCM、DSD、APE 这类浏览器放不了的格式，没列）` : ''));
  } finally { folderBusy = false; }
  save(); renderAll(); if (curId) renderPlayer();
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
    toast(n ? `${a}：显示上次从文件夹读到的 ${n} 首；连接本地音乐后才能播放` : '先点右上角「📁 连接本地音乐」选音乐文件夹，就会把这位歌手的歌都加进来');
    renderAll(); return;
  }
  buildAllFolderSongs();
}

// ---------- 连接文件夹 ----------
// 能用 showDirectoryPicker 的浏览器（Chrome、Edge）会记住文件夹，下次打开不用重选；别的浏览器每次用 <input webkitdirectory> 选
// 开发版加 ?fsa 可以在没有文件夹选择器的环境里测试“记住文件夹”这条路（配合 window.__vb 里的入口）
let legacyPicker = !canPickDirectory() && !(__DEV__ && /[?&]fsa\b/.test(location.search));
const wanted = name => { const e = extOf(name); return e === 'lrc' || isAudioExt(e) || IMG_EXT.includes(e); };
function localLabel(){
  if (PENDING.length) return `📁 重新连接 ${PENDING.map(p => p.name).join(' + ')}`;
  if (CONNECTED.length) return `📁 ${CONNECTED.join(' + ')}：${[...LOCAL.values()].filter(v => v.playable).length} 首可播`;
  return S.localFolders.length ? `📁 重新连接 ${S.localFolders.join(' + ')}` : '📁 连接本地音乐';
}
async function ingest(entries, name){
  if (PL && PL.demo) clearDemo(true);
  const fresh = entries.filter(f => !SEEN.has(f.path));
  fresh.forEach(f => SEEN.add(f.path));
  ALL_FILES = ALL_FILES.concat(fresh);
  const { audioCount, lrcCount } = matchEntries(fresh);
  addFolderEntries(fresh);
  if (!CONNECTED.includes(name)) CONNECTED.push(name);
  S.localFolders = CONNECTED.slice();
  save(); renderAll();
  if (curId) lyricsFor(curId);
  const matched = PL ? PL.songs.filter(s => LOCAL.has(s.id)).length : 0;
  toast(!audioCount && !fresh.length && entries.length ? `「${name}」已经连接过了`
    : !audioCount ? `「${name}」里没有找到音频文件（认 mp3、flac、m4a、wav、ogg 等）`
    : `「${name}」里有 ${audioCount} 个音频${lrcCount ? '、' + lrcCount + ' 个 .lrc 歌词' : ''}` + (PL ? `；对上歌单 ${matched} 首` : '') + '，正在整理…');
  await fillDurations();
  await buildAllFolderSongs();
}
async function ingestHandle(handle, remember){
  toast(`正在读取「${handle.name}」…`);
  const entries = await walkDirectory(handle, wanted, (d, t) => toast(`正在读取「${handle.name}」 ${d} / ${t}…`));
  if (remember) await saveHandle(handle.name, handle);
  await ingest(entries, handle.name);
}
async function connectFolder(){
  if (PENDING.length) { await resumePending(); return; }
  if (legacyPicker) { $('folderInput').click(); return; }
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
  const perm = await permissionOf(p.handle, true);
  if (perm === 'granted') { try { await ingestHandle(p.handle, false); } catch(e) { toast(`「${p.name}」读不了，可能被移走或改名了：请重新选一次`); } }
  else if (perm === 'prompt') PENDING.unshift(p);
  else toast(`没有拿到「${p.name}」的读取权限：再点一次可以重新选文件夹`);
  for (const q of PENDING.splice(0)) {
    if ((await permissionOf(q.handle)) === 'granted') { try { await ingestHandle(q.handle, false); } catch(e) {} }
    else PENDING.push(q);
  }
  renderHeader();
}
async function reconnect(){
  if (legacyPicker) return;
  for (const { name, handle } of await loadHandles()) {
    const perm = await permissionOf(handle);
    if (perm === 'granted') { try { await ingestHandle(handle, false); } catch(e) { PENDING.push({ name, handle }); } }
    else if (perm === 'prompt') PENDING.push({ name, handle });
  }
  renderHeader();
}
$('folderBtn').onclick = connectFolder;
$('wFolder').onclick = connectFolder;
$('folderInput').onchange = e => {
  const files = [...e.target.files]; e.target.value = '';
  if (!files.length) return;
  const entries = files.map(f => ({ name: f.name, path: f.webkitRelativePath || f.name, file: f }));
  ingest(entries.filter(f => wanted(f.name)), entries[0].path.split('/')[0] || '本地');
};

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
    if (/^(\{|\[|window\.PLAYLIST_DATA)/.test(t)) {
      try { r = normalizePlaylist(t, ''); }
      catch(e) { throw e instanceof SyntaxError ? new Error('这段 JSON 的格式不对，可能没有贴完整') : e; }
    } else {
      const p = parseSongText(t, impOrder); skipped = p.skipped;
      if (!p.songs.length) throw new Error('没有认出歌来：每行写成「歌名 - 歌手」，或者贴一张带表头的表格');
      r = normalizePlaylist(p.songs, '');
    }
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
  $('impDlg').showModal();
}
function setPlaylist(pl){
  if (PL && PL.demo) clearDemo(true);
  PL = pl; savePlaylist(); rebuildData(); rematch();
  if (TOP.length) S.current = TOP[0];
  save(); renderAll();
  fillDurations(); buildAllFolderSongs();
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
  $('impText').value = decodeText(new Uint8Array(await f.arrayBuffer()));
  if (!$('impName').value.trim()) $('impName').value = f.name.replace(/\.[^.]+$/, '');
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
  toast('示例已载入：有几首已经“听完”并打了分，试试右边的「按评分自动装盘」');
}
function clearDemo(quiet){
  if (!(PL && PL.demo)) return;
  const ids = PL.songs.map(s => s.id);
  if (curId && ids.includes(curId)) stopPlayback();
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
  applyVolume(); save();
  if (!quiet) toast('音量 ' + S.settings.volume + '%');
}
$('volRange').addEventListener('input', e => setVolume(+e.target.value, true));
$('muteBtn').onclick = () => {
  if (S.settings.volume === 0) { S.settings.volume = 50; S.settings.muted = false; }
  else S.settings.muted = !S.settings.muted;
  applyVolume(); save();
};
$('vol').addEventListener('wheel', e => { e.preventDefault(); setVolume(S.settings.volume + (e.deltaY < 0 ? 5 : -5)); }, { passive: false });
document.addEventListener('keydown', e => {
  if ((e.target.closest && e.target.closest('input,select,textarea,dialog')) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'ArrowUp') { e.preventDefault(); setVolume(S.settings.volume + 5); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); setVolume(S.settings.volume - 5); }
  else if (e.key === 'm' || e.key === 'M') { $('muteBtn').click(); }
});
// 一首歌从哪儿放：本地文件 / 示例提示音 / 这里放不了（去别处听）
function sourceOf(s){
  const loc = LOCAL.get(s.id);
  if (loc && loc.playable) return 'local';
  if (isDemo(s) && s.dt > 0) return 'demo';
  return 'ext';
}
const durNow = () => isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (curId && SONGS.has(curId) ? SONGS.get(curId).dt / 1000 : 0);
function play(id){
  const s = SONGS.get(id); if (!s) return;
  if (curId === id && curMode !== 'ext' && audio.getAttribute('src') && !audio.error) {
    if (audio.paused) audio.play().catch(() => {}); else audio.pause();
    return;
  }
  curId = id; lastT = 0;
  lyricsFor(id);
  audio.pause(); audio.removeAttribute('src'); audio.load();
  if (objUrl) { URL.revokeObjectURL(objUrl); objUrl = null; }
  const src = sourceOf(s);
  if (src === 'ext') { curMode = 'ext'; renderPlayer(); renderSongs(); renderRec(); return; }
  curMode = src;
  objUrl = URL.createObjectURL(src === 'local' ? LOCAL.get(id).file : demoTone(s.dt / 1000, id));
  audio.src = objUrl;
  const st = L(id);
  audio.addEventListener('loadedmetadata', function once(){
    audio.removeEventListener('loadedmetadata', once);
    if (curId !== id) return;
    // 歌单里没写时长的歌，放的时候顺手记下来
    if (!s.dt && isFinite(audio.duration) && audio.duration > 0) { s.dt = Math.round(audio.duration * 1000); if (!s.local) savePlaylist(); }
    if (!st.done && st.sec > 5 && st.sec < audio.duration - 5) { audio.currentTime = st.sec; lastT = st.sec; }
  });
  audio.play().catch(() => {});
  renderPlayer(); renderSongs(); renderRec();
}
function stopPlayback(){
  audio.pause(); audio.removeAttribute('src'); audio.load();
  if (objUrl) { URL.revokeObjectURL(objUrl); objUrl = null; }
  curId = null; curMode = null; LY = null;
  $('pImg').src = NOPIC; $('pTitle').textContent = '还没开始听'; $('pMeta').textContent = '在中间列表点 ▶ 开始';
  $('pCtl').innerHTML = ''; $('pProg').style.width = '0';
  $('lyrTitle').textContent = '歌词';
  updateSeek(); renderLyrics();
}
function markDone(id, on){
  const st = L(id), dur = SONGS.get(id).dt / 1000;
  if (on) { st.done = true; st.sec = Math.max(st.sec, dur); toast('已标记听完，可以打星、装盘了'); }
  else { st.done = false; st.sec = 0; toast('已取消“听完”'); }
  save(); renderAll(); renderPlayer();
}
function renderPlayer(){
  if (!curId || !SONGS.has(curId)) return;
  const s = SONGS.get(curId), st = L(curId), dur = s.dt / 1000;
  $('pImg').src = pic(s);
  $('pTitle').textContent = s.n;
  $('pProg').style.width = (dur ? Math.min(100, st.sec / dur * 100) : 0) + '%';
  const doneBtn = st.done
    ? '<button class="btn" id="pDone">↺ 取消听完</button>'
    : '<button class="btn em" id="pDone">✓ 我听完了</button>';
  if (curMode !== 'ext') {
    const srcName = curMode === 'local' ? '本地文件' : '示例提示音';
    $('pMeta').textContent = `${s.ar.join('/')} · ${srcName} · ${st.done ? '✓ 已听完' : '已听 ' + fmt(st.sec) + ' / ' + fmt(dur || durNow()) + '，满 95% 自动算听完'}`;
    $('pCtl').innerHTML = `<button class="btn" id="pPlay">${audio.paused ? '▶ 播放' : '❚❚ 暂停'}</button>
      <button class="btn" id="pBack">-10 秒</button>${doneBtn}`;
    $('pPlay').onclick = () => audio.paused ? audio.play().catch(() => {}) : audio.pause();
    $('pBack').onclick = () => { audio.currentTime = Math.max(0, audio.currentTime - 10); lastT = audio.currentTime; };
  } else {
    const loc = LOCAL.get(s.id);
    $('pMeta').textContent = `${s.ar.join('/')} · ` + (st.done ? '✓ 已听完' :
      loc ? `本地只有 .${loc.ext} 文件${loc.ext === 'ncm' ? '（网易云加密格式）' : ''}，浏览器放不了：用别的播放器听，听完点「我听完了」` :
      s.local ? '这首来自本地文件夹：点右上角「📁 连接本地音乐」重新连上文件夹就能播放' :
      CONNECTED.length ? '连接的文件夹里没有这首歌：在别处听完，回来点「我听完了」' :
      '这首没有本地文件：点右上角「📁 连接本地音乐」，或者在别处听完，回来点「我听完了」');
    // 只是一个跳转链接，点了才会打开；页面自己不联网
    const web = s.nid ? 'https://music.163.com/#/song?id=' + s.nid : 'https://music.163.com/#/search/m/?type=1&s=' + encodeURIComponent(s.n + ' ' + s.ar[0]);
    $('pCtl').innerHTML = `<a class="btn" href="${esc(web)}" target="_blank" rel="noopener noreferrer">${s.nid ? '去网易云听 ↗' : '去网易云搜 ↗'}</a>${doneBtn}`;
  }
  $('pDone').onclick = () => markDone(s.id, !st.done);
  updateSeek();
}

// ---------- seek bar ----------
const seek = $('seek');
let dragging = false;
function seekReady(){ return curId && curMode !== 'ext' && audio.getAttribute('src') && isFinite(audio.duration) && audio.duration > 0; }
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
['loadedmetadata','durationchange','seeked','emptied'].forEach(ev => audio.addEventListener(ev, updateSeek));
document.addEventListener('keydown', e => {
  if ((e.target.closest && e.target.closest('input,select,textarea,dialog,button,a')) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (!seekReady()) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); audio.currentTime = Math.max(0, audio.currentTime - 5); lastT = audio.currentTime; }
  else if (e.key === 'ArrowRight') { e.preventDefault(); audio.currentTime = Math.min(audio.duration - 0.1, audio.currentTime + 5); lastT = audio.currentTime; }
  else if (e.key === ' ') { e.preventDefault(); audio.paused ? audio.play().catch(() => {}) : audio.pause(); }
});
// 只有真的放过去的时间才算“听了”：拖动进度条跳过的部分不算
audio.addEventListener('timeupdate', () => {
  if (!curId || curMode === 'ext') return;
  const st = L(curId), t = audio.currentTime, d = t - lastT;
  if (d > 0 && d < 1.5) st.sec += d;
  lastT = t;
  const dur = durNow();
  if (!st.done && dur > 0 && st.sec >= dur * 0.95) { st.done = true; save(); toast('✓ 听完了，可以打星、装盘'); renderAll(); }
  if (Math.random() < 0.1) save();
  renderPlayer();
});
audio.addEventListener('seeked', () => { lastT = audio.currentTime; });
audio.addEventListener('ended', () => {
  if (!curId) return; const st = L(curId), dur = durNow();
  if (!st.done && dur > 0 && st.sec >= dur * 0.9) { st.done = true; toast('✓ 听完了'); }
  save(); renderAll(); renderPlayer();
});
audio.addEventListener('play', () => { renderPlayer(); renderSongs(); renderRec(); });
audio.addEventListener('pause', () => { save(); if (curId && curMode !== 'ext') { renderPlayer(); renderSongs(); renderRec(); } });
audio.addEventListener('error', () => {
  if (!curId || !audio.getAttribute('src')) return;
  const s = SONGS.get(curId);
  if (curMode === 'local') {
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
      : '点右上角「📁 连接本地音乐」选有歌的文件夹，这里就会显示歌词：认同名的 .lrc 文件，也认 FLAC、MP3、M4A 里内嵌的歌词。' };
    renderLyrics(); return;
  }
  LY = { id, loading: true }; renderLyrics();
  let text = null, source = '';
  // 主文件是原版时，不拿 Live/其他版本的歌词（时间轴对不上）
  for (const c of [loc].concat(loc.alts || []).filter(c => loc.ver || !c.ver)) {
    const lf = LRC.get(c.path.replace(/\.[^./]+$/, '').toLowerCase());
    try {
      if (lf) { text = decodeText(new Uint8Array(await lf.arrayBuffer())); source = '.lrc 文件'; }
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
  const o = (curId && S.lyricOffset[curId]) || 0;
  $('offVal').textContent = (o > 0 ? '+' : '') + o.toFixed(1) + 's';
  const dis = !LY || !LY.synced;
  $('offMinus').disabled = dis; $('offPlus').disabled = dis; $('offReset').disabled = dis || !o;
}
function lyrTime(){ return audio.currentTime + ((curId && S.lyricOffset[curId]) || 0); }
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
  if (!curId) return;
  const v = Math.round(((S.lyricOffset[curId] || 0) + delta) * 10) / 10;
  if (v) S.lyricOffset[curId] = v; else delete S.lyricOffset[curId];
  save(); updateOffset(); syncLyrics(true);
}
$('offMinus').onclick = () => nudge(-0.5);
$('offPlus').onclick = () => nudge(0.5);
$('offReset').onclick = () => nudge(-((S.lyricOffset[curId]) || 0));
function setLyrOpen(open){
  S.lyricsOpen = open; save();
  lyrBox.hidden = !open;
  $('lyrBtn').setAttribute('aria-pressed', String(open));
  $('lyrBtn').classList.toggle('on', open);
  if (open) { lyUserScroll = 0; syncLyrics(true); }
}
$('lyrBtn').onclick = () => setLyrOpen(lyrBox.hidden);
$('lyrClose').onclick = () => setLyrOpen(false);
document.addEventListener('keydown', e => {
  if ((e.target.closest && e.target.closest('input,select,textarea,dialog')) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'l' || e.key === 'L') setLyrOpen(lyrBox.hidden);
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
$('helpX').onclick = () => { S.helpHidden = true; save(); renderHeader(); };
$('helpBtn').onclick = () => { S.helpHidden = !S.helpHidden; save(); renderHeader(); };
$('forgetBtn').onclick = async () => {
  await clearHandles(); S.localFolders = []; save();
  location.reload();
};
$('resetBtn').onclick = async () => {
  if (!(await ask({ title: '清空所有数据？', text: '会删掉这个浏览器里的歌单、听歌记录、评分、排好的唱片和记住的文件夹，删了找不回来。你电脑上的音乐文件不会动。需要留底的话，先点顶栏的「备份」。', yes: '全部清空', no: '不清空', danger: true }))) return;
  [KEY, PL_KEY, DUR_KEY].forEach(k => { try { localStorage.removeItem(k); } catch(e) {} });
  await clearHandles();
  location.reload();
};
function renderHeader(){
  $('folderBtn').textContent = localLabel();
  $('folderBtn').title = PENDING.length ? '点一下，允许读取上次连接的文件夹' : CONNECTED.length ? '再选一个音乐文件夹（可以连多个）' : '选你放歌的文件夹';
  const parts = [];
  if (PL) parts.push(PL.demo ? '示例数据' : `歌单「${PL.name}」${PL.songs.length} 首`);
  const ln = Object.keys(S.localSongs).length; if (ln) parts.push(`本地 ${ln} 首`);
  $('subline').textContent = parts.length ? parts.join(' · ') + ' · 记录只存在这个浏览器里' : '把喜欢的歌听一遍、打分，排进一张自己的唱片';
  $('presetSel').value = S.settings.preset;
  if (document.activeElement !== $('limitInp')) $('limitInp').value = S.settings.limit;
  if (document.activeElement !== $('gapInp')) $('gapInp').value = S.settings.gap;
  // 还没有歌的时候，页面中间那张卡片已经讲了怎么开始，不再重复显示说明
  const helpOn = !S.helpHidden && !!S.current;
  $('help').hidden = !helpOn; $('helpBtn').hidden = !S.current;
  $('helpBtn').setAttribute('aria-expanded', String(helpOn));
  $('demoBar').hidden = !(PL && PL.demo);
}
function renderAll(){
  const m = sideModel(), all = m.R.concat(m.LA, m.UR);
  if (!all.includes(S.current)) S.current = all[0] || null;
  const empty = !S.current;
  $('welcome').hidden = !empty; $('main').hidden = empty;
  renderHeader();
  if (empty) return;
  renderSide(m); renderSongs(); renderRec();
}

// ---------- start ----------
fixState();
rebuildData();
applyVolume();
$('pImg').src = NOPIC;
renderAll();
renderLyrics();
setLyrOpen(!!S.lyricsOpen);
reconnect();

// 开发版才有的测试入口；正式版构建时这一段会被去掉
if (__DEV__) window.__vb = { state: () => S, playlist: () => PL, SONGS, LOCAL, ingest, ingestHandle, reconnect, saveHandle, loadHandles, clearHandles, sideModel, recordText, play, loadDemo };

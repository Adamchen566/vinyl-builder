import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDuration, normalizePlaylist, parseSongText, rankArtists, artistList } from '../src/core/importers.js';
import { PRESETS, DEFAULT_PRESET, presetOf, formatOf } from '../src/core/presets.js';
import { demoPlaylist, demoState, demoTone } from '../src/core/demo.js';
import { autoPack, sideTime } from '../src/core/pack.js';

test('parseDuration：分:秒、时:分:秒、纯秒数', () => {
  assert.equal(parseDuration('4:32'), 272);
  assert.equal(parseDuration('1:02:03'), 3723);
  assert.equal(parseDuration('272'), 272);
  assert.equal(parseDuration(272.5), 272.5);
  assert.equal(parseDuration(''), 0);
  assert.equal(parseDuration('很长'), 0);
  assert.equal(parseDuration(-3), 0);
});

test('normalizePlaylist：本工具自己的 JSON 格式', () => {
  const { playlist, dropped, noDuration } = normalizePlaylist({
    name: '我的歌单',
    songs: [
      { title: '晴天', artists: ['周杰伦'], album: '叶惠美', duration: '4:29', neteaseId: 186016, addedAt: 1700000000000 },
      { title: '千里之外', artists: '周杰伦 / 费玉清', durationSec: 254.5 },
      { title: '没写时长', artist: '某人' },
      { title: '', artists: ['没歌名'] },
      { title: '没歌手' },
      null,
    ],
  });
  assert.equal(playlist.name, '我的歌单');
  assert.equal(dropped, 3);
  assert.equal(noDuration, 1);
  assert.deepEqual(playlist.songs.map(s => [s.n, s.ar, s.al, s.dt]), [
    ['晴天', ['周杰伦'], '叶惠美', 269000],
    ['千里之外', ['周杰伦', '费玉清'], '', 254500],
    ['没写时长', ['某人'], '', 0],
  ]);
  assert.equal(playlist.songs[0].nid, 186016);
  assert.equal(playlist.songs[0].at, 1700000000000);
  assert.ok(playlist.songs.every(s => Number.isInteger(s.id) && s.id < 0));
});

test('normalizePlaylist：没有 id 的歌，同样的内容每次算出同一个 id', () => {
  const a = normalizePlaylist([{ title: '晴天', artists: ['周杰伦'], album: '叶惠美' }]).playlist.songs[0].id;
  const b = normalizePlaylist([{ title: ' 晴天 ', artists: '周杰伦', album: '叶惠美', duration: 269 }]).playlist.songs[0].id;
  const c = normalizePlaylist([{ title: '晴天', artists: ['周杰伦'], album: '另一张专辑' }]).playlist.songs[0].id;
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('normalizePlaylist：重复的歌只留一首；自带的正整数 id 原样保留', () => {
  const { playlist } = normalizePlaylist([
    { title: '晴天', artists: ['周杰伦'] }, { title: '晴天', artists: ['周杰伦'] },
    { id: 186016, title: '晴天', artists: ['周杰伦'] }, { id: 186016, title: '晴天', artists: ['周杰伦'] },
    { id: 186016, title: '另一首歌', artists: ['别人'] },
  ]);
  assert.equal(playlist.songs.length, 3);
  assert.deepEqual(playlist.songs.slice(1).map(s => s.id), [186016, 186017]);   // 两首不同的歌撞了 id：后一首顺延
});

test('normalizePlaylist：旧的紧凑格式（连同 window.PLAYLIST_DATA = 前缀）', () => {
  const text = 'window.PLAYLIST_DATA = {"generated":"2026-01-01","songs":[{"id":186016,"n":"晴天","ar":["周杰伦"],"al":"叶惠美","dt":269000,"at":1700000000000,"pic":"http://x/y.jpg","pl":320000}]};';
  const { playlist } = normalizePlaylist(text, '旧歌单');
  assert.equal(playlist.name, '旧歌单');
  assert.deepEqual(playlist.songs, [{ id: 186016, n: '晴天', ar: ['周杰伦'], al: '叶惠美', dt: 269000, at: 1700000000000, nid: 186016 }]);
});

test('normalizePlaylist：认不出来的内容给出看得懂的错误', () => {
  assert.throws(() => normalizePlaylist({ foo: 1 }), /没有找到歌曲列表/);
  assert.throws(() => normalizePlaylist([{ foo: 1 }]), /没有可用的歌/);
  assert.throws(() => normalizePlaylist('{ 不是 JSON'), SyntaxError);
});

test('parseSongText：每行一首，「歌名 - 歌手 - 专辑 - 时长」', () => {
  const { songs, skipped } = parseSongText('晴天 - 周杰伦 - 叶惠美 - 4:29\n遇见 - 孙燕姿\n\n千里之外 - 周杰伦,费玉清 - 4:14\n只有歌名\n');
  assert.deepEqual(songs, [
    { title: '晴天', artists: ['周杰伦'], album: '叶惠美', duration: 269 },
    { title: '遇见', artists: ['孙燕姿'], album: '', duration: 0 },
    { title: '千里之外', artists: ['周杰伦', '费玉清'], album: '', duration: 254 },
  ]);
  assert.deepEqual(skipped, ['只有歌名']);
});

test('parseSongText：可以换成「歌手 - 歌名」；长破折号也认', () => {
  const { songs } = parseSongText('周杰伦 - 晴天\n孙燕姿 — 遇见', 'artist-title');
  assert.deepEqual(songs.map(s => [s.title, s.artists[0]]), [['晴天', '周杰伦'], ['遇见', '孙燕姿']]);
});

test('parseSongText：带表头的 CSV（引号里的逗号、毫秒时长）', () => {
  const csv = '﻿Track Name,Artist Name(s),Album Name,Duration (ms)\n"Hello, Goodbye","The Beatles","Magical Mystery Tour",208000\n晴天,"周杰伦",叶惠美,269000\n,没歌名,,1\n';
  const { songs, skipped } = parseSongText(csv);
  assert.deepEqual(songs, [
    { title: 'Hello, Goodbye', artists: ['The Beatles'], album: 'Magical Mystery Tour', duration: 208 },
    { title: '晴天', artists: ['周杰伦'], album: '叶惠美', duration: 269 },
  ]);
  assert.equal(skipped.length, 1);
});

test('parseSongText：从表格里复制出来的制表符分隔内容，中文表头', () => {
  const { songs } = parseSongText('歌名\t歌手\t专辑\t时长\n晴天\t周杰伦\t叶惠美\t4:29\n遇见\t孙燕姿\t\t3:30');
  assert.deepEqual(songs.map(s => [s.title, s.artists[0], s.album, s.duration]), [['晴天', '周杰伦', '叶惠美', 269], ['遇见', '孙燕姿', '', 210]]);
});

test('parseSongText 的结果可以直接交给 normalizePlaylist', () => {
  const { playlist } = normalizePlaylist(parseSongText('晴天 - 周杰伦 - 叶惠美 - 4:29').songs, '贴进来的');
  assert.deepEqual(playlist.songs.map(s => [s.n, s.ar, s.al, s.dt]), [['晴天', ['周杰伦'], '叶惠美', 269000]]);
});

test('rankArtists：按首数排，合唱的歌每位歌手都算', () => {
  const mk = (n, ar, at) => ({ n, ar, at });
  const songs = [mk('a', ['甲']), mk('b', ['甲', '乙']), mk('c', ['乙']), mk('d', ['甲']), mk('e', ['丙'])];
  const r = rankArtists(songs, 2);
  assert.deepEqual({ ...r.count }, { 甲: 3, 乙: 2, 丙: 1 });
  assert.deepEqual(r.top, ['甲', '乙']);
  assert.deepEqual(r.more, ['丙']);
});

test('rankArtists：和最后一名并列的也算上榜；首数一样时最近收藏的在前', () => {
  const songs = [
    { n: 'a', ar: ['甲'], at: 100 }, { n: 'b', ar: ['甲'], at: 100 },
    { n: 'c', ar: ['乙'], at: 300 }, { n: 'd', ar: ['丙'], at: 500 }, { n: 'e', ar: ['丁'], at: 400 },
  ];
  const r = rankArtists(songs, 2);
  assert.deepEqual(r.top, ['甲', '丙', '丁', '乙']);   // 乙丙丁都是 1 首，并列第二
  assert.deepEqual(r.more, []);
});

test('rankArtists：并列的太多就不硬塞进榜', () => {
  const songs = Array.from({ length: 30 }, (_, i) => ({ n: 's' + i, ar: ['歌手' + String(i).padStart(2, '0')] }));
  const r = rankArtists(songs, 10);
  assert.equal(r.top.length, 10);
  assert.equal(r.more.length, 20);
  assert.equal(r.top[0], '歌手00');   // 没有收藏时间：按歌单里出现的先后
});

test('规格预设：每个都有时长和面数，默认是 12 寸 33 转', () => {
  assert.ok(PRESETS.length >= 5);
  assert.ok(PRESETS.every(p => p.minutes > 0 && (p.sides === 1 || p.sides === 2) && ['vinyl', 'tape', 'cd'].includes(p.kind)));
  assert.equal(new Set(PRESETS.map(p => p.id)).size, PRESETS.length);
  assert.equal(presetOf(DEFAULT_PRESET).minutes, 20);
  assert.equal(presetOf('不存在'), null);
});

test('formatOf：改过每面时长的，导出时写明', () => {
  assert.deepEqual(formatOf({ preset: 'lp12-33', limit: 20 }), { name: '12 寸黑胶 · 33 转', label: '12 寸黑胶 · 33 转', sides: 2, kind: 'vinyl', custom: false });
  assert.equal(formatOf({ preset: 'lp12-33', limit: 18 }).label, '12 寸黑胶 · 33 转（每面 18 分钟）');
  assert.equal(formatOf({ preset: 'cd', limit: 80 }).sides, 1);
  assert.equal(formatOf({ limit: 20 }).name, '12 寸黑胶 · 33 转');   // 老数据里没有 preset
});

test('示例数据：能载入，预先听完的歌按默认规格装得进一张唱片', () => {
  const pl = demoPlaylist();
  assert.equal(pl.demo, true);
  assert.ok(pl.songs.length >= 20 && pl.songs.every(s => s.dt > 0 && s.id < 0));
  assert.equal(new Set(pl.songs.map(s => s.id)).size, pl.songs.length);
  const st = demoState(pl);
  const rated = pl.songs.filter(s => st.listened[s.id]);
  assert.equal(rated.length, 8);
  assert.ok(rated.every(s => s.ar[0] === st.current && st.rating[s.id] >= 1 && st.rating[s.id] <= 5));
  const r = autoPack(rated.map(s => ({ id: s.id, dur: s.dt / 1000, rating: st.rating[s.id] })), { limit: 20 * 60, gap: 3 });
  assert.deepEqual(r.skipped, []);
  assert.ok(r.A.length >= 3 && r.B.length >= 3);
  assert.ok(sideTime(r.A.map(id => pl.songs.find(s => s.id === id).dt / 1000), 3) <= 1200);
});

test('demoTone：生成一段时长正确的 WAV', async () => {
  const b = demoTone(2, 7);
  assert.equal(b.type, 'audio/wav');
  const v = new DataView(await b.arrayBuffer());
  const tag = o => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  assert.deepEqual([tag(0), tag(8), tag(12), tag(36)], ['RIFF', 'WAVE', 'fmt ', 'data']);
  const rate = v.getUint32(24, true), bytes = v.getUint32(40, true);
  assert.equal(bytes / 2 / rate, 2);
  assert.equal(v.byteLength, 44 + bytes);
  let peak = 0; for (let i = 44; i < v.byteLength; i += 2) peak = Math.max(peak, Math.abs(v.getInt16(i, true)));
  assert.ok(peak > 1000 && peak < 8000, '有声音，但不大');
  assert.deepEqual(new Uint8Array(await demoTone(1, 7).arrayBuffer()), new Uint8Array(await demoTone(1, 7).arrayBuffer()));
});

// ---------- 1.1 补的 ----------

test('parseDuration：中文写法、毫秒数', () => {
  assert.equal(parseDuration('4分29秒'), 269);
  assert.equal(parseDuration('4m29s'), 269);
  assert.equal(parseDuration('4\'29"'), 269);
  assert.equal(parseDuration('90秒'), 90);
  assert.equal(parseDuration('1小时2分3秒'), 3723);
  assert.equal(parseDuration(269000), 269, '大到不可能是秒数的数字按毫秒算');
  assert.equal(parseDuration('269000'), 269);
  assert.equal(parseDuration(3600), 3600, '一小时的现场录音还是按秒算');
});

test('artistList：名字里自己带「/」或逗号的歌手不拆开', () => {
  assert.deepEqual(artistList('AC/DC'), ['AC/DC']);
  assert.deepEqual(artistList('周杰伦/费玉清'), ['周杰伦', '费玉清']);
  assert.deepEqual(artistList('Tyler, The Creator, Kali Uchis'), ['Tyler, The Creator', 'Kali Uchis']);
  assert.deepEqual(artistList(['AC/DC', 'AC/DC', ' ']), ['AC/DC']);
  assert.deepEqual(artistList({}), []);
});

test('normalizePlaylist：离谱的 id、超长的名字、毫秒时长都不会出事', () => {
  const big = { title: 'a', artists: ['b'], id: 1e16 };
  const r = normalizePlaylist([big, { title: 'c', artists: ['d'], id: 1e16 }, { title: 'x'.repeat(5000), artist: 'constructor', duration: 269000 }]);
  assert.equal(r.playlist.songs.length, 3);
  assert.ok(r.playlist.songs.every(s => Number.isSafeInteger(s.id)));
  assert.equal(new Set(r.playlist.songs.map(s => s.id)).size, 3);
  assert.equal(r.playlist.songs[2].n.length, 200);
  assert.equal(r.playlist.songs[2].dt, 269000);
  assert.deepEqual(r.playlist.songs[2].ar, ['constructor']);
});

test('parseSongText：两个破折号、全角连字符、不带空格的连字符', () => {
  const r = parseSongText('晴天 —— 周杰伦\n遇见－孙燕姿\n十年-陈奕迅\n夜曲——周杰伦');
  assert.deepEqual(r.songs.map(s => [s.title, s.artists[0]]), [['晴天', '周杰伦'], ['遇见', '孙燕姿'], ['十年', '陈奕迅'], ['夜曲', '周杰伦']]);
  assert.deepEqual(r.skipped, []);
  // 歌名里自己带连字符的，有空格的那个才是分隔
  assert.deepEqual(parseSongText('Spider-Man - 某乐队').songs.map(s => [s.title, s.artists[0]]), [['Spider-Man', '某乐队']]);
});

test('parseSongText：带序号的清单去掉序号，数字开头的歌名不动', () => {
  const r = parseSongText('1. 晴天 - 周杰伦\n2、遇见 - 孙燕姿\n3 十年 - 陈奕迅 - 黑白灰 - 3:25');
  assert.deepEqual(r.songs.map(s => s.title), ['晴天', '遇见', '十年']);
  assert.equal(r.songs[2].album, '黑白灰');
  assert.equal(r.songs[2].duration, 205);
  assert.deepEqual(parseSongText('7 Years - Lukas Graham\n21 Guns - Green Day').songs.map(s => s.title), ['7 Years', '21 Guns']);
});

test('parseSongText：表格里的时长可以是毫秒、可以是「3分46秒」', () => {
  assert.deepEqual(parseSongText('歌名,歌手,时长\n晴天,周杰伦,269000\n夜曲,周杰伦,3分46秒').songs.map(s => s.duration), [269, 226]);
  assert.deepEqual(parseSongText('Track Name,Artist Name(s),Album Name,Duration (ms)\nA,B,C,201000').songs,
    [{ title: 'A', artists: ['B'], album: 'C', duration: 201 }]);
});

test('parseSongText：一行里塞几万个空格也不会卡住', () => {
  const t = Date.now();
  parseSongText('a' + ' '.repeat(200000) + '- b\n' + 'x'.repeat(5000));
  assert.ok(Date.now() - t < 1000);
});

test('rankArtists：歌手叫 constructor、__proto__ 也照常数', () => {
  const r = rankArtists([{ ar: ['constructor'] }, { ar: ['__proto__'] }, { ar: ['constructor'] }]);
  assert.equal(r.count.constructor, 2);
  assert.equal(r.count.__proto__, 1);
  assert.deepEqual(r.top, ['constructor', '__proto__']);
});

test('normalizePlaylist：没有歌单名时用给的默认名，不会冒出「false」「undefined」', () => {
  const songs = [{ title: 'a', artist: 'b' }];
  assert.equal(normalizePlaylist(songs, '').playlist.name, '');
  assert.equal(normalizePlaylist(songs).playlist.name, '导入的歌单');
  assert.equal(normalizePlaylist({ songs, name: false }, '默认').playlist.name, '默认');
  assert.equal(normalizePlaylist({ songs, name: { a: 1 } }, '默认').playlist.name, '默认');
  assert.equal(normalizePlaylist({ songs, name: '  我的  ' }).playlist.name, '我的');
  assert.equal(normalizePlaylist([{ title: true, artist: 'b' }, { title: 7, artist: ['c', null, 5] }]).playlist.songs.length, 1, '歌名要是文字或数字');
});

test('parseSongText：最后一栏只写了「24h」「3m」的是专辑名，不是时长', () => {
  const { songs } = parseSongText('歌一 - 歌手甲 - 24h\n歌二 - 歌手甲 - 3M\n歌三 - 歌手甲 - 专辑 - 3m20s\n歌四 - 歌手甲 - 5min');
  assert.deepEqual(songs.map(s => [s.album, s.duration]), [['24h', 0], ['3M', 0], ['专辑', 200], ['', 300]]);
});

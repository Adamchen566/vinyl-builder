import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDuration, normalizePlaylist, parseSongText, rankArtists } from '../src/core/importers.js';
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
  assert.deepEqual(r.count, { 甲: 3, 乙: 2, 丙: 1 });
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

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sideTime, chooseSide, autoPack, recordText } from '../src/core/pack.js';

const M = 60;

test('sideTime：歌之间才加空隙，首尾不加', () => {
  assert.equal(sideTime([], 3), 0);
  assert.equal(sideTime([200], 3), 200);
  assert.equal(sideTime([200, 100, 50], 3), 356);
  assert.equal(sideTime([200, 100], 0), 300);
});

test('chooseSide：两面都放得下时放较短的一面', () => {
  const o = { limit: 20 * M, gap: 3 };
  assert.deepEqual(chooseSide({ A: [], B: [] }, 200, o), { side: 'A', overflow: false });
  assert.deepEqual(chooseSide({ A: [200], B: [] }, 200, o), { side: 'B', overflow: false });
  assert.deepEqual(chooseSide({ A: [200], B: [300] }, 200, o), { side: 'A', overflow: false });
});

test('chooseSide：只有一面放得下时放那一面', () => {
  const o = { limit: 10 * M, gap: 3 };
  // A 已经 500 秒，再加 200 会超；B 较长但还放得下 → 不会，B 也是 500。换个例子：A 满了，B 还空
  assert.deepEqual(chooseSide({ A: [550], B: [100] }, 200, o), { side: 'B', overflow: false });
  assert.deepEqual(chooseSide({ A: [100], B: [550] }, 200, o), { side: 'A', overflow: false });
});

test('chooseSide：正好卡在上限算放得下，多一秒就不行', () => {
  const o = { limit: 600, gap: 3 };
  assert.equal(chooseSide({ A: [397], B: [590] }, 200, o).overflow, false);   // 397 + 3 + 200 = 600
  assert.equal(chooseSide({ A: [398], B: [590] }, 200, o).overflow, true);
});

test('chooseSide：都放不下时放较短的一面，并告知超时', () => {
  const o = { limit: 10 * M, gap: 3 };
  assert.deepEqual(chooseSide({ A: [500], B: [450] }, 200, o), { side: 'B', overflow: true });
});

test('chooseSide：只有一面的规格（CD）永远放 A', () => {
  const o = { limit: 80 * M, gap: 2, sides: 1 };
  assert.deepEqual(chooseSide({ A: [3000], B: [] }, 200, o), { side: 'A', overflow: false });
  assert.deepEqual(chooseSide({ A: [4700], B: [] }, 200, o), { side: 'A', overflow: true });
});

test('autoPack：评分高的先放，同分按原来的先后', () => {
  const songs = [
    { id: 1, dur: 200, rating: 3 },
    { id: 2, dur: 200, rating: 5 },
    { id: 3, dur: 200, rating: 5 },
    { id: 4, dur: 200, rating: 0 },
  ];
  const r = autoPack(songs, { limit: 20 * M, gap: 3 });
  // 2 → A，3 → B（B 更短），1 → A（一样长时取 A），4 → B
  assert.deepEqual(r, { A: [2, 1], B: [3, 4], skipped: [] });
});

test('autoPack：每一面都不超过上限，放不下的列在 skipped 里', () => {
  const songs = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, dur: 240, rating: 12 - i }));
  const o = { limit: 20 * M, gap: 3 };
  const r = autoPack(songs, o);
  const dur = ids => sideTime(ids.map(() => 240), o.gap);
  assert.ok(dur(r.A) <= o.limit && dur(r.B) <= o.limit);
  assert.equal(r.A.length, 4);          // 4 首 = 969 秒；5 首 = 1212 秒，超过 1200
  assert.equal(r.B.length, 4);
  assert.deepEqual(r.skipped, [9, 10, 11, 12]);   // 评分最低的四首被留下
});

test('autoPack：较短的一面放不下时，试另一面', () => {
  // 评分从高到低：300、500、400、250，上限 600、空隙 0
  // 300 → A；500 → B；400：A 较短但 700 超了，B 也超 → 跳过；250：A 较短，550 放得下
  const songs = [
    { id: 'a', dur: 300, rating: 5 }, { id: 'b', dur: 500, rating: 4 },
    { id: 'c', dur: 400, rating: 3 }, { id: 'd', dur: 250, rating: 2 },
  ];
  assert.deepEqual(autoPack(songs, { limit: 600, gap: 0 }), { A: ['a', 'd'], B: ['b'], skipped: ['c'] });
  // 300 → A；200 → B；350：B 较短，550 放得下 → B；100：A 较短 → A
  const s2 = [
    { id: 'a', dur: 300, rating: 5 }, { id: 'b', dur: 200, rating: 4 },
    { id: 'c', dur: 350, rating: 3 }, { id: 'd', dur: 100, rating: 2 },
  ];
  assert.deepEqual(autoPack(s2, { limit: 600, gap: 0 }), { A: ['a', 'd'], B: ['b', 'c'], skipped: [] });
});

test('autoPack：只有一面的规格全放 A', () => {
  const songs = [{ id: 1, dur: 3000, rating: 1 }, { id: 2, dur: 1500, rating: 5 }, { id: 3, dur: 600, rating: 3 }];
  assert.deepEqual(autoPack(songs, { limit: 80 * M, gap: 2, sides: 1 }), { A: [2, 3], B: [], skipped: [1] });
});

test('autoPack：不改动传进来的数组', () => {
  const songs = [{ id: 1, dur: 100, rating: 1 }, { id: 2, dur: 100, rating: 5 }];
  autoPack(songs, { limit: 600, gap: 3 });
  assert.deepEqual(songs.map(s => s.id), [1, 2]);
});

test('recordText：发给商家的歌单文字', () => {
  const t = recordText({
    artist: '雾港三重奏', label: '12 寸黑胶 · 33 转', gap: 3,
    sides: [
      { title: 'A 面', prefix: 'A', tracks: [{ n: '晚班地铁', ar: ['雾港三重奏'], al: '晚班地铁', dur: 252 }, { n: '潮汐表', ar: ['雾港三重奏', '纸飞机邮局'], al: '', dur: 303 }] },
      { title: 'B 面', prefix: 'B', tracks: [{ n: '旧磁带', ar: ['雾港三重奏'], al: '潮汐表', dur: 258 }] },
    ],
  });
  assert.equal(t,
    '【雾港三重奏】12 寸黑胶 · 33 转 · 总时长 13:36（歌间 3 秒）\n' +
    '\nA 面（9:18）\n' +
    '  A1. 晚班地铁 — 雾港三重奏《晚班地铁》（4:12）\n' +
    '  A2. 潮汐表 — 雾港三重奏/纸飞机邮局（5:03）\n' +
    '\nB 面（4:18）\n' +
    '  B1. 旧磁带 — 雾港三重奏《潮汐表》（4:18）\n');
});

test('recordText：空的面不写，全空返回空字符串', () => {
  const one = recordText({ artist: 'X', label: 'CD', gap: 2, sides: [{ title: '曲目', prefix: '', tracks: [{ n: 'a', ar: ['X'], al: '', dur: 60 }] }, { title: 'B 面', prefix: 'B', tracks: [] }] });
  assert.ok(one.includes('\n曲目（1:00）\n  1. a — X（1:00）\n'));
  assert.ok(!one.includes('B 面'));
  assert.equal(recordText({ artist: 'X', label: 'CD', gap: 2, sides: [{ title: 'A 面', prefix: 'A', tracks: [] }] }), '');
});

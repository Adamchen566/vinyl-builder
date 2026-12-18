import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanState, cleanPlaylist, cleanSong, cleanDurations, looksLikeBackup, mergeState, dict } from '../src/core/state.js';

const plain = o => JSON.parse(JSON.stringify(o));

test('cleanState：什么都没有时给一份完整的默认值', () => {
  for (const raw of [null, undefined, 'x', 3, [], {}]) {
    const s = cleanState(raw);
    assert.deepEqual(plain(s), {
      listened: {}, rating: {}, records: {}, settings: { preset: 'lp12-33', limit: 20, gap: 3, volume: 80, muted: false },
      localSongs: {}, lyricOffset: {}, pinned: [], folderArtists: [], localArtists: [], folderOff: [], localFolders: [],
      current: null, filter: 'all', sort: 'liked', lyricsOpen: false,
    });
  }
});

test('cleanState：正常的记录原样保留', () => {
  const raw = {
    listened: { 12: { sec: 200.5, done: true }, '-7': { sec: 30, done: false } },
    rating: { 12: 5 }, lyricOffset: { 12: -1.5 },
    records: { 周杰伦: { A: [12, -7], B: [] } },
    settings: { preset: 'c90', limit: 46.5, gap: 2, volume: 35, muted: true },
    localSongs: { '-7': { id: -7, n: '夜曲', ar: ['周杰伦'], al: '十一月的萧邦', year: 2005, no: 1002, dt: 226000, local: 1 } },
    pinned: ['孙燕姿'], folderArtists: ['周杰伦'], localArtists: ['周杰伦'], folderOff: [], localFolders: ['Music'],
    current: '周杰伦', filter: 'done', sort: 'rating', helpHidden: true, lyricsOpen: true,
  };
  assert.deepEqual(plain(cleanState(raw)), raw);
  assert.deepEqual(plain(cleanState(JSON.parse(JSON.stringify(cleanState(raw))))), raw, '存一遍再读回来还是一样');
});

test('cleanState：类型不对、数值离谱的丢掉，不会让页面打不开', () => {
  const s = cleanState(JSON.parse(`{
    "listened": { "1": { "sec": 1e999, "done": "yes" }, "abc": { "sec": 5 }, "2": 7, "3": { "sec": -4, "done": true }, "1e3": { "sec": 9 } },
    "rating": { "1": 1e999, "2": 3, "3": "5", "4": 9 },
    "records": { "甲": {}, "乙": { "A": [1, "2", 1, 3.5, 3], "B": [3, 4] }, "丙": { "A": "x" }, "丁": [1] },
    "settings": { "preset": "nope", "limit": "x", "gap": 99, "volume": -1, "muted": 1 },
    "localSongs": { "-7": { "id": -7, "n": "x", "ar": "y" }, "-8": { "id": -8, "n": "歌", "ar": ["手", "另一位"], "dt": 1e999 }, "9": { "id": 8, "n": "a", "ar": ["b"] } },
    "lyricOffset": { "1": "x", "2": 0.26, "3": 5000 },
    "pinned": "no", "folderArtists": ["a", 1, "a", "", null], "current": {}, "filter": "zzz", "sort": 1, "helpHidden": "x", "localFolder": "旧字段"
  }`));
  assert.deepEqual(plain(s.listened), { 3: { sec: 0, done: true } });
  assert.deepEqual(plain(s.rating), { 2: 3 });
  assert.deepEqual(plain(s.records), { 乙: { A: [1, 3], B: [4] } }, '同一首歌不会同时在两面');
  assert.deepEqual(s.settings, { preset: 'lp12-33', limit: 20, gap: 3, volume: 80, muted: false });
  assert.deepEqual(plain(s.localSongs), { '-8': { id: -8, n: '歌', ar: ['手'], al: '单曲', dt: 0, year: null, no: 0, local: 1 } });
  assert.deepEqual(plain(s.lyricOffset), { 2: 0.3 });
  assert.deepEqual([s.pinned, s.folderArtists, s.current, s.filter, s.sort, s.localFolders], [[], ['a'], null, 'all', 'liked', ['旧字段']]);
  assert.equal('helpHidden' in s, false);
});

test('cleanState：歌手叫 constructor、__proto__ 也只是普通的名字', () => {
  const s = cleanState(JSON.parse('{ "records": { "constructor": { "A": [1], "B": [] }, "__proto__": { "A": [2], "B": [] }, "toString": { "A": [3], "B": [] } } }'));
  assert.deepEqual(Object.keys(s.records), ['constructor', '__proto__', 'toString']);
  assert.equal(s.records.hasOwnProperty, undefined, '表本身没有原型，不会把内置的东西当成歌手');
  assert.deepEqual(s.records.constructor, { A: [1], B: [] });
  assert.equal(dict().constructor, undefined);
});

test('cleanPlaylist：id 不是整数的歌、缺歌名或歌手的歌都不要', () => {
  const pl = cleanPlaylist({ name: '  我的歌单  ', demo: 'yes', songs: [
    { id: '1"><img src=x onerror=alert(1)>', n: '坏的', ar: ['x'] },
    { id: 5, n: '好的', ar: ['甲', '乙'], al: '专辑', dt: 200000, at: 123, year: 2001, nid: 5, extra: '多余的字段' },
    { id: 5, n: '重复的 id', ar: ['甲'] }, { id: 6, n: '', ar: ['甲'] }, { id: 7, n: '没歌手', ar: 'x' }, { id: 1.5, n: 'a', ar: ['b'] }, null, 'x',
    { id: -9, n: '时长离谱', ar: ['丙'], dt: 1e999 },
  ] });
  assert.deepEqual(pl, { name: '我的歌单', songs: [
    { id: 5, n: '好的', ar: ['甲', '乙'], al: '专辑', dt: 200000, year: 2001, at: 123, nid: 5 },
    { id: -9, n: '时长离谱', ar: ['丙'], al: '', dt: 0 },
  ] });
  assert.equal(cleanPlaylist({ songs: [] }), null);
  assert.equal(cleanPlaylist({ songs: 'x' }), null);
  assert.equal(cleanPlaylist(null), null);
  assert.equal(cleanPlaylist({ demo: true, songs: [{ id: 1, n: 'a', ar: ['b'] }] }).demo, true);
  assert.equal(cleanSong({ id: 0, n: 'a', ar: ['b'] }), null);
});

test('looksLikeBackup', () => {
  assert.equal(looksLikeBackup({ listened: {}, records: {} }), true);
  assert.equal(looksLikeBackup({ listened: [], records: {} }), false);
  assert.equal(looksLikeBackup({ songs: [] }), false);
  assert.equal(looksLikeBackup(null), false);
});

test('cleanDurations：键和数值不像样的丢掉，1.0 版的两项写法照样认', () => {
  const d = cleanDurations(JSON.parse('{ "-12": [200.5, 2001], "7": [180, 0, -99], "x": [1, 2], "8": "no", "9": [0], "10": [1e999], "11": [30, "2001", 1.5] }'));
  assert.deepEqual(JSON.parse(JSON.stringify(d)), { '-12': [200.5, 2001], 7: [180, 0, -99], 11: [30, 0] });
  assert.deepEqual(Object.keys(cleanDurations(null)), []);
});

test('mergeState：另一边刚存了一份，这边还没存的改动不丢', () => {
  const base = () => cleanState({
    listened: { 1: { sec: 100, done: true }, 2: { sec: 10, done: false }, 3: { sec: 200, done: true } },
    rating: { 1: 3, 3: 4 }, records: { 甲: { A: [1], B: [3] }, 乙: { A: [9], B: [] } }, pinned: ['甲'],
  });
  // 这边：给 1 改了分、把 3 取消听完又清了分、动了甲的唱片、调了音量
  const mine = base();
  mine.rating[1] = 5; delete mine.rating[3]; delete mine.listened[3];
  mine.records['甲'] = { A: [3, 1], B: [] }; mine.settings.volume = 40;
  // 那边：正在放 2（进度往前走了）、给 2 打了分、动了乙的唱片、多了一位自选歌手
  const theirs = base();
  theirs.listened[2] = { sec: 60, done: false }; theirs.rating[2] = 2;
  theirs.records['乙'] = { A: [], B: [9] }; theirs.pinned = ['甲', '丙'];
  const out = plain(mergeState(base(), mine, theirs));
  assert.deepEqual(out.rating, { 1: 5, 2: 2 });
  assert.deepEqual(out.listened, { 1: { sec: 100, done: true }, 2: { sec: 60, done: false } });
  assert.deepEqual(out.records, { 甲: { A: [3, 1], B: [] }, 乙: { A: [], B: [9] } });
  assert.equal(out.settings.volume, 40);
  assert.deepEqual(out.pinned, ['甲', '丙']);
});

test('mergeState：这边什么都没改时，就是另一边的样子；歌手叫 __proto__ 也照常', () => {
  const base = cleanState({ rating: { 1: 3 }, records: JSON.parse('{"__proto__":{"A":[1],"B":[]}}') });
  const mine = cleanState(plain(base));
  const theirs = cleanState({ rating: { 1: 4, 2: 5 } });
  assert.deepEqual(plain(mergeState(base, mine, cleanState(plain(theirs)))), plain(theirs));
  // 这边删掉了那张唱片：合出来也没有
  const mine2 = cleanState(plain(base)); delete mine2.records['__proto__'];
  const out = mergeState(base, mine2, cleanState(plain(base)));
  assert.deepEqual(Object.keys(out.records), []);
});

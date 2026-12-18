import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectLibrary, inspectPlaylist } from '../tools/check.mjs';

const E = path => ({ name: path.split('/').pop(), path, file: null });
const codes = r => r.warnings.map(w => w.code);

test('inspectLibrary：规整的文件夹没有要调整的地方', () => {
  const r = inspectLibrary([
    'Music/雾港三重奏/2019-潮汐表/01. 晚班地铁.flac', 'Music/雾港三重奏/2019-潮汐表/01. 晚班地铁.lrc', 'Music/雾港三重奏/2019-潮汐表/02. 潮汐表.flac',
    'Music/雾港三重奏/2019-潮汐表/cover.jpg', 'Music/雾港三重奏/单曲.mp3', 'Music/纸飞机邮局 - 回信.mp3', 'Music/笔记.txt',
  ].map(E));
  assert.deepEqual(r.files, { audio: 4, playable: 4, unplayable: 0, byExt: { flac: 2, mp3: 2 }, lrc: 1, images: 1, other: 1 });
  assert.deepEqual(r.artists.map(a => [a.name, a.folder, a.songs, a.albums]), [['雾港三重奏', true, 3, ['潮汐表']], ['纸飞机邮局', false, 1, []]]);
  assert.equal(r.artistCount, 2);
  assert.equal(r.songCount, 4);
  assert.deepEqual(r.warnings, []);
});

test('inspectLibrary：选的是一位歌手自己的文件夹', () => {
  const r = inspectLibrary(['雾港三重奏/2019-潮汐表/01. 晚班地铁.flac', '雾港三重奏/2019-潮汐表/02. 潮汐表.flac', '雾港三重奏/2019-潮汐表/03. 灯塔.flac',
    '雾港三重奏/2021-晚班地铁/01. 便利店的灯.flac', '雾港三重奏/2021-晚班地铁/02. 雨停了.flac', '雾港三重奏/2021-晚班地铁/03. 末班车.flac'].map(E));
  assert.deepEqual(codes(r), ['root-is-artist']);
  assert.deepEqual(r.warnings[0].examples, ['2019-潮汐表', '2021-晚班地铁']);
});

test('inspectLibrary：多了一层（流派／歌手／专辑）', () => {
  const r = inspectLibrary(['Music/流行/雾港三重奏/潮汐表/01. a.mp3', 'Music/流行/雾港三重奏/潮汐表/02. b.mp3', 'Music/流行/纸飞机邮局/回信/01. c.mp3',
    'Music/流行/纸飞机邮局/回信/02. d.mp3', 'Music/摇滚/七楼天台/风/01. e.mp3', 'Music/摇滚/七楼天台/风/02. f.mp3', 'Music/摇滚/八楼/雨/01. g.mp3'].map(E));
  assert.ok(codes(r).includes('extra-level'));
  assert.deepEqual(r.warnings.find(w => w.code === 'extra-level').examples, ['流行', '摇滚']);
});

test('inspectLibrary：没写歌手的散放文件、放不了的格式、落单的歌词、系统文件', () => {
  const r = inspectLibrary(['Music/没写歌手.mp3', 'Music/雾港三重奏 - 晚班地铁.ncm', 'Music/雾港三重奏 - 潮汐表.mp3', 'Music/找不到歌.lrc',
    'Music/._雾港三重奏 - 潮汐表.mp3', 'Music/.DS_Store', 'Music/resource/提示音.mp3'].map(E));
  assert.deepEqual(codes(r), ['no-artist', 'unplayable', 'lrc-orphan', 'resource-dir', 'junk']);
  assert.equal(r.files.audio, 3, '「._」开头的和 resource 里的不算');
  assert.deepEqual(r.artists.map(a => [a.name, a.songs, a.unplayable]), [['雾港三重奏', 1, 1], ['未归类', 1, 0]]);
});

test('inspectLibrary：同一位歌手两种写法；对歌单', () => {
  const files = ['Music/Night Bus/01. a.mp3', 'Music/Night Bus/02. b.mp3', 'Music/Night Bus/03. c.mp3', 'Music/night  bus/04. d.mp3', 'Music/night  bus/05. e.mp3', 'Music/night  bus/06. f.mp3'].map(E);
  assert.ok(codes(inspectLibrary(files)).includes('artist-spelling'));
  const pl = inspectPlaylist('a - Night Bus\nd - Night Bus\nzz - Night Bus').playlist.songs;
  const r = inspectLibrary(files, pl);
  assert.equal(codes(r).includes('artist-spelling'), false, '歌单里有这位歌手时，两种写法会统一成歌单里的');
  assert.deepEqual([r.playlist.songs, r.playlist.matched, r.playlist.missed], [3, 2, ['zz - Night Bus']]);
});

test('inspectPlaylist：三种写法都认，问题说得出来', () => {
  const a = inspectPlaylist('晚班地铁 - 雾港三重奏 - 潮汐表 - 4:12\n便利店的灯 - 雾港三重奏\n坏行');
  assert.deepEqual([a.ok, a.format, a.songs, a.artists, a.noDuration, a.skipped, a.name], [true, 'text', 2, 1, 1, 1, '']);
  assert.deepEqual(a.warnings.map(w => w.code), ['skipped', 'no-duration']);
  assert.deepEqual(a.sample[0], { title: '晚班地铁', artists: ['雾港三重奏'], album: '潮汐表', seconds: 252 });
  const b = inspectPlaylist('{ "name": "我的歌单", "songs": [{ "title": "晚班地铁", "artists": ["雾港三重奏"], "duration": "4:12" }, { "title": "缺歌手" }] }');
  assert.deepEqual([b.ok, b.format, b.songs, b.dropped, b.name], [true, 'json', 1, 1, '我的歌单']);
  assert.deepEqual(inspectPlaylist('歌名,歌手,时长\n晚班地铁,雾港三重奏,4:12').sample[0].seconds, 252);
  const bad = inspectPlaylist('{ "songs": [');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /JSON 的格式不对/);
  assert.equal(inspectPlaylist('随便一句话').ok, false);
});

test('inspectPlaylist：清单的顺序写反了，会提醒', () => {
  const lines = ['雾港三重奏 - 晚班地铁', '雾港三重奏 - 潮汐表', '雾港三重奏 - 灯塔', '雾港三重奏 - 雨', '纸飞机邮局 - 回信', '纸飞机邮局 - 邮戳', '纸飞机邮局 - 信纸'].join('\n');
  assert.ok(inspectPlaylist(lines).warnings.some(w => w.code === 'order'));
  assert.equal(inspectPlaylist(lines, 'artist-title').warnings.some(w => w.code === 'order'), false);
});

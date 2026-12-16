import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMatcher, mergeLocal, folderTitle, albumOf, folderArtistName, scanFolders, flatArtists, splitArtists,
  createLooseIndex, groupArtistFiles, buildFolderSongs, UNSORTED } from '../src/core/library.js';
import { hashId, nz } from '../src/core/text.js';

// 测试里的文件只需要名字和路径
const E = path => ({ name: path.split('/').pop(), path, file: { size: 1 } });
const PLAYLIST = [
  { id: 1, n: '晴天', ar: ['周杰伦'] },
  { id: 2, n: '七里香', ar: ['周杰伦'] },
  { id: 3, n: '情歌', ar: ['梁静茹'] },
  { id: 4, n: '情歌', ar: ['别的歌手'] },
  { id: 5, n: '千里之外', ar: ['周杰伦', '费玉清'] },
  { id: 6, n: '李荣浩', ar: ['李荣浩'] },
  { id: 7, n: '小幸运', ar: ['田馥甄'] },
];
const M = createMatcher(PLAYLIST);
const ids = path => { const m = M.matchAudio(E(path)); return m ? m.songs.map(s => s.id) : null; };

test('matcher：「歌手 - 歌名」和「歌名 - 歌手」都认', () => {
  assert.deepEqual(ids('Music/周杰伦 - 晴天.mp3'), [1]);
  assert.deepEqual(ids('Music/晴天 - 周杰伦.mp3'), [1]);
  assert.deepEqual(ids('Music/周杰伦,费玉清 - 千里之外.flac'), [5]);
});

test('matcher：同名的歌靠歌手区分', () => {
  assert.deepEqual(ids('Music/梁静茹 - 情歌.mp3'), [3]);
  assert.deepEqual(ids('Music/别的歌手 - 情歌.mp3'), [4]);
});

test('matcher：文件名没写歌手，按文件夹名认歌手', () => {
  assert.deepEqual(ids('Music/梁静茹/情歌.mp3'), [3]);
  assert.deepEqual(ids('Music/周杰伦/2003-叶惠美/03. 晴天.flac'), [1]);
  // 文件夹是另一位歌手：不能把他翻唱的「情歌」算成歌单里那两首
  assert.deepEqual(ids('Music/陈奕迅/情歌.mp3'), []);
});

test('matcher：既没写歌手、也没有歌手文件夹时，同名的都算', () => {
  assert.deepEqual(ids('Music/情歌.mp3'), [3, 4]);
  assert.deepEqual(ids('Music/Downloads/小幸运.mp3'), [7]);
});

test('matcher：曲目号、下载站尾巴、繁体字都不影响', () => {
  assert.deepEqual(ids('Music/周杰伦 - 晴天-1ad1690e72fc.mp3'), [1]);
  assert.deepEqual(ids('Music/周杰伦/08. 七里香 (Hi-Res).flac'), [2]);
  assert.deepEqual(ids('Music/李榮浩 - 李榮浩.mp3'), [6]);
});

test('matcher：文件名少了最后一个字也能对上', () => {
  assert.deepEqual(ids('Music/周杰伦/七里.mp3'), [2]);
});

test('matcher：只有其他版本时也对上，但标记为 ver，排在原版后面', () => {
  const live = M.matchAudio(E('Music/周杰伦 - 晴天 (Live).mp3'));
  assert.deepEqual(live.songs.map(s => s.id), [1]);
  assert.equal(live.ver, true);
  const orig = M.matchAudio(E('Music/周杰伦 - 晴天.mp3'));
  assert.equal(orig.ver, false);
  assert.ok(orig.rank > live.rank);
});

test('matcher：伴奏、串烧不拿来顶替原曲', () => {
  assert.deepEqual(ids('Music/周杰伦 - 晴天 (伴奏).mp3'), []);
  assert.deepEqual(ids('Music/周杰伦 - 晴天+七里香 (Live).mp3'), []);
});

test('matcher：不是音频的、resource 目录里的不算', () => {
  assert.equal(M.matchAudio(E('Music/周杰伦 - 晴天.txt')), null);
  assert.equal(M.matchAudio(E('Music/App/resource/周杰伦 - 晴天.mp3')), null);
});

test('matcher：认得出但浏览器放不了的格式（ncm、ape…）标记为不可播', () => {
  const m = M.matchAudio(E('Music/周杰伦 - 晴天.ncm'));
  assert.deepEqual(m.songs.map(s => s.id), [1]);
  assert.equal(m.playable, false);
});

test('mergeLocal：同一首歌有几份文件时，无损的原版当主文件', () => {
  const LOCAL = new Map();
  const add = path => { const m = M.matchAudio(E(path)); mergeLocal(LOCAL, 1, { path, ext: m.ext, playable: m.playable, ver: m.ver, rank: m.rank, alts: [] }); };
  add('Music/周杰伦 - 晴天 (Live).flac');
  add('Music/周杰伦 - 晴天.ncm');
  add('Music/周杰伦 - 晴天.mp3');
  add('Music/周杰伦/晴天.flac');
  add('Music/周杰伦/晴天.flac');   // 同一个文件再来一次：不重复
  const top = LOCAL.get(1);
  assert.equal(top.path, 'Music/周杰伦/晴天.flac');
  assert.deepEqual(top.alts.map(a => a.path), ['Music/周杰伦 - 晴天.mp3', 'Music/周杰伦 - 晴天.ncm', 'Music/周杰伦 - 晴天 (Live).flac']);
  assert.ok(top.alts.every(a => a.alts.length === 0));
});

test('folderTitle：去掉曲目号、歌手名、英文译名，保留版本说明', () => {
  assert.equal(folderTitle('01. 爱很简单', '陶喆'), '爱很简单');
  assert.equal(folderTitle('陶喆 - 普通朋友', '陶喆'), '普通朋友');
  assert.equal(folderTitle('普通朋友 - 陶喆', '陶喆'), '普通朋友');
  assert.equal(folderTitle('张震岳 - 01 我会想念你', '张震岳'), '我会想念你');
  assert.equal(folderTitle('梁静茹-以你的名字呼喊我', '梁静茹'), '以你的名字呼喊我');
  assert.equal(folderTitle('谁的奥斯卡 Whose Oscar', '某某'), '谁的奥斯卡');
  assert.equal(folderTitle('小镇姑娘 (Live)', '陶喆'), '小镇姑娘 (Live)');
  assert.equal(folderTitle('黑色柳丁 (Black Tangerine)', '陶喆'), '黑色柳丁');
  assert.equal(folderTitle('07 飞机场的10_30', '陶喆'), '飞机场的10:30');
  assert.equal(folderTitle('邓紫棋 - 泡沫', 'G.E.M.邓紫棋'), '泡沫');
});

test('albumOf：从文件夹名里取专辑名和年份', () => {
  assert.deepEqual(albumOf('2003-乐之路', '陶喆'), { al: '乐之路', year: 2003 });
  assert.deepEqual(albumOf('陶喆 乐之路', '陶喆'), { al: '乐之路', year: null });
  assert.deepEqual(albumOf('王力宏 二十周年唯一精选(Hi-Res)', '王力宏'), { al: '二十周年唯一精选', year: null });
  assert.deepEqual(albumOf('18…', '某某'), { al: '18', year: null });
  assert.equal(albumOf('第二人生（明日版）', '五月天').al, albumOf('第二人生 (明日版)', '五月天').al);
});

test('folderArtistName：优先用已经认识的歌手名，否则从文件夹名里取', () => {
  assert.equal(folderArtistName('G.E.M. 邓紫棋', ['G.E.M.邓紫棋', '邓紫']), 'G.E.M.邓紫棋');
  assert.equal(folderArtistName('よねづ けんし(米津玄師)'), '米津玄師');
  assert.equal(folderArtistName('隔壁老樊 我曾'), '隔壁老樊');
  assert.equal(folderArtistName('南征北战NZBZ'), '南征北战');
  assert.equal(folderArtistName('焦迈奇 我的名字(Hi-Res)'), '焦迈奇');
  assert.equal(folderArtistName('Coldplay'), 'Coldplay');
});

test('scanFolders：一级子文件夹算歌手，封面、小文件夹、通用文件夹、合辑各归各位', () => {
  const files = [
    'Music/陶喆/2003-乐之路/01. a.flac', 'Music/陶喆/2003-乐之路/02. b.flac', 'Music/陶喆/2003-乐之路/03. c.flac',
    'Music/陶喆/2003-乐之路/back.jpg', 'Music/陶喆/2003-乐之路/cover.jpg', 'Music/陶喆/2003-乐之路/notes.txt',
    'Music/小众歌手/only.mp3',
    'Music/Downloads/周杰伦 - 晴天.mp3',
    'Music/华语精选/周杰伦 - 晴天.mp3', 'Music/华语精选/孙燕姿 - 遇见.mp3', 'Music/华语精选/陈奕迅 - 十年.mp3', 'Music/华语精选/王菲 - 红豆.mp3',
    'Music/根目录的歌.mp3', 'Music/App/resource/提示音.mp3',
  ].map(E);
  const r = scanFolders(files);
  assert.deepEqual(r.artistDirs.map(d => [d.dir, d.files.length, d.minor]), [['陶喆', 3, false], ['小众歌手', 1, true]]);
  assert.equal(r.covers.get('Music/陶喆/2003-乐之路').name, 'cover.jpg');
  assert.deepEqual(r.loose.map(f => f.path).sort(), [
    'Music/Downloads/周杰伦 - 晴天.mp3',
    'Music/华语精选/周杰伦 - 晴天.mp3', 'Music/华语精选/孙燕姿 - 遇见.mp3', 'Music/华语精选/王菲 - 红豆.mp3', 'Music/华语精选/陈奕迅 - 十年.mp3',
    'Music/根目录的歌.mp3',
  ].sort());
});

test('scanFolders：歌手文件夹里的文件写成「歌手 - 歌名」也还是歌手文件夹', () => {
  const files = ['周杰伦 - 晴天', '周杰伦 - 七里香', '周杰伦 - 夜曲', '周杰伦,费玉清 - 千里之外'].map(n => E(`Music/周杰伦/${n}.mp3`));
  const r = scanFolders(files);
  assert.deepEqual(r.artistDirs.map(d => d.dir), ['周杰伦']);
  assert.equal(r.loose.length, 0);
});

test('scanFolders：合唱很多的歌手文件夹不会被当成合辑', () => {
  const band = ['好妹妹 - a', '好妹妹、陈粒 - b', '好妹妹、秦昊、张小厚 - c', '好妹妹乐队 - d', '好妹妹 _ 陈粒 _ 粒粒 - e'].map(n => E(`Music/好妹妹乐队/${n}.flac`));
  assert.deepEqual(scanFolders(band).artistDirs.map(d => d.dir), ['好妹妹乐队']);
  // 文件夹名对不上任何歌手，但同一位歌手出现在一半以上的文件里
  const solo = ['刘大拿 - a', '刘大拿,Aioz - b', '刘大拿,刘兆宇,AFMC黑子 - c'].map(n => E(`Music/我常听的/${n}.mp3`));
  assert.deepEqual(scanFolders(solo).artistDirs.map(d => d.dir), ['我常听的']);
  assert.equal(scanFolders(solo).loose.length, 0);
});

test('splitArtists：合唱的歌手拆开', () => {
  assert.deepEqual(splitArtists('周杰伦,费玉清'), ['周杰伦', '费玉清']);
  assert.deepEqual(splitArtists('A-Lin、李佳薇'), ['A-Lin', '李佳薇']);
  assert.deepEqual(splitArtists('Taylor Swift feat. Ed Sheeran'), ['Taylor Swift', 'Ed Sheeran']);
  assert.deepEqual(splitArtists('Simon & Garfunkel'), ['Simon & Garfunkel']);
});

test('flatArtists：散放的文件，重复出现的那一侧是歌手', () => {
  const a = flatArtists(['周杰伦 - 晴天', '周杰伦 - 七里香', '孙燕姿 - 遇见', '周杰伦,费玉清 - 千里之外'].map(n => E(`Music/${n}.mp3`)));
  assert.equal(a.artistFirst, true);
  assert.deepEqual([...a.counts], [['周杰伦', 3], ['孙燕姿', 1], ['费玉清', 1]]);
  assert.deepEqual(a.byPath.get('Music/周杰伦,费玉清 - 千里之外.mp3'), ['周杰伦', '费玉清']);

  const b = flatArtists(['晴天 - 周杰伦', '七里香 - 周杰伦', '遇见 - 孙燕姿'].map(n => E(`Music/${n}.mp3`)));
  assert.equal(b.artistFirst, false);
  assert.deepEqual([...b.counts], [['周杰伦', 2], ['孙燕姿', 1]]);
});

test('flatArtists：歌单里有的歌手名优先，写法不同的统一成歌单里的写法', () => {
  // 每个名字都只出现一次，单看文件名分不出哪边是歌手；歌单里有「李荣浩」，所以右边是歌手
  const r = flatArtists(['模特 - 李榮浩', '遇见 - 孙燕姿'].map(n => E(`Music/${n}.mp3`)), ['李荣浩']);
  assert.equal(r.artistFirst, false);
  assert.deepEqual(r.byPath.get('Music/模特 - 李榮浩.mp3'), ['李荣浩']);
});

test('flatArtists：文件名里没写歌手的归到「未归类」', () => {
  const r = flatArtists(['Music/晴天.mp3', 'Music/01. 遇见.mp3', 'Music/周杰伦 - 夜曲.mp3'].map(E));
  assert.equal(r.counts.get(UNSORTED), 2);
  assert.deepEqual(r.byPath.get('Music/晴天.mp3'), [UNSORTED]);
});

test('createLooseIndex：按歌手名找散放的文件，需要时连带歌手名的文件夹一起找', () => {
  const files = ['Music/周杰伦 - 晴天.mp3', 'Music/孙燕姿 - 遇见.mp3', 'Music/合集/周杰伦精选/01. 夜曲.mp3', 'Music/说明.txt'].map(E);
  const idx = createLooseIndex();
  idx.add(files, flatArtists(files.slice(0, 2)).byPath);
  assert.deepEqual(idx.find('周杰伦', false).map(c => c.f.path), ['Music/周杰伦 - 晴天.mp3']);
  assert.deepEqual(idx.find('周杰伦', true).map(c => c.f.path), ['Music/周杰伦 - 晴天.mp3', 'Music/合集/周杰伦精选/01. 夜曲.mp3']);
  assert.deepEqual(idx.find('王菲', true), []);
});

// ---------- 一位歌手的文件 → 歌 ----------
const cands = (dir, paths) => paths.map(p => ({ f: E(p), art: dir }));
const withDur = (groups, durs) => { for (const copies of groups.values()) copies.forEach(c => { c.dur = durs[c.path] ?? 200; c.fy = null; }); return groups; };

test('groupArtistFiles：同一首歌的几份文件归成一组，专辑名和曲目号从路径里取', () => {
  const g = groupArtistFiles('陶喆', cands('陶喆', [
    'Music/陶喆/2003-乐之路/01. 爱很简单.flac',
    'Music/陶喆/陶喆 精选(Hi-Res)/CD1/05. 爱很简单.mp3',
    'Music/陶喆/2003-乐之路/02. 普通朋友.flac',
    'Music/陶喆/2003-乐之路/02. 普通朋友 (伴奏).flac',
    'Music/陶喆/单曲.mp3',
    'Music/陶喆/resource/x.mp3',
    'Music/陶喆/cover.jpg',
  ]));
  assert.deepEqual([...g.keys()], ['爱很简单', '普通朋友', '单曲']);
  assert.deepEqual(g.get('爱很简单').map(c => [c.al, c.year, c.no, c.ext]), [['乐之路', 2003, 1, 'flac'], ['精选', null, 5, 'mp3']]);
  assert.equal(g.get('单曲')[0].al, '');
});

test('groupArtistFiles：歌单里已经有的歌不重复列', () => {
  const g = groupArtistFiles('陶喆', cands('陶喆', ['Music/陶喆/01. 爱很简单.flac', 'Music/陶喆/02. 普通朋友.flac']), new Set([nz('爱很简单')]));
  assert.deepEqual([...g.keys()], ['普通朋友']);
});

test('buildFolderSongs：用年份最早的专辑，无损的那份当主文件，id 固定', () => {
  const g = withDur(groupArtistFiles('陶喆', cands('陶喆', [
    'Music/陶喆/陶喆 精选/05. 爱很简单.flac',
    'Music/陶喆/1997-陶喆/01. 爱很简单.mp3',
    'Music/陶喆/2003-乐之路/03. 精选里也有.flac',
    'Music/陶喆/陶喆 精选/08. 精选里也有.flac',
  ])), {});
  const { songs, skipped } = buildFolderSongs('陶喆', g);
  assert.equal(skipped, 0);
  const s = songs[0];
  assert.deepEqual(s.meta, { id: hashId('陶喆:爱很简单'), n: '爱很简单', ar: ['陶喆'], al: '陶喆', year: 1997, no: 1, dt: 200000, local: 1 });
  assert.equal(s.local.path, 'Music/陶喆/陶喆 精选/05. 爱很简单.flac');
  assert.deepEqual(s.local.alts.map(a => a.path), ['Music/陶喆/1997-陶喆/01. 爱很简单.mp3']);
  assert.deepEqual(s.coverDirs, ['Music/陶喆/1997-陶喆', 'Music/陶喆/陶喆 精选']);
  assert.equal(songs[1].meta.al, '乐之路');
});

test('buildFolderSongs：曲名一样但时长差 10 秒以上，算另一个版本分开列', () => {
  const g = withDur(groupArtistFiles('陶喆', cands('陶喆', [
    'Music/陶喆/专辑A/01. 小镇姑娘.flac', 'Music/陶喆/专辑B/01. 小镇姑娘.mp3', 'Music/陶喆/专辑C/01. 小镇姑娘.flac',
  ])), { 'Music/陶喆/专辑A/01. 小镇姑娘.flac': 240, 'Music/陶喆/专辑B/01. 小镇姑娘.mp3': 246, 'Music/陶喆/专辑C/01. 小镇姑娘.flac': 301 });
  const { songs } = buildFolderSongs('陶喆', g);
  assert.deepEqual(songs.map(s => [s.meta.n, s.meta.dt, s.meta.id]), [
    ['小镇姑娘', 240000, hashId('陶喆:小镇姑娘')],
    ['小镇姑娘（另一版本 5:01）', 301000, hashId('陶喆:小镇姑娘#301')],
  ]);
  assert.equal(songs[0].local.alts.length, 1);
});

test('buildFolderSongs：只有浏览器放不了的格式、或读不到时长的，不列出来', () => {
  const g = withDur(groupArtistFiles('陶喆', cands('陶喆', ['Music/陶喆/a.ape', 'Music/陶喆/b.dsf', 'Music/陶喆/c.mp3', 'Music/陶喆/d.mp3'])), { 'Music/陶喆/c.mp3': 0 });
  const { songs, skipped } = buildFolderSongs('陶喆', g);
  assert.deepEqual(songs.map(s => s.meta.n), ['d']);
  assert.equal(skipped, 3);
});

test('buildFolderSongs：这次读不到时长时，沿用上次记下的', () => {
  const g = withDur(groupArtistFiles('陶喆', cands('陶喆', ['Music/陶喆/c.mp3'])), { 'Music/陶喆/c.mp3': 0 });
  const old = { [hashId('陶喆:c')]: { dt: 183000, year: 2001 } };
  const { songs } = buildFolderSongs('陶喆', g, old);
  assert.equal(songs[0].meta.dt, 183000);
  assert.equal(songs[0].meta.year, 2001);
});

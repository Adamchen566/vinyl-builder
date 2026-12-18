import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMatcher, mergeLocal, folderTitle, legacyFolderTitle, albumOf, folderArtistName, hasName, scanFolders, flatArtists, splitArtists,
  createLooseIndex, groupArtistFiles, buildFolderSongs, dedupeSongIds, sortIntoArtists, UNSORTED } from '../src/core/library.js';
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

// ---------- 1.1 补的 ----------

test('matcher：歌名自己带「 - 」的也对得上', () => {
  const m = createMatcher([{ id: 1, n: 'Yesterday - Remastered 2009', ar: ['The Beatles'] }, { id: 2, n: 'City of Stars - From La La Land', ar: ['Ryan Gosling', 'Emma Stone'] }]);
  const of = p => m.matchAudio(E(p)).songs.map(s => s.id);
  assert.deepEqual(of('Music/The Beatles - Yesterday - Remastered 2009.mp3'), [1]);
  assert.deepEqual(of('Music/Yesterday - Remastered 2009 - The Beatles.mp3'), [1]);
  assert.deepEqual(of('Music/Ryan Gosling,Emma Stone - City of Stars - From La La Land.mp3'), [2]);
  assert.deepEqual(of('Music/别人 - Yesterday - Remastered 2009.mp3'), []);
});

test('macOS 的「._歌名.mp3」不是音频，哪里都不算', () => {
  assert.equal(M.matchAudio(E('Music/周杰伦/._晴天.mp3')), null);
  assert.equal(scanFolders(['Music/周杰伦/._晴天.mp3', 'Music/周杰伦/晴天.mp3'].map(E)).artistDirs[0].files.length, 1);
  assert.equal(groupArtistFiles('周杰伦', [{ f: E('Music/周杰伦/._晴天.mp3'), art: '周杰伦' }]).size, 0);
});

test('folderTitle：歌名开头、结尾的数字和短字母不再被削掉', () => {
  assert.equal(folderTitle('7 Years', 'Lukas Graham'), '7 Years');
  assert.equal(folderTitle('05. 7 Years', 'Lukas Graham'), '7 Years');
  assert.equal(folderTitle('Lukas Graham - 7 Years', 'Lukas Graham'), '7 Years');
  assert.equal(folderTitle('21 Guns', 'Green Day'), '21 Guns');
  assert.equal(folderTitle('2 Become 1', 'Spice Girls'), '2 Become 1');
  assert.equal(folderTitle('恋爱 ING', '五月天'), '恋爱 ING');
  assert.equal(folderTitle('爱你 3000', '某某'), '爱你 3000');
  assert.equal(folderTitle('12 简单爱', '周杰伦', true), '简单爱', '文件夹里都带曲目号时，12 是曲目号');
  assert.equal(folderTitle('12 简单爱', '周杰伦'), '12 简单爱');
  assert.equal(folderTitle('2-10 认输', '张震岳', true), '认输');
  // 1.0 版的算法原样留着，用来找回旧记录
  assert.equal(legacyFolderTitle('05. 7 Years', 'Lukas Graham'), 'Years');
  assert.equal(legacyFolderTitle('恋爱 ING', '五月天'), '恋爱');
  assert.equal(legacyFolderTitle('01. 爱很简单', '陶喆'), '爱很简单');
});

test('hasName：名字要完整出现才算', () => {
  assert.equal(hasName('Ed Sheeran', 'S.H.E'), false);
  assert.equal(hasName('S.H.E', 'S.H.E'), true);
  assert.equal(hasName('S.H.E 精选', 'she'), true);
  assert.equal(hasName('Sirius', 'IU'), false);
  assert.equal(hasName('王菲菲', '王菲'), false);
  assert.equal(hasName('王菲 精选', '王菲'), true);
  assert.equal(hasName('周杰伦精选', '周杰伦'), true, '歌手名后面直接跟「精选」这类词也算');
  assert.equal(hasName('2003-周杰伦-叶惠美', '周杰伦'), true);
  assert.equal(hasName('Coldplay精选', 'coldplay'), true, '英文挨着中文算隔开了');
  assert.equal(hasName('G.E.M. 邓紫棋', 'G.E.M.邓紫棋'), true);
  assert.equal(hasName('周', '周'), false, '一个字的不认');
});

test('folderArtistName：短名字不会被认进别的歌手的文件夹', () => {
  assert.equal(folderArtistName('Ed Sheeran', ['S.H.E']), 'Ed Sheeran');
  assert.equal(folderArtistName('Sirius', ['IU']), 'Sirius');
  assert.equal(folderArtistName('王菲菲', ['王菲']), '王菲菲');
  assert.equal(folderArtistName('周杰伦 范特西', ['周杰伦']), '周杰伦');
  assert.equal(folderArtistName('S.H.E', ['S.H.E', 'Ed Sheeran']), 'S.H.E');
});

test('createLooseIndex：按文件夹名找的时候，名字也要完整出现', () => {
  const files = ['Music/S.H.E - 中国话.mp3', 'Music/x/Ed Sheeran/01. Eraser.flac', 'Music/x/S.H.E 精选/01. Super Star.mp3'].map(E);
  const idx = createLooseIndex();
  idx.add(files, flatArtists(files.slice(0, 1)).byPath);
  assert.deepEqual(idx.find('S.H.E', true).map(c => c.f.path), ['Music/S.H.E - 中国话.mp3', 'Music/x/S.H.E 精选/01. Super Star.mp3']);
});

test('flatArtists：上次猜出来的歌手名只统一写法，不影响判断顺序', () => {
  const files = ['Music/晴天 - jay chou.mp3', 'Music/夜曲 - jay chou.mp3', 'Music/遇见 - 孙燕姿.mp3'].map(E);
  // 上次猜反了，把歌名当成了歌手；这次不能跟着错
  const r = flatArtists(files, [], ['晴天', '夜曲', '遇见', 'Jay Chou']);
  assert.equal(r.artistFirst, false);
  assert.deepEqual(r.byPath.get('Music/晴天 - jay chou.mp3'), ['Jay Chou'], '写法照上次的统一');
  // 确定是歌手的名字才参与判断
  assert.equal(flatArtists(['Music/晴天 - 周杰伦.mp3', 'Music/遇见 - 孙燕姿.mp3'].map(E), ['孙燕姿']).artistFirst, false);
});

test('sortIntoArtists：歌手文件夹和散放的文件各归各位', () => {
  const files = ['Music/G.E.M. 邓紫棋/01. 泡沫.mp3', 'Music/G.E.M. 邓紫棋/02. 光年之外.mp3', 'Music/G.E.M. 邓紫棋/03. 句号.mp3', 'Music/小歌手/孤曲.mp3',
    'Music/孙燕姿 - 遇见.mp3', 'Music/没写歌手.mp3', 'Music/G.E.M. 邓紫棋/cover.jpg'].map(E);
  const r = sortIntoArtists(files, ['G.E.M.邓紫棋']);
  assert.deepEqual([...r.dirArtists.keys()], ['G.E.M.邓紫棋', '小歌手'], '文件夹名统一成歌单里的写法');
  assert.deepEqual(r.major, ['G.E.M.邓紫棋']);
  assert.deepEqual([...r.flat.counts.keys()], ['孙燕姿', UNSORTED]);
  assert.equal(r.covers.size, 1);
});

test('groupArtistFiles：文件夹里大多带曲目号才把开头的数字当曲目号', () => {
  const album = groupArtistFiles('Green Day', cands('Green Day', ['Music/Green Day/专辑/01 Song A.mp3', 'Music/Green Day/专辑/02 Song B.mp3', 'Music/Green Day/专辑/12 Song C.mp3']));
  assert.deepEqual([...album.values()].map(c => c[0].title), ['Song A', 'Song B', 'Song C']);
  const singles = groupArtistFiles('Green Day', cands('Green Day', ['Music/Green Day/21 Guns.mp3', 'Music/Green Day/Holiday.mp3', 'Music/Green Day/Basket Case.mp3']));
  assert.deepEqual([...singles.values()].map(c => c[0].title), ['21 Guns', 'Holiday', 'Basket Case']);
  assert.equal(singles.get(nz('21 Guns'))[0].legacyKey, nz('Guns'), '记下 1.0 版会算出的曲名');
  assert.equal(album.get(nz('Song A'))[0].legacyKey, null);
});

test('groupArtistFiles：歌单里已经有的歌，文件交给调用的人去挂', () => {
  const hits = new Map();
  const g = groupArtistFiles('陶喆', cands('陶喆', ['Music/陶喆/2005-太平盛世/03. 谁的奥斯卡 Whose Oscar.flac', 'Music/陶喆/陶喆-爱很简单.mp3', 'Music/陶喆/02. 普通朋友.ape']),
    new Set([nz('谁的奥斯卡'), nz('爱很简单')]), hits);
  assert.deepEqual([...g.keys()], ['普通朋友']);
  assert.deepEqual([...hits.keys()], ['谁的奥斯卡', '爱很简单']);
  assert.deepEqual(hits.get('谁的奥斯卡').map(c => [c.path, c.ext, c.playable]), [['Music/陶喆/2005-太平盛世/03. 谁的奥斯卡 Whose Oscar.flac', 'flac', true]]);
});

test('groupArtistFiles：第二张碟的歌排在第一张后面', () => {
  const g = groupArtistFiles('陶喆', cands('陶喆', ['Music/陶喆/精选/CD1/01. a.mp3', 'Music/陶喆/精选/CD2/01. b.mp3', 'Music/陶喆/精选/Disc 3/02. c.mp3',
    'Music/陶喆/正传/1-02 d.mp3', 'Music/陶喆/正传/2-02 e.mp3']));
  assert.deepEqual([...g.values()].map(c => [c[0].title, c[0].no, c[0].al]), [['a', 1, '精选'], ['b', 1001, '精选'], ['c', 2002, '精选'], ['d', 2, '正传'], ['e', 1002, '正传']]);
});

test('buildFolderSongs：文件按什么顺序读进来，结果都一样', () => {
  const paths = ['Music/陶喆/专辑B/01. 小镇姑娘.flac', 'Music/陶喆/专辑A/01. 小镇姑娘.flac', 'Music/陶喆/专辑C/01. 小镇姑娘.flac'];
  const durs = { [paths[0]]: 301, [paths[1]]: 240, [paths[2]]: 241 };
  const run = order => buildFolderSongs('陶喆', withDur(groupArtistFiles('陶喆', cands('陶喆', order)), durs)).songs.map(s => [s.meta.id, s.meta.n, s.local.path]);
  const expect = [[hashId('陶喆:小镇姑娘'), '小镇姑娘', paths[1]], [hashId('陶喆:小镇姑娘#301'), '小镇姑娘（另一版本 5:01）', paths[0]]];
  assert.deepEqual(run(paths), expect);
  assert.deepEqual(run(paths.slice().reverse()), expect);
  assert.deepEqual(run([paths[2], paths[0], paths[1]]), expect);
});

test('buildFolderSongs：「另一版本」读出来的时长差一点点，还是原来的 id', () => {
  const paths = ['Music/陶喆/专辑A/01. 小镇姑娘.flac', 'Music/陶喆/专辑B/01. 小镇姑娘.flac'];
  const old = { [hashId('陶喆:小镇姑娘#300')]: { id: hashId('陶喆:小镇姑娘#300'), dt: 300470, local: 1 } };
  const g = withDur(groupArtistFiles('陶喆', cands('陶喆', paths)), { [paths[0]]: 240, [paths[1]]: 300.5 });
  assert.equal(buildFolderSongs('陶喆', g, old).songs[1].meta.id, hashId('陶喆:小镇姑娘#300'));
  const g2 = withDur(groupArtistFiles('陶喆', cands('陶喆', paths)), { [paths[0]]: 240, [paths[1]]: 300.5 });
  assert.equal(buildFolderSongs('陶喆', g2, {}).songs[1].meta.id, hashId('陶喆:小镇姑娘#301'), '没有旧记录时按现在的时长算');
});

test('buildFolderSongs：曲名和 1.0 版不一样的歌，带上当时的 id', () => {
  const g = withDur(groupArtistFiles('Green Day', cands('Green Day', ['Music/Green Day/21 Guns.mp3', 'Music/Green Day/Holiday.mp3', 'Music/Green Day/c.mp3'])), {});
  const { songs } = buildFolderSongs('Green Day', g);
  assert.deepEqual(songs.map(s => [s.meta.n, s.legacyIds]), [['21 Guns', [hashId('greenday:guns')]], ['Holiday', []], ['c', []]]);
  assert.equal(songs[0].sig, 'greenday:21guns');
});

test('buildFolderSongs：没列出来的歌里，读不到时长的单独数', () => {
  const g = withDur(groupArtistFiles('陶喆', cands('陶喆', ['Music/陶喆/a.ape', 'Music/陶喆/b.dsf', 'Music/陶喆/c.mp3', 'Music/陶喆/d.mp3'])), { 'Music/陶喆/c.mp3': 0 });
  const r = buildFolderSongs('陶喆', g);
  assert.equal(r.skipped, 3);
  assert.equal(r.unreadable, 1);
});

test('dedupeSongIds：两首不同的歌撞了 id，错开；结果和顺序无关', () => {
  const mk = (id, sig) => ({ meta: { id }, sig });
  const a = [mk(-5, 'a:歌一'), mk(-5, 'b:歌二'), mk(-6, 'c:歌三'), mk(-9, 'd:歌四')];
  assert.equal(dedupeSongIds(a, new Set([-9])), 2);
  assert.equal(a[0].meta.id, -5, '排在前面的保留原来的 id');
  assert.notEqual(a[1].meta.id, -5);
  assert.equal(a[2].meta.id, -6);
  assert.notEqual(a[3].meta.id, -9, '歌单里的歌占着的 id 要让开');
  assert.equal(new Set(a.map(x => x.meta.id)).size, 4);
  const b = [mk(-6, 'c:歌三'), mk(-5, 'b:歌二'), mk(-9, 'd:歌四'), mk(-5, 'a:歌一')];
  dedupeSongIds(b, new Set([-9]));
  assert.deepEqual(b.map(x => x.meta.id), [a[2].meta.id, a[1].meta.id, a[3].meta.id, a[0].meta.id]);
});

test('hasName：名字后面紧跟「音乐」「合辑」、年份、hires 这些也算', () => {
  assert.equal(hasName('张学友音乐', '张学友'), true);
  assert.equal(hasName('陈奕迅合辑', '陈奕迅'), true);
  assert.equal(hasName('TaylorSwift1989', 'Taylor Swift'), true);
  assert.equal(hasName('ColdplayHires', 'Coldplay'), true);
  assert.equal(hasName('Maroon5', 'Maroon'), false);
  assert.equal(hasName('blink19822', 'blink'), false);
  assert.equal(hasName('王菲菲', '王菲'), false);
  assert.equal(folderArtistName('张学友音乐', ['张学友']), '张学友');
});

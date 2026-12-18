import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nz, stripNo, stripNoStrong, stripTrackNo, hasNo, stripJunk, stripVer, splitDash, hashId, fmt, esc } from '../src/core/text.js';

test('nz：全半角、大小写、空格标点、繁简都抹平', () => {
  assert.equal(nz('  Hello,  World! '), 'helloworld');
  assert.equal(nz('ＡＢＣ１２３'), 'abc123');
  assert.equal(nz('李榮浩'), nz('李荣浩'));
  assert.equal(nz('G.E.M. 邓紫棋'), 'gem邓紫棋');
  assert.equal(nz('愛與誠'), '爱与诚');
  assert.equal(nz('飞机场的10:30'), nz('飞机场的10_30'));
});

test('stripNo：去掉各种写法的曲目号', () => {
  assert.equal(stripNo('08. 晴天'), '晴天');
  assert.equal(stripNo('07_爱在西元前'), '爱在西元前');
  assert.equal(stripNo('03.发如雪'), '发如雪');
  assert.equal(stripNo('09 - 龙卷风'), '龙卷风');
  assert.equal(stripNo('[2]04_夜曲'), '夜曲');
  assert.equal(stripNo('12 简单爱'), '简单爱');
});

test('stripNo：歌名本身以数字开头时不误伤', () => {
  assert.equal(stripNo('1234'), '1234');
  assert.equal(stripNo('2002年的第一场雪'), '2002年的第一场雪');
  assert.equal(stripNo('晴天'), '晴天');
});

test('stripJunk：去掉下载站加的尾巴', () => {
  assert.equal(stripJunk('晴天-1ad1690e72fc'), '晴天');
  assert.equal(stripJunk('晴天_hires'), '晴天');
  assert.equal(stripJunk('晴天 (Hi-Res)'), '晴天');
  assert.equal(stripJunk('晴天'), '晴天');
});

test('stripVer：去掉括号里的版本说明和结尾的 live', () => {
  assert.equal(stripVer('晴天 (Live)'), '晴天');
  assert.equal(stripVer('富士山下（粤语版）'), '富士山下');
  assert.equal(stripVer('小情歌 live'), '小情歌');
});

test('splitDash：连字符至少一侧有空格才算分隔', () => {
  assert.deepEqual(splitDash('周杰伦 - 晴天'), ['周杰伦', '晴天']);
  assert.deepEqual(splitDash('周杰伦- 晴天'), ['周杰伦', '晴天']);
  assert.deepEqual(splitDash('A-Lin'), ['A-Lin']);
  assert.deepEqual(splitDash('A-Lin - 给我一个理由忘记'), ['A-Lin', '给我一个理由忘记']);
});

test('hashId：结果固定不变（已有用户的评分和唱片都按这个 id 存）', () => {
  // 这几个值一旦变了，老用户本地文件夹里的歌就对不上以前的记录了
  assert.equal(hashId('陶喆:爱很简单'), -117616596);
  assert.equal(hashId('a'), -1826002221);
  assert.equal(hashId(''), -166136262);
  assert.ok(hashId('任意内容') < 0);
  assert.equal(hashId('同一段文字'), hashId('同一段文字'));
  assert.notEqual(hashId('周杰伦:晴天'), hashId('周杰伦:晴天#269'));
});

test('fmt：秒变成 分:秒', () => {
  assert.equal(fmt(0), '0:00');
  assert.equal(fmt(59.4), '0:59');
  assert.equal(fmt(60), '1:00');
  assert.equal(fmt(272), '4:32');
  assert.equal(fmt(1200), '20:00');
  assert.equal(fmt(-5), '0:00');
});

test('esc：HTML 转义', () => {
  assert.equal(esc(`<b a="1">Tom & 'Jerry'</b>`), '&lt;b a=&quot;1&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/b&gt;');
});

test('stripNoStrong：只去掉肯定是曲目号的写法', () => {
  assert.equal(stripNoStrong('08. 晴天'), '晴天');
  assert.equal(stripNoStrong('07 爱在西元前'), '爱在西元前');
  assert.equal(stripNoStrong('[2]04_夜曲'), '夜曲');
  assert.equal(stripNoStrong('7 Years'), '7 Years');
  assert.equal(stripNoStrong('21 Guns'), '21 Guns');
  assert.equal(stripNoStrong('99 Luftballons'), '99 Luftballons');
});

test('stripTrackNo：文件夹里都带曲目号时才去掉「12 」，碟号加曲目号一起去掉', () => {
  assert.equal(stripTrackNo('12 简单爱', true), '简单爱');
  assert.equal(stripTrackNo('12 简单爱', false), '12 简单爱');
  assert.equal(stripTrackNo('1-01 我会想念你', true), '我会想念你');
  assert.equal(stripTrackNo('2-10 认输', true), '认输');
  assert.equal(stripTrackNo('1-01 我会想念你', false), '我会想念你');
  assert.equal(stripTrackNo('09 - 龙卷风', false), '龙卷风');
  assert.ok(hasNo('12 简单爱') && hasNo('03.发如雪') && !hasNo('2002年的第一场雪') && !hasNo('晴天'));
});

test('stripJunk：名字很长也不会卡住', () => {
  const t = Date.now();
  assert.equal(stripJunk('a' + ' '.repeat(100000) + 'b'), 'a' + ' '.repeat(100000) + 'b');
  assert.equal(stripJunk('歌名 _-_ hi-res'), '歌名');
  assert.ok(Date.now() - t < 500);
});

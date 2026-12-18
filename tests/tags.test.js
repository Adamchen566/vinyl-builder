import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flacInfo, flacLyrics, id3Lyrics, mp4Lyrics, decodeText } from '../src/core/tags.js';

// 测试用的文件都是在这里按格式一个字节一个字节拼出来的，不依赖任何真的音频文件
const enc = new TextEncoder();
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const u32be = n => Uint8Array.of(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const u32le = n => Uint8Array.of(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24);
const ascii = s => Uint8Array.from(s, c => c.charCodeAt(0));
const file = bytes => new Blob([bytes]);

// FLAC：元数据块 = 1 字节（最高位 = 是不是最后一块，低 7 位 = 类型）+ 3 字节长度 + 内容
const flacBlock = (type, body, last) => cat(Uint8Array.of((last ? 0x80 : 0) | type, (body.length >> 16) & 255, (body.length >> 8) & 255, body.length & 255), body);
function streamInfo(sampleRate, totalSamples) {
  const d = new Uint8Array(34);
  d[10] = sampleRate >> 12; d[11] = (sampleRate >> 4) & 255;
  d[12] = ((sampleRate & 15) << 4) | (1 << 1);                // 2 声道
  d[13] = (15 << 4) | Math.floor(totalSamples / 2 ** 32);      // 16 位
  d.set(u32be(totalSamples >>> 0), 14);
  return d;
}
function vorbis(comments) {
  const vendor = enc.encode('test');
  const items = comments.map(c => { const b = enc.encode(c); return cat(u32le(b.length), b); });
  return cat(u32le(vendor.length), vendor, u32le(items.length), ...items);
}
const flac = (blocks, prefix = new Uint8Array(0)) => cat(prefix, ascii('fLaC'), ...blocks.map((b, i) => flacBlock(b[0], b[1], i === blocks.length - 1)), new Uint8Array(64));

test('flacInfo：从文件头读时长和年份', async () => {
  const f = file(flac([[0, streamInfo(44100, 44100 * 272)], [4, vorbis(['TITLE=晴天', 'DATE=2003-07-31', 'ARTIST=某人'])]]));
  assert.deepEqual(await flacInfo(f), { dur: 272, year: 2003 });
});

test('flacInfo：采样数超过 32 位也算得对（高采样率的长曲目）', async () => {
  const total = 192000 * 30000;   // 5.76e9 > 2^32
  const f = file(flac([[0, streamInfo(192000, total)]]));
  assert.deepEqual(await flacInfo(f), { dur: 30000, year: null });
});

test('flacInfo：不是 FLAC 返回 null', async () => {
  assert.equal(await flacInfo(file(ascii('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000not flac'))), null);
});

test('flacLyrics：读 LYRICS 标签，键名不分大小写', async () => {
  const lrc = '[00:01.00]第一句\n[00:05.00]第二句';
  const f = file(flac([[0, streamInfo(44100, 44100)], [1, new Uint8Array(16)], [4, vorbis(['title=x', 'Lyrics=' + lrc])]]));
  assert.equal(await flacLyrics(f), lrc);
});

test('flacLyrics：前面带 ID3 标签的 FLAC 也能读；没有歌词返回 null', async () => {
  const id3 = cat(ascii('ID3'), Uint8Array.of(3, 0, 0, 0, 0, 0, 20), new Uint8Array(20));
  const f = file(flac([[0, streamInfo(44100, 44100)], [4, vorbis(['UNSYNCEDLYRICS=歌词在这里'])]], id3));
  assert.equal(await flacLyrics(f), '歌词在这里');
  assert.equal(await flacLyrics(file(flac([[0, streamInfo(44100, 44100)], [4, vorbis(['TITLE=x', 'LYRICS=  '])]]))), null);
});

// ID3v2：帧 = 4 字节 id + 4 字节长度（v2.4 是 7 位一组的）+ 2 字节标志 + 内容
const syncsafe = n => Uint8Array.of((n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127);
function id3(ver, frames) {
  const body = cat(...frames.map(([id, data]) => cat(ascii(id), ver === 4 ? syncsafe(data.length) : u32be(data.length), Uint8Array.of(0, 0), data)));
  return cat(ascii('ID3'), Uint8Array.of(ver, 0, 0), syncsafe(body.length + 32), body, new Uint8Array(32), new Uint8Array(100));
}
const utf16le = s => { const b = new Uint8Array(s.length * 2); for (let i = 0; i < s.length; i++) { b[i * 2] = s.charCodeAt(i) & 255; b[i * 2 + 1] = s.charCodeAt(i) >> 8; } return b; };

test('id3Lyrics：USLT 帧，UTF-8（ID3v2.4）', async () => {
  const uslt = cat(Uint8Array.of(3), ascii('chi'), Uint8Array.of(0), enc.encode('[00:01.00]你好'));
  const f = file(id3(4, [['TIT2', cat(Uint8Array.of(3), enc.encode('歌名'))], ['USLT', uslt]]));
  assert.equal(await id3Lyrics(f), '[00:01.00]你好');
});

test('id3Lyrics：USLT 帧，UTF-16 带 BOM（ID3v2.3，最常见的写法）', async () => {
  const bom = Uint8Array.of(0xFF, 0xFE);
  const uslt = cat(Uint8Array.of(1), ascii('eng'), bom, Uint8Array.of(0, 0), bom, utf16le('歌词 lyrics'));
  assert.equal(await id3Lyrics(file(id3(3, [['USLT', uslt]]))), '歌词 lyrics');
});

test('id3Lyrics：帧比较大时长度也读得对；没有 USLT 或不是 ID3 返回 null', async () => {
  const long = '啦'.repeat(400);   // 1200 字节，v2.4 的 7 位长度要跨字节
  const uslt = cat(Uint8Array.of(3), ascii('chi'), Uint8Array.of(0), enc.encode(long));
  assert.equal(await id3Lyrics(file(id3(4, [['USLT', uslt]]))), long);
  assert.equal(await id3Lyrics(file(id3(3, [['TIT2', cat(Uint8Array.of(3), enc.encode('x'))]]))), null);
  assert.equal(await id3Lyrics(file(ascii('RIFF....WAVE'))), null);
});

test('id3Lyrics：没有 USLT 时，认 TXXX 自定义帧里的 lyrics；两个都有时用 USLT', async () => {
  const txxx = (desc, text) => cat(Uint8Array.of(3), enc.encode(desc), Uint8Array.of(0), enc.encode(text), Uint8Array.of(0));
  assert.equal(await id3Lyrics(file(id3(4, [['TXXX', txxx('replaygain_track_gain', '-6 dB')], ['TXXX', txxx('lyrics-chi', '[00:01.00]你好')]]))), '[00:01.00]你好');
  assert.equal(await id3Lyrics(file(id3(4, [['TXXX', txxx('LYRICS', '自定义帧')], ['USLT', cat(Uint8Array.of(3), ascii('chi'), Uint8Array.of(0), enc.encode('标准帧'))]]))), '标准帧');
  assert.equal(await id3Lyrics(file(id3(4, [['TXXX', txxx('comment', '不是歌词')]]))), null);
});

// MP4：box = 4 字节长度 + 4 字节类型 + 内容
const box = (type, ...kids) => { const body = cat(...kids); return cat(u32be(body.length + 8), type === '©lyr' ? Uint8Array.of(0xA9, 0x6C, 0x79, 0x72) : ascii(type), body); };

test('mp4Lyrics：moov/udta/meta/ilst/©lyr 里的歌词', async () => {
  const lyr = box('©lyr', box('data', u32be(1), u32be(0), enc.encode('第一句\n第二句')));
  const nam = box('©nam'.replace('©', 'x'), box('data', u32be(1), u32be(0), enc.encode('歌名')));
  const moov = box('moov', box('mvhd', new Uint8Array(20)), box('udta', box('meta', u32be(0), box('hdlr', new Uint8Array(12)), box('ilst', nam, lyr))));
  const f = file(cat(box('ftyp', ascii('M4A '), new Uint8Array(8)), box('free', new Uint8Array(10)), moov, box('mdat', new Uint8Array(50))));
  assert.equal(await mp4Lyrics(f), '第一句\n第二句');
});

test('mp4Lyrics：没有歌词返回 null', async () => {
  const moov = box('moov', box('udta', box('meta', u32be(0), box('ilst'))));
  assert.equal(await mp4Lyrics(file(cat(box('ftyp', new Uint8Array(8)), moov))), null);
  assert.equal(await mp4Lyrics(file(cat(box('ftyp', new Uint8Array(8)), box('mdat', new Uint8Array(8))))), null);
});

test('decodeText：UTF-8、带 BOM 的 UTF-8 / UTF-16、GBK 都认', () => {
  assert.equal(decodeText(enc.encode('[00:01.00]晴天')), '[00:01.00]晴天');
  assert.equal(decodeText(cat(Uint8Array.of(0xEF, 0xBB, 0xBF), enc.encode('晴天'))), '晴天');
  assert.equal(decodeText(cat(Uint8Array.of(0xFF, 0xFE), utf16le('晴天'))), '晴天');
  assert.equal(decodeText(Uint8Array.of(0xFE, 0xFF, 0x66, 0x74, 0x59, 0x29)), '晴天');
  assert.equal(decodeText(Uint8Array.of(0xC7, 0xE7, 0xCC, 0xEC)), '晴天');   // GBK
});

// ---------- 1.1 补的 ----------

test('id3Lyrics：声明成 Latin-1、实际是 GBK 的中文歌词', async () => {
  const gbk = Uint8Array.of(0x5B, 0x30, 0x30, 0x3A, 0x30, 0x31, 0x5D, 0xC7, 0xE7, 0xCC, 0xEC);   // [00:01]晴天
  assert.equal(await id3Lyrics(file(id3(3, [['USLT', cat(Uint8Array.of(0), ascii('chi'), Uint8Array.of(0), gbk)]]))), '[00:01]晴天');
  // 真的是西文的不动
  const latin = Uint8Array.from('Voilà la chanson du café, la la la', c => c.charCodeAt(0));
  assert.equal(await id3Lyrics(file(id3(3, [['USLT', cat(Uint8Array.of(0), ascii('fra'), Uint8Array.of(0), latin)]]))), 'Voilà la chanson du café, la la la');
});

test('id3Lyrics：ID3v2.2 的 ULT 帧', async () => {
  const body = cat(Uint8Array.of(0), ascii('eng'), Uint8Array.of(0), ascii('old itunes lyrics'));
  const frame = cat(ascii('ULT'), Uint8Array.of(0, 0, body.length), body);
  const tag = cat(ascii('ID3'), Uint8Array.of(2, 0, 0, 0, 0, 0, frame.length), frame);
  assert.equal(await id3Lyrics(file(tag)), 'old itunes lyrics');
});

test('写坏的、被截断的文件：读不到就返回空，不抛错', async () => {
  const cut = flac([[0, streamInfo(44100, 441000)], [4, vorbis(['DATE=2019', 'LYRICS=歌词'])]]).subarray(0, 60);
  assert.equal((await flacInfo(file(cut))).dur, 10);
  assert.equal(await flacLyrics(file(cut)), null);
  const liar = flac([[0, streamInfo(44100, 441000)], [4, cat(u32le(4), ascii('test'), u32le(9999), u32le(50))]]);   // 说有 9999 条注释，其实没有
  assert.equal((await flacInfo(file(liar))).dur, 10);
  assert.equal(await flacLyrics(file(liar)), null);
  assert.equal(await flacInfo(file(new Uint8Array(0))), null);
  assert.equal(await id3Lyrics(file(new Uint8Array(0))), null);
  assert.equal(await mp4Lyrics(file(new Uint8Array(0))), null);
});

// 示例数据：歌手、专辑、歌名都是虚构的，只用来把流程走一遍。
import { normalizePlaylist } from './importers.js';

const A1 = '雾港三重奏', A2 = '纸飞机邮局', A3 = '七楼天台';
const song = (artist, album, year, title, duration) => ({ title, artists: [artist], album, year, duration });
const RAW = {
  name: '示例歌单',
  songs: [
    song(A1, '晚班地铁', 2022, '晚班地铁', '4:12'),
    song(A1, '晚班地铁', 2022, '便利店的灯', '3:48'),
    song(A1, '晚班地铁', 2022, '雨停在第三站', '4:31'),
    song(A1, '晚班地铁', 2022, '借你一把伞', '3:22'),
    song(A1, '晚班地铁', 2022, '周三下午', '3:05'),
    song(A1, '潮汐表', 2019, '潮汐表', '5:03'),
    song(A1, '潮汐表', 2019, '码头没有信号', '4:47'),
    song(A1, '潮汐表', 2019, '旧磁带', '4:18'),
    song(A1, '潮汐表', 2019, '灯塔值班员', '5:26'),
    song(A1, '潮汐表', 2019, '末班轮渡', '3:57'),
    song(A2, '邮戳', 2023, '邮戳', '4:02'),
    song(A2, '邮戳', 2023, '楼下的猫', '2:58'),
    song(A2, '邮戳', 2023, '慢件', '3:33'),
    song(A2, '邮戳', 2023, '请查收', '3:09'),
    song(A2, '寄不出的明信片', 2020, '寄不出的明信片', '3:41'),
    song(A2, '寄不出的明信片', 2020, '第十一封信', '3:16'),
    song(A2, '寄不出的明信片', 2020, '夏天的回执', '4:25'),
    song(A2, '寄不出的明信片', 2020, '地址不详', '4:44'),
    song(A3, '晾衣绳', 2021, '晾衣绳', '3:27'),
    song(A3, '晾衣绳', 2021, '天线', '4:08'),
    song(A3, '晾衣绳', 2021, '隔壁在装修', '2:49'),
    song(A3, '晾衣绳', 2021, '晚风借过', '3:52'),
    song(A3, '晾衣绳', 2021, '水塔', '4:36'),
    song(A3, '晾衣绳', 2021, '楼顶电影院', '5:11'),
    song(A3, '晾衣绳', 2021, '一格信号', '3:18'),
  ],
};
// 第一位歌手预先“听完”并打好分的歌：载入示例后可以直接试装盘
const RATED = { 晚班地铁: 5, 便利店的灯: 4, 雨停在第三站: 5, 借你一把伞: 3, 潮汐表: 5, 码头没有信号: 4, 旧磁带: 2, 灯塔值班员: 4 };

/** 示例歌单（带 demo 标记）。 */
export function demoPlaylist() {
  const { playlist } = normalizePlaylist(RAW);
  playlist.demo = true;
  return playlist;
}

/** 示例的听歌记录和评分：{ current, listened, rating }。 */
export function demoState(playlist) {
  const listened = {}, rating = {};
  playlist.songs.forEach(s => {
    if (s.ar[0] !== A1 || !RATED[s.n]) return;
    listened[s.id] = { sec: s.dt / 1000, done: true };
    rating[s.id] = RATED[s.n];
  });
  return { current: A1, listened, rating };
}

/**
 * 合成一段很轻的提示音（WAV）：示例歌曲没有真的音频，用它来演示播放、进度和“听完”。
 * 同一个 seed 每次生成的旋律一样。
 */
export function demoTone(seconds, seed = 1) {
  const rate = 11025, n = Math.max(1, Math.round(seconds * rate));
  const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  let s = (Math.abs(seed) >>> 0) || 1;
  const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const scale = [0, 2, 4, 7, 9, 12, 14, 16], step = Math.round(rate * 0.6);
  let f = 220, ph = 0;
  for (let i = 0; i < n; i++) {
    const k = i % step;
    if (k === 0) f = 220 * Math.pow(2, scale[Math.floor(rnd() * scale.length)] / 12);
    ph += 2 * Math.PI * f / rate;
    const env = Math.exp(-3 * k / step) * Math.min(1, k / 60);
    v.setInt16(44 + i * 2, Math.round(Math.sin(ph) * env * 0.16 * 32767), true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

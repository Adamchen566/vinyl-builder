// 装盘：算每面时长、决定一首歌放哪一面、按评分自动装盘、生成发给商家的歌单文字。
import { fmt } from './text.js';

/** 一面的总时长（秒）：各首时长相加，再加上歌与歌之间的空隙。durs 是每首的秒数。 */
export function sideTime(durs, gap) {
  if (!durs.length) return 0;
  return durs.reduce((t, d) => t + d, 0) + gap * (durs.length - 1);
}

/**
 * 新加一首 d 秒的歌放哪一面。now = { A: [每首秒数], B: [...] }。
 * 两面都放得下 → 放较短的一面；都放不下 → 仍放较短的一面，overflow 为 true。
 * sides 为 1（比如 CD）时只用 A 面。
 */
export function chooseSide(now, d, { limit, gap, sides = 2 }) {
  const need = list => sideTime(list, gap) + d + (list.length ? gap : 0);
  if (sides === 1) return { side: 'A', overflow: need(now.A) > limit };
  const fitA = need(now.A) <= limit, fitB = need(now.B) <= limit;
  const shorter = sideTime(now.A, gap) <= sideTime(now.B, gap) ? 'A' : 'B';
  if (fitA && fitB) return { side: shorter, overflow: false };
  if (fitA) return { side: 'A', overflow: false };
  if (fitB) return { side: 'B', overflow: false };
  return { side: shorter, overflow: true };
}

/**
 * 按评分自动装盘。songs: [{ id, dur（秒）, rating }]，数组顺序就是评分相同时的先后。
 * 评分高的先放；每首放进当前较短的一面，放不下换另一面，都放不下就跳过。
 * 返回 { A: [id], B: [id], skipped: [id] }。
 */
export function autoPack(songs, { limit, gap, sides = 2 }) {
  const order = songs.map((s, i) => ({ s, i })).sort((x, y) => ((y.s.rating || 0) - (x.s.rating || 0)) || (x.i - y.i));
  const ids = { A: [], B: [] }, durs = { A: [], B: [] }, skipped = [];
  const need = (k, d) => sideTime(durs[k], gap) + d + (durs[k].length ? gap : 0);
  order.forEach(({ s }) => {
    const first = sides === 1 || sideTime(durs.A, gap) <= sideTime(durs.B, gap) ? 'A' : 'B', second = first === 'A' ? 'B' : 'A';
    const side = need(first, s.dur) <= limit ? first : sides > 1 && need(second, s.dur) <= limit ? second : null;
    if (!side) { skipped.push(s.id); return; }
    ids[side].push(s.id); durs[side].push(s.dur);
  });
  return { A: ids.A, B: ids.B, skipped };
}

/**
 * 发给定制商家的歌单文字。
 * sides: [{ title: 'A 面', prefix: 'A', tracks: [{ n: 歌名, ar: [歌手], al: 专辑或空, dur: 秒 }] }]
 */
export function recordText({ artist, label, gap, sides }) {
  const time = sd => sideTime(sd.tracks.map(s => s.dur), gap);
  const used = sides.filter(sd => sd.tracks.length);
  if (!used.length) return '';
  let t = `【${artist}】${label} · 总时长 ${fmt(used.reduce((x, sd) => x + time(sd), 0))}（歌间 ${gap} 秒）\n`;
  used.forEach(sd => {
    t += `\n${sd.title}（${fmt(time(sd))}）\n`;
    sd.tracks.forEach((s, i) => { t += `  ${sd.prefix}${i + 1}. ${s.n} — ${s.ar.join('/')}${s.al ? '《' + s.al + '》' : ''}（${fmt(s.dur)}）\n`; });
  });
  return t;
}

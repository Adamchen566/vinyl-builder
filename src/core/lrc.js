// LRC 歌词解析。

/**
 * 解析 LRC 文本。
 * 有时间戳 → { synced: true, lines: [{ t: 秒, text, sub }] }，同一时间戳的第二行算翻译（sub）。
 * 没有时间戳 → { synced: false, lines: [{ t: null, text, sub: '' }] }。
 */
// 正常的歌词只有几十行、几 KB。这些上限挡的是坏文件：一行里塞几万个时间戳，会把页面拖死
const MAX_TEXT = 512 * 1024, MAX_ROWS = 5000, MAX_STAMPS = 40, MAX_LINE = 400;

export function parseLrc(text) {
  const rows = [], plain = [];
  let offset = 0, anyTs = false;
  String(text).slice(0, MAX_TEXT).replace(/\r\n?/g, '\n').split('\n').forEach(raw => {
    if (rows.length >= MAX_ROWS || plain.length >= MAX_ROWS) return;
    const line = raw.trim(); if (!line) return;
    const off = line.match(/^\[offset:\s*([+-]?\d+)\s*\]$/i);
    if (off) { offset = +off[1] / 1000; return; }
    if (/^\[(ar|ti|al|by|re|ve|length|au|#)\s*:/i.test(line)) return;
    const re = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
    const times = []; let m, last = 0;
    while ((m = re.exec(line)) && m.index === last) {
      const fr = m[3] || '0';
      if (times.length < MAX_STAMPS) times.push(+m[1] * 60 + +m[2] + +fr / Math.pow(10, fr.length));
      last = re.lastIndex;
    }
    const txt = line.slice(last).replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').trim().slice(0, MAX_LINE);
    if (times.length) { anyTs = true; times.forEach(t => rows.push({ t, text: txt })); }
    else plain.push(txt);
  });
  if (!anyTs) return { synced: false, lines: plain.map(text => ({ t: null, text, sub: '' })) };
  rows.sort((a, b) => a.t - b.t);
  const lines = [];
  rows.forEach(r => {
    const prev = lines[lines.length - 1];
    if (prev && Math.abs(prev.t + offset - r.t) < 0.01) {      // 同一时间戳的第二行 = 翻译
      if (!prev.text) prev.text = r.text; else if (r.text && prev.sub.length < MAX_LINE) prev.sub = prev.sub ? prev.sub + ' / ' + r.text : r.text;
    } else lines.push({ t: r.t - offset, text: r.text, sub: '' });
  });
  return { synced: true, lines };
}

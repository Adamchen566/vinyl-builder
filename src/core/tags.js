// 直接读音频文件里的信息：FLAC 的时长和年份，FLAC / MP3 / M4A 的内嵌歌词。
// 参数 file 只需要有 size 和 slice(a, b).arrayBuffer()，浏览器的 File 和 Node 的 Blob 都行。

export async function readSlice(file, a, b) { return new Uint8Array(await file.slice(a, b).arrayBuffer()); }

// 标签最多读这么大：带封面图的标签有几 MB，再大的多半是坏文件
const MAX_TAG = 24 << 20;

/** 字节 → 文字：认 UTF-16 的 BOM；UTF-8 解不出来时按 GBK 试一次。 */
export function decodeText(bytes) {
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  let t = new TextDecoder('utf-8').decode(bytes);
  if (t.includes('�')) { try { t = new TextDecoder('gbk').decode(bytes); } catch (e) {} }
  return t.replace(/^﻿/, '');
}

/** FLAC 文件头：时长（STREAMINFO）和年份（DATE 标签）。只读开头几 KB。不是 FLAC 返回 null。 */
export async function flacInfo(file) {
  const head = await readSlice(file, 0, 4);
  if (String.fromCharCode(...head) !== 'fLaC') return null;
  let pos = 4, dur = 0, year = null;
  for (let guard = 0; guard < 64 && pos + 4 <= file.size; guard++) {
    const h = await readSlice(file, pos, pos + 4);
    const last = h[0] & 0x80, type = h[0] & 0x7f, len = (h[1] << 16) | (h[2] << 8) | h[3];
    if (type === 0) {
      const d = await readSlice(file, pos + 4, pos + 4 + 18);
      const sr = (d[10] << 12) | (d[11] << 4) | (d[12] >> 4);
      const total = (d[13] & 0x0f) * 2 ** 32 + ((d[14] << 24) >>> 0) + (d[15] << 16) + (d[16] << 8) + d[17];
      if (sr) dur = total / sr;
    } else if (type === 4 && len < 4 << 20) {
      try {
        const d = await readSlice(file, pos + 4, pos + 4 + len), v = new DataView(d.buffer, d.byteOffset, d.byteLength), dec = new TextDecoder('utf-8');
        let p = 4 + v.getUint32(0, true); const n = v.getUint32(p, true); p += 4;
        for (let i = 0; i < n && p + 4 <= d.length; i++) {
          const l = v.getUint32(p, true), c = dec.decode(d.subarray(p + 4, p + 4 + Math.min(l, 64))); p += 4 + l;
          const mm = c.match(/^date=((?:19|20)\d\d)/i); if (mm) year = +mm[1];
        }
      } catch (e) {}   // 标签写坏了、文件被截断：年份不要了，时长照用
    }
    pos += 4 + len;
    if (last) break;
  }
  return { dur, year };
}

const LYRIC_KEYS = ['LYRICS', 'SYNCEDLYRICS', 'UNSYNCEDLYRICS', 'UNSYNCED LYRICS', 'LYRIC'];

/** FLAC 的 Vorbis 注释里的歌词（LYRICS 等几种常见键名）。 */
export async function flacLyrics(file) {
  let pos = 0;
  const head = await readSlice(file, 0, 10);
  if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) pos = 10 + ((head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9]);
  const magic = await readSlice(file, pos, pos + 4);
  if (String.fromCharCode(...magic) !== 'fLaC') return null;
  pos += 4;
  for (let i = 0; i < 128; i++) {
    const h = await readSlice(file, pos, pos + 4); if (h.length < 4) break;
    const last = h[0] & 0x80, type = h[0] & 0x7f, len = (h[1] << 16) | (h[2] << 8) | h[3];
    pos += 4;
    if (type === 4) {
      const got = {};
      try {
        const d = await readSlice(file, pos, pos + len), v = new DataView(d.buffer, d.byteOffset, d.byteLength), dec = new TextDecoder('utf-8');
        let p = 0; p += 4 + v.getUint32(p, true);
        const n = v.getUint32(p, true); p += 4;
        for (let k = 0; k < n && p + 4 <= d.length; k++) {
          const l = v.getUint32(p, true); p += 4;
          const s = dec.decode(d.subarray(p, p + l)); p += l;
          const eq = s.indexOf('='); if (eq < 0) continue;
          const key = s.slice(0, eq).toUpperCase(), val = s.slice(eq + 1);
          if (LYRIC_KEYS.includes(key) && val.trim() && !got[key]) got[key] = val;
        }
      } catch (e) {}   // 标签写坏了、文件被截断：读到哪算哪
      for (const k of LYRIC_KEYS) if (got[k]) return got[k];
      return null;
    }
    pos += len;
    if (last) break;
  }
  return null;
}

// ID3 帧里「描述 \0 正文」的写法：按编码找到分隔的 \0，拆成两段
function splitId3Text(enc, rest) {
  let i = 0;
  if (enc === 1 || enc === 2) { while (i + 1 < rest.length && !(rest[i] === 0 && rest[i + 1] === 0)) i += 2; return [rest.subarray(0, i), rest.subarray(i + 2)]; }
  while (i < rest.length && rest[i] !== 0) i++;
  return [rest.subarray(0, i), rest.subarray(i + 1)];
}
// 标签声明是 Latin-1、里面装的却是 GBK 或 UTF-8 的中文（老的转码工具常这么写）：
// 字母里有三成以上是高位字节，就不是西文，按中文解
function latin1OrCjk(tb) {
  let high = 0, ascii = 0;
  for (const b of tb) { if (b >= 0x80) high++; else if ((b >= 0x41 && b <= 0x5A) || (b >= 0x61 && b <= 0x7A)) ascii++; }
  if (high && high / (high + ascii) > 0.3) { const t = decodeText(tb); if (!t.includes('\uFFFD')) return t; }
  return new TextDecoder('latin1').decode(tb);
}
function id3Text(enc, tb) {
  let t;
  if (enc === 0) t = latin1OrCjk(tb);
  else if (enc === 3) t = new TextDecoder('utf-8').decode(tb);
  else t = decodeText(tb.length >= 2 && (tb[0] === 0xFF || tb[0] === 0xFE) ? tb : (enc === 2 ? Uint8Array.from([0xFE, 0xFF, ...tb]) : Uint8Array.from([0xFF, 0xFE, ...tb])));
  return t.replace(/\0+$/, '');
}

/**
 * MP3 的 ID3v2 标签里的歌词：标准的 USLT 帧；没有的话，认 TXXX 自定义帧里名叫 lyrics / LYRICS 的
 *（ffmpeg 和一些转码工具是这么写的）。
 */
export async function id3Lyrics(file) {
  const head = await readSlice(file, 0, 10);
  if (!(head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33)) return null;
  const ver = head[3], size = (head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9];
  const d = await readSlice(file, 10, 10 + Math.min(size, MAX_TAG));
  let p = 0, custom = null;
  if (ver === 2) {
    // ID3v2.2（很老的 iTunes 写的）：帧名 3 个字母、长度 3 个字节，歌词帧叫 ULT
    while (p + 6 <= d.length) {
      const id = String.fromCharCode(d[p], d[p + 1], d[p + 2]);
      if (!/^[A-Z0-9]{3}$/.test(id)) break;
      const fs = (d[p + 3] << 16) | (d[p + 4] << 8) | d[p + 5];
      const body = d.subarray(p + 6, p + 6 + fs); p += 6 + fs;
      if (id === 'ULT' && body.length > 4) { const enc = body[0], text = id3Text(enc, splitId3Text(enc, body.subarray(4))[1]); if (text.trim()) return text; }
    }
    return null;
  }
  while (p + 10 <= d.length) {
    const id = String.fromCharCode(d[p], d[p + 1], d[p + 2], d[p + 3]);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const fs = ver === 4 ? ((d[p + 4] << 21) | (d[p + 5] << 14) | (d[p + 6] << 7) | d[p + 7])
                         : (((d[p + 4] << 24) | (d[p + 5] << 16) | (d[p + 6] << 8) | d[p + 7]) >>> 0);
    const body = d.subarray(p + 10, p + 10 + fs); p += 10 + fs;
    if (id === 'USLT' && body.length > 4) {
      const enc = body[0], text = id3Text(enc, splitId3Text(enc, body.subarray(4))[1]);   // 1 字节编码 + 3 字节语言 + 描述 \0 + 歌词
      if (text.trim()) return text;
    } else if (id === 'TXXX' && body.length > 2 && !custom) {
      const enc = body[0], [desc, val] = splitId3Text(enc, body.subarray(1));
      if (/^(un)?(synced)?\s?lyrics?(-\w+)?$/i.test(id3Text(enc, desc).trim())) { const text = id3Text(enc, val); if (text.trim()) custom = text; }
    }
  }
  return custom;
}

/** M4A 里的歌词：moov/udta/meta/ilst/©lyr/data。 */
export async function mp4Lyrics(file) {
  let pos = 0;
  while (pos + 8 <= file.size) {
    const h = await readSlice(file, pos, pos + 16), v = new DataView(h.buffer, h.byteOffset, h.byteLength);
    let len = v.getUint32(0), hdr = 8; const type = String.fromCharCode(h[4], h[5], h[6], h[7]);
    if (len === 1) { len = v.getUint32(8) * 2 ** 32 + v.getUint32(12); hdr = 16; } else if (len === 0) len = file.size - pos;
    if (len < hdr) return null;
    if (type === 'moov') {
      if (len > MAX_TAG) return null;
      const m = await readSlice(file, pos + hdr, pos + len), mv = new DataView(m.buffer, m.byteOffset, m.byteLength);
      const child = (a, b, name) => {
        for (let p = a; p + 8 <= b;) {
          let l = mv.getUint32(p), hd = 8; const t = String.fromCharCode(m[p + 4], m[p + 5], m[p + 6], m[p + 7]);
          if (l === 1) { l = mv.getUint32(p + 8) * 2 ** 32 + mv.getUint32(p + 12); hd = 16; } else if (l === 0) l = b - p;
          if (l < hd) return null;
          if (t === name) return [p + hd, Math.min(p + l, b)];
          p += l;
        }
        return null;
      };
      let r = child(0, m.length, 'udta'); if (!r) return null;
      r = child(r[0], r[1], 'meta'); if (!r) return null;
      r = child(r[0] + 4, r[1], 'ilst'); if (!r) return null;   // meta 是 full box，多 4 字节
      r = child(r[0], r[1], '©lyr'); if (!r) return null;
      r = child(r[0], r[1], 'data'); if (!r) return null;
      return new TextDecoder('utf-8').decode(m.subarray(r[0] + 8, r[1]));
    }
    pos += len;
  }
  return null;
}

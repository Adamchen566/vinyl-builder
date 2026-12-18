// 文本小工具：规整、去尾巴、转义、时间格式。都不碰 DOM，可以单独测试。
import { T2S_PAIRS } from './t2s.js';

const T2S = new Map();
for (let i = 0; i < T2S_PAIRS.length; i += 2) T2S.set(T2S_PAIRS[i], T2S_PAIRS[i + 1]);

/** 比对用的规整：全半角统一、小写、去空格和标点、繁体转简体（李榮浩 → 李荣浩）。 */
export const nz = t => String(t).normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}_]+/gu, '').replace(/./gu, c => T2S.get(c) || c);

/** 去掉开头的曲目号：「08. 」「07_」「03.发如雪」「09 - 龙卷风」「[2]04_」。 */
export const stripNo = t => t.replace(/^\s*(?:\[\d{1,2}\]\s*)?\d{1,3}\s*(?:[.\-_、)]\s*|\s+)(?=\S)/, '');

/**
 * 只去掉“肯定是曲目号”的开头：后面跟着标点的（「08. 」「07_」「[2]04_」），或者补了零的（「07 飞机场」）。
 * 「7 Years」「21 Guns」这种光是数字加空格的不动：它更可能是歌名。
 */
export const stripNoStrong = t => t.replace(/^\s*(?:\[\d{1,2}\]\s*)?(?:\d{1,3}\s*[.\-_、)]\s*|0\d{1,2}\s+)(?=\S)/, '');

/**
 * 文件夹里的歌用的：去掉开头的曲目号。numbered 表示这个文件夹里大多数文件都带曲目号，
 * 这时「12 简单爱」的 12 也去掉；否则只去掉肯定是曲目号的写法。「1-01 我会想念你」是碟号加曲目号，一起去掉。
 */
export function stripTrackNo(t, numbered) {
  const disc = t.match(/^\s*\d{1,2}-\d{1,3}(?:[.\-_、)]\s*|\s+)(?=\S)/);
  if (disc && (numbered || /^\s*\d{1,2}-0\d/.test(t))) return t.slice(disc[0].length);
  return (numbered ? stripNo : stripNoStrong)(t);
}

/** 开头像不像曲目号（和 stripNo 认的写法一样）。 */
export const hasNo = t => /^\s*(?:\[\d{1,2}\]\s*)?\d{1,3}\s*(?:[.\-_、)]\s*|\s+)(?=\S)/.test(t);

/** 去掉下载站加的尾巴：「-1ad1690e72fc」「_hires」「(Hi-Res)」。 */
export const stripJunk = t => {
  t = t.replace(/-[0-9a-f]{12}$/i, '').trimEnd();
  const m = t.match(/[(（\[]?hi-?res[)）\]]?$/i);      // 先找到尾巴再往前收空白，名字很长时也不会卡住
  if (m) t = t.slice(0, m.index).replace(/[\s_-]+$/, '');
  return t.trim();
};

/** 去掉版本后缀：「(Live)」「（粤语版）」「live」。只在找不到同名原版时才用。 */
export const stripVer = t => t.replace(/\s*[(（\[【][^)）\]】]*[)）\]】]/g, ' ').replace(/\s*live$/i, '').trim();

export const escRe = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 「歌手 - 歌名」这类文件名按连字符拆开（连字符至少一侧有空格）。 */
export const splitDash = t => t.split(/\s+-\s*|\s*-\s+/).map(p => p.trim()).filter(Boolean);

/** 固定的负数 id：同一段文字每次算出来都一样，刷新、备份恢复后记录还能对上。 */
export function hashId(str) {
  let h = 0x811c9dc5;
  for (const c of str) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return -(h % 2000000000 + 1);
}

/** 秒 → 「4:32」。 */
export const fmt = sec => { sec = Math.max(0, Math.round(sec)); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); };

/** HTML 转义。 */
export const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

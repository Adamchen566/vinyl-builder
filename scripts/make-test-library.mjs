// 生成一个很小的假曲库，用来在浏览器里手动或自动检查“连接本地音乐”的整条流程。
// 需要本机装了 ffmpeg（在 PATH 里，或者用环境变量 FFMPEG 指定路径）。歌手、歌名都是虚构的，声音是几秒钟的正弦波。
// 用法：node scripts/make-test-library.mjs      → dist/testlib/TestMusic/… 和 dist/testlib/manifest.json
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist', 'testlib');
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
if (spawnSync(FFMPEG, ['-version']).status !== 0) { console.error('找不到 ffmpeg：装一个，或者用环境变量 FFMPEG 指定它的路径'); process.exit(1); }

const LRC = '[00:00.50]第一句歌词\n[00:02.50]第二句歌词\n[00:04.50]第三句歌词\n[00:06.50]最后一句';
const A = '林间电台', B = '南岛信号';
// [相对路径, 秒数, 频率, 额外的标签]
const tracks = [
  [`${A}/2019-初声/01. 山谷回声.flac`, 8, 440, { DATE: '2019', LYRICS: LRC }],
  [`${A}/2019-初声/02. 清晨广播.flac`, 9, 494, { DATE: '2019' }],
  [`${A}/2019-初声/03. 信号.mp3`, 8, 523, {}],                           // 歌词在旁边的 .lrc 里
  [`${A}/2021-第二张/01. 山谷回声.mp3`, 8, 440, {}],                      // 和上面那首是同一首歌的另一份文件
  [`${A}/2021-第二张/02. 长波.m4a`, 8, 587, { lyrics: LRC }],
  [`${A}/2021-第二张/03. 清晨广播 (Live).mp3`, 24, 494, { 'lyrics-chi': LRC }],
  [`${A}/2023-现场/01. 信号.flac`, 30, 523, {}],                          // 同名但长了 20 多秒：算另一个版本
  [`${B}/${B} - 潮汐.mp3`, 7, 330, {}],
  [`${B}/${B} - 岸.mp3`, 7, 349, {}],
  [`${B}/${B} - 灯.mp3`, 7, 392, {}],
  [`只有一首的歌手/孤曲.mp3`, 6, 262, {}],
  [`Downloads/独行者 - 夜路.mp3`, 6, 294, {}],
  [`Downloads/独行者 - 归途.mp3`, 6, 311, {}],
  [`没写歌手的歌.mp3`, 6, 277, {}],
];
const codec = { flac: ['-c:a', 'flac'], mp3: ['-c:a', 'libmp3lame', '-b:a', '48k'], m4a: ['-c:a', 'aac', '-b:a', '48k'] };

rmSync(out, { recursive: true, force: true });
const files = [];
const run = args => { const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args]); if (r.status !== 0) { console.error(String(r.stderr)); process.exit(1); } };
for (const [rel, sec, hz, tags] of tracks) {
  const file = path.join(out, 'TestMusic', rel);
  mkdirSync(path.dirname(file), { recursive: true });
  const meta = Object.entries(tags).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]);
  run(['-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=${sec}`, '-af', 'volume=0.25', ...codec[rel.split('.').pop()], ...meta, file]);
  files.push('TestMusic/' + rel);
}
const text = (rel, body) => { writeFileSync(path.join(out, 'TestMusic', rel), body); files.push('TestMusic/' + rel); };
text(`${A}/2019-初声/03. 信号.lrc`, LRC);
text(`${A}/2019-初声/说明.txt`, '这不是音频，应该被忽略');
for (const [rel, color] of [[`${A}/2019-初声/cover.jpg`, '0x84a9d6'], [`${A}/2021-第二张/folder.jpg`, '0x5cc98a']]) {
  run(['-f', 'lavfi', '-i', `color=c=${color}:s=120x120`, '-frames:v', '1', path.join(out, 'TestMusic', rel)]);
  files.push('TestMusic/' + rel);
}
writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(files, null, 1));
console.log(`已生成 ${files.length} 个文件 → ${path.relative(root, out)}${existsSync(path.join(out, 'manifest.json')) ? '' : '（manifest 写入失败）'}`);

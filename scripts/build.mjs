// 把 src/ 打成一个可以直接双击打开的 HTML 文件：dist/vinyl-builder.html。
// 用法：node scripts/build.mjs          正式版（压缩，不带测试钩子）
//       node scripts/build.mjs --dev    开发版（不压缩，带 window.__vb 测试钩子）→ dist/dev.html
import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dev = process.argv.includes('--dev');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const fail = msg => { throw new Error(msg); };

const js = await build({
  entryPoints: [path.join(root, 'src/app.js')],
  bundle: true, format: 'iife', target: 'es2020', charset: 'utf8',
  minify: !dev, legalComments: 'none', write: false,
  define: { __DEV__: String(dev), __VERSION__: JSON.stringify(pkg.version) },
});
const css = await build({
  entryPoints: [path.join(root, 'src/styles.css')],
  bundle: true, charset: 'utf8', minify: !dev, write: false,
});

// 换行统一成 LF：在 Windows 上签出的源码可能是 CRLF，不统一的话同一份源码在不同机器上打出来的文件不一样
const lf = s => s.replace(/\r\n?/g, '\n');
const MARKS = ['/*CSS*/', '/*JS*/', '/*SCRIPT-HASH*/'];
let tpl = lf(await readFile(path.join(root, 'src/index.html'), 'utf8'));
for (const mark of MARKS) if (tpl.split(mark).length !== 2) fail(`src/index.html 里应该正好有一个 ${mark}`);
tpl = tpl.replaceAll('__VERSION__', pkg.version);
// 开发版要从本机的测试服务器取测试文件，放开同源请求；正式版一律不许联网
if (dev) tpl = tpl.replace("connect-src 'none'", "connect-src 'self'");

// 内嵌脚本里不能出现 </script>，这里统一转义；另外两种会让浏览器提前结束或吞掉脚本的写法，直接不允许
const code = lf(js.outputFiles[0].text).trim().replace(/<\/(script)/gi, '<\\/$1');
if (/<!--|<script/i.test(code)) fail('打包出来的脚本里有 <!-- 或 <script，内嵌到页面里会出问题');
const style = lf(css.outputFiles[0].text).trim();
if (/<\/style/i.test(style)) fail('样式里有 </style');

let html = tpl.replace('/*CSS*/', () => style).replace('/*JS*/', () => code);
// 页面只运行这一段脚本：把它的哈希写进内容安全策略。别处混进来的脚本（包括标签上的 onerror= 这类）浏览器都不会运行
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
if (scripts.length !== 1 || /<script[\s>]/i.test(html.replace(scripts[0][0], ''))) fail('页面里应该正好有一段内嵌脚本');
const hash = createHash('sha256').update(scripts[0][1], 'utf8').digest('base64');
html = html.replace('/*SCRIPT-HASH*/', `'sha256-${hash}'`);

// ---------- 出门前检查 ----------
const csp = (html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/) || [])[1] || fail('页面里没有内容安全策略');
const rule = name => (csp.split(';').map(x => x.trim()).find(x => x.startsWith(name + ' ')) || '').slice(name.length + 1);
if (rule('default-src') !== "'none'") fail("内容安全策略：default-src 应该是 'none'");
if (rule('script-src') !== `'sha256-${hash}'`) fail('内容安全策略：script-src 应该只有脚本的哈希');
if (rule('connect-src') !== (dev ? "'self'" : "'none'")) fail('内容安全策略：connect-src 不对');
for (const mark of MARKS) if (html.includes(mark)) fail(`${mark} 没有被替换掉`);
// 公开版不发任何网络请求：页面里出现的网址只能是下面这两种，都不会被自动请求
//   http://www.w3.org/…  SVG 的命名空间，只是一个名字
//   https://music.163.com/…  「去网易云听」的跳转链接，用户点了才打开
const urls = [...new Set(html.match(/https?:\/\/[^\s"'`<>\\)]+/g) || [])];
const odd = urls.filter(u => !/^http:\/\/www\.w3\.org\/|^https:\/\/music\.163\.com\//.test(u));
if (odd.length) fail('页面里有没见过的网址：\n' + odd.join('\n'));
if (!dev && /__vb\b|__DEV__/.test(html)) fail('正式版里不该有开发用的测试入口');

await mkdir(path.join(root, 'dist'), { recursive: true });
const out = path.join(root, 'dist', dev ? 'dev.html' : 'vinyl-builder.html');
await writeFile(out, html);
const sha = createHash('sha256').update(html).digest('hex');
console.log(`${path.relative(root, out)}  ${(Buffer.byteLength(html) / 1024).toFixed(1)} KB  sha256 ${sha.slice(0, 16)}…`);

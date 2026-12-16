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

const tpl = await readFile(path.join(root, 'src/index.html'), 'utf8');
for (const mark of ['/*CSS*/', '/*JS*/']) if (tpl.split(mark).length !== 2) throw new Error(`src/index.html 里应该正好有一个 ${mark}`);
// 内嵌脚本里不能出现 </script>，这里统一转义
const code = js.outputFiles[0].text.replace(/<\/(script)/gi, '<\\/$1');
// 开发版要从本机的测试服务器取测试文件，放开同源请求；正式版一律不许联网
const page = dev ? tpl.replace("connect-src 'none'", "connect-src 'self'") : tpl;
const html = page.replace('/*CSS*/', () => css.outputFiles[0].text.trim())
  .replace('/*JS*/', () => code.trim())
  .replaceAll('__VERSION__', pkg.version);

// 公开版不发任何网络请求：页面里不该有外链的脚本、样式、字体、图片
const external = html.match(/<(?:script|link|img|audio|iframe)\b[^>]*\b(?:src|href)\s*=\s*["']https?:[^"']*/gi);
if (external) throw new Error('页面里有外链资源：\n' + external.join('\n'));

await mkdir(path.join(root, 'dist'), { recursive: true });
const out = path.join(root, 'dist', dev ? 'dev.html' : 'vinyl-builder.html');
await writeFile(out, html);
const sha = createHash('sha256').update(html).digest('hex');
console.log(`${path.relative(root, out)}  ${(Buffer.byteLength(html) / 1024).toFixed(1)} KB  sha256 ${sha.slice(0, 16)}…`);

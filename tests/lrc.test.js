import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLrc } from '../src/core/lrc.js';

test('带时间戳的歌词按时间排好', () => {
  const r = parseLrc('[ti:歌名]\n[ar:歌手]\n[00:12.50]第二句\n[00:05.00]第一句\n[01:02.345]第三句');
  assert.equal(r.synced, true);
  assert.deepEqual(r.lines, [
    { t: 5, text: '第一句', sub: '' },
    { t: 12.5, text: '第二句', sub: '' },
    { t: 62.345, text: '第三句', sub: '' },
  ]);
});

test('一行有多个时间戳：每个时间各出现一次', () => {
  const r = parseLrc('[00:10.00][00:30.00]副歌\n[00:20.00]主歌');
  assert.deepEqual(r.lines.map(l => [l.t, l.text]), [[10, '副歌'], [20, '主歌'], [30, '副歌']]);
});

test('同一时间戳的第二行算翻译', () => {
  const r = parseLrc('[00:10.00]Hello\n[00:10.00]你好\n[00:20.00]Bye');
  assert.deepEqual(r.lines, [{ t: 10, text: 'Hello', sub: '你好' }, { t: 20, text: 'Bye', sub: '' }]);
});

test('offset 标签：正数表示歌词整体提前', () => {
  const r = parseLrc('[offset:500]\n[00:10.00]一\n[00:20.00]二');
  assert.deepEqual(r.lines.map(l => l.t), [9.5, 19.5]);
});

test('offset 不影响“同一时间戳算翻译”的判断', () => {
  const r = parseLrc('[offset:-1000]\n[00:10.00]原文\n[00:10.00]译文');
  assert.deepEqual(r.lines, [{ t: 11, text: '原文', sub: '译文' }]);
});

test('时间戳的几种写法：两位、三位小数，冒号分隔，没有小数', () => {
  const r = parseLrc('[00:01.5]a\n[00:02.50]b\n[00:03.500]c\n[00:04:50]d\n[00:05]e');
  assert.deepEqual(r.lines.map(l => l.t), [1.5, 2.5, 3.5, 4.5, 5]);
});

test('逐字时间标记 <00:01.00> 去掉，空行保留成间奏', () => {
  const r = parseLrc('[00:01.00]<00:01.00>你<00:01.50>好\n[00:05.00]\n[00:09.00]再见');
  assert.deepEqual(r.lines.map(l => l.text), ['你好', '', '再见']);
});

test('没有时间戳：当成纯文本，不同步', () => {
  const r = parseLrc('第一句\r\n\r\n第二句\r\n');
  assert.equal(r.synced, false);
  assert.deepEqual(r.lines, [{ t: null, text: '第一句', sub: '' }, { t: null, text: '第二句', sub: '' }]);
});

test('坏掉的歌词文件：一行里塞几万个时间戳也不会把内存吃光', () => {
  const r = parseLrc('[00:01]'.repeat(20000) + '歌词\n' + '[00:01]翻译翻译翻译翻译\n'.repeat(20000));
  assert.equal(r.synced, true);
  assert.ok(r.lines.length <= 5000);
  assert.ok(r.lines.every(l => l.text.length <= 400 && l.sub.length <= 820));
  assert.ok(JSON.stringify(r).length < 2e6);
});

import { readFileSync, writeFileSync } from 'node:fs';

const dir = new URL('.', import.meta.url);
const read = (name) => readFileSync(new URL(name, dir), 'utf8');
const data = JSON.parse(read('data.json'));
const css = read('styles.css');
const runtime = read('runtime.js');

const OPTIONS = {
  a: { file: 'option-a.html', title: '方案 01 · 分段调查台', slug: '分段调查台' },
  b: { file: 'option-b.html', title: '方案 02 · 链路诊断板', slug: '链路诊断板' },
  c: { file: 'option-c.html', title: '方案 03 · 读取事件流', slug: '读取事件流' },
};

for (const [key, meta] of Object.entries(OPTIONS)) {
  const html = [
    '<!doctype html>',
    '<html lang="zh-CN" data-theme="light">',
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    '  <meta name="color-scheme" content="light dark">',
    `  <meta name="description" content="ModelHarbor 日志回填明细子页面设计原型 · ${meta.slug}">`,
    `  <title>回填明细 · ${meta.slug} · ModelHarbor</title>`,
    "  <script>try{if(localStorage.getItem('mh.backfill.mock.theme')==='dark')document.documentElement.dataset.theme='dark'}catch(e){}</script>",
    `  <style>\n${css}\n  </style>`,
    '</head>',
    `<body data-option="${key}">`,
    '  <noscript>这个评审原型需要启用 JavaScript 才能展示交互内容。</noscript>',
    '  <script>window.__SNAPSHOT__ = ' + JSON.stringify(data).replace(/</g, '\\u003c') + ';</script>',
    `  <script>\n${runtime}\n  </script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
  writeFileSync(new URL(meta.file, dir), html, 'utf8');
  console.log(`${meta.file}  ${Buffer.byteLength(html).toLocaleString('en-US')} bytes  ·  ${meta.title}`);
}

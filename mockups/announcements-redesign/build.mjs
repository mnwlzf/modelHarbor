// Rebuild the three self-contained announcement page proposals.
// Usage: node mockups/announcements-redesign/build.mjs
// The output HTML files inline the real API snapshot, styles, SVG sprite, Markdown
// renderer and interaction code. They make no network requests at runtime.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appShell, BASE_CSS, OPTIONS } from './src/shared/shell.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const rawSnapshot = JSON.parse(read('data.json'));
if (!rawSnapshot || !Array.isArray(rawSnapshot.sources) || typeof rawSnapshot.generatedAt !== 'string') {
  throw new Error('data.json must be a GET /api/v1/admin/announcements response');
}
const snapshotText = JSON.stringify(rawSnapshot)
  .replace(/</g, '\\u003c')
  .replace(/\u2028/g, '\\u2028')
  .replace(/\u2029/g, '\\u2029');
const renderer = read('src/shared/announcement-renderer.bundle.js');
const runtime = read('src/shared/runtime.js');

const SOURCES = [
  { ...OPTIONS[0], dir: 'src/option-01-inbox', title: '公告 · 收件台方案' },
  { ...OPTIONS[1], dir: 'src/option-02-bulletin', title: '公告 · 站点简报方案' },
  { ...OPTIONS[2], dir: 'src/option-03-chronicle', title: '公告 · 公告年表方案' },
];

for (const option of SOURCES) {
  if (!fs.existsSync(path.join(ROOT, option.dir, 'app.js'))) {
    console.warn(`${option.slug}: source not present yet, skipped`);
    continue;
  }
  const style = read(`${option.dir}/style.css`);
  const body = read(`${option.dir}/body.html`);
  const app = read(`${option.dir}/app.js`);
  const html = [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${option.title} · ModelHarbor</title>`,
    '<script>try{document.documentElement.dataset.theme=localStorage.getItem("mh.ann.mock.theme")==="dark"?"dark":"light"}catch(e){document.documentElement.dataset.theme="light"}</script>',
    `<style>${BASE_CSS}\n${style}</style>`,
    '</head>',
    '<body>',
    appShell({ num: option.n, name: option.name, body, contentClass: `mh-ann-${option.n}` }),
    `<script id="snapshot" type="application/json">${snapshotText}</script>`,
    `<script>${renderer}</script>`,
    `<script>${runtime}</script>`,
    `<script>${app}</script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
  const out = path.join(ROOT, option.slug);
  fs.writeFileSync(out, html, 'utf8');
  console.log(`${option.slug}: ${Buffer.byteLength(html, 'utf8').toLocaleString('en-US')} bytes`);
}

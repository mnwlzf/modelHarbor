import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appShell, BASE_CSS, CORE_JS } from './mockup-shell.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(fs.readFileSync(path.join(here, 'data.json'), 'utf8').replace(/^\uFEFF/, ''));
const safeData = JSON.stringify(data).replace(/</g, '\\u003c');

const pages = [
  {
    num: '01', name: '值班指挥台', slug: 'option-01-command.html', source: 'option-01',
    title: '探测运行 · 值班指挥台 · ModelHarbor', context: { num: '01', name: '值班指挥台', crumb: '探测运行' },
  },
  {
    num: '02', name: '双队列台账', slug: 'option-02-ledger.html', source: 'option-02',
    title: '探测运行 · 双队列台账 · ModelHarbor', context: { num: '02', name: '双队列台账', crumb: '探测运行' },
  },
  {
    num: '03', name: '探测生命周期', slug: 'option-03-lifecycle.html', source: 'option-03',
    title: '探测运行 · 生命周期 · ModelHarbor', context: { num: '03', name: '探测生命周期', crumb: '探测运行' },
  },
  {
    num: '04', name: '因果台账', slug: 'option-04-hybrid.html', source: 'option-04',
    title: '探测运行 · 因果台账 · ModelHarbor', context: { num: '04', name: '因果台账', crumb: '探测运行' },
  },
];

for (const page of pages) {
  const sourceDir = path.join(here, 'source', page.source);
  const body = fs.readFileSync(path.join(sourceDir, 'body.html'), 'utf8');
  const css = fs.readFileSync(path.join(sourceDir, 'style.css'), 'utf8');
  const client = fs.readFileSync(path.join(sourceDir, 'client.js'), 'utf8');
  const html = [
    '<!doctype html>',
    '<html lang="zh-CN" data-theme="light">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light dark">',
    `<title>${page.title}</title>`,
    `<style>${BASE_CSS}\n${css}</style>`,
    '</head>',
    '<body>',
    appShell({ context: page.context, body }),
    `<script id="snapshot" type="application/json">${safeData}</script>`,
    `<script>${CORE_JS}\n${client}</script>`,
    '</body>',
    '</html>',
  ].join('\n');
  fs.writeFileSync(path.join(here, page.slug), html, 'utf8');
  console.log(`${page.slug}: ${Buffer.byteLength(html)} bytes`);
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ANNOUNCEMENT_PAGE_SIZE,
  announcementPageCount,
  announcementPageSlice,
  announcementSiteOptions,
  clampAnnouncementPage,
  filterAnnouncements,
  indexAnnouncements,
  isAnnouncementSourceOk,
} from '../src/features/announcements/announcements-model.ts';
import {
  ANNOUNCEMENT_ALLOWED_ATTR,
  ANNOUNCEMENT_ALLOWED_TAGS,
  ANNOUNCEMENT_FORBID_TAGS,
  ANNOUNCEMENT_SANITIZE_OPTIONS,
  announcementMarkdownToHtml,
} from '../src/features/announcements/announcement-markdown.ts';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const srcRoot = join(webRoot, 'src');

function announcement(id: number, overrides: Record<string, unknown> = {}): any {
  return {
    id,
    title: `Announcement ${id}`,
    content: `Body ${id}`,
    notifyMode: 'silent',
    createdAt: `2026-12-${String(id).padStart(2, '0')}T00:00:00Z`,
    updatedAt: `2026-12-${String(id).padStart(2, '0')}T00:00:00Z`,
    ...overrides,
  };
}

function source(accountId: number, siteId: number, announcements: unknown[], overrides: Record<string, unknown> = {}): any {
  return {
    accountId,
    accountName: `account-${accountId}`,
    siteId,
    siteName: `site-${siteId}`,
    status: 'ok' as const,
    announcements,
    ...overrides,
  };
}

test('same site announcement is grouped once with each account read state', () => {
  const index = indexAnnouncements({
    generatedAt: '2026-12-24T00:00:00Z',
    sources: [
      source(2, 1, [announcement(5, { readAt: '2026-12-24T01:00:00Z' })]),
      source(1, 1, [announcement(5), announcement(9)]),
    ],
  });
  assert.equal(index.okSources, 2);
  assert.equal(index.totalSources, 2);
  assert.equal(index.failures.length, 0);
  assert.equal(index.items.length, 2);
  assert.equal(index.items[0].id, 9);
  const grouped = index.items.find((item) => item.id === 5)!;
  assert.equal(grouped.key, '1:5');
  assert.equal(grouped.recipients.length, 2);
  assert.deepEqual(grouped.recipients.map((recipient) => recipient.accountId), [1, 2]);
  assert.equal(grouped.unreadCount, 1);
  assert.equal(grouped.readState, 'partial');
});

test('all-read and all-unread states stay distinct', () => {
  const allRead = indexAnnouncements({
    generatedAt: '',
    sources: [source(1, 1, [announcement(1, { readAt: '2026-12-24T00:00:00Z' })])],
  }).items[0];
  assert.equal(allRead.readState, 'read');
  assert.equal(allRead.unreadCount, 0);

  const allUnread = indexAnnouncements({
    generatedAt: '',
    sources: [source(1, 1, [announcement(1)])],
  }).items[0];
  assert.equal(allUnread.readState, 'unread');
  assert.equal(allUnread.unreadCount, 1);
});

test('a failed source is unknown, never zero announcements', () => {
  const index = indexAnnouncements({
    generatedAt: '',
    sources: [
      {
        accountId: 7,
        accountName: 'broken',
        siteId: 2,
        siteName: 'site-2',
        status: 'failed',
        errorCode: 'management_sync_failed',
        announcements: [],
      },
      source(1, 1, [announcement(1)]),
    ],
  });
  assert.equal(index.totalSources, 2);
  assert.equal(index.okSources, 1);
  assert.equal(index.failures.length, 1);
  assert.deepEqual(index.failures[0], {
    accountId: 7,
    accountName: 'broken',
    siteId: 2,
    siteName: 'site-2',
    errorCode: 'management_sync_failed',
  });
  assert.equal(index.items.length, 1);
  assert.equal(
    indexAnnouncements({
      generatedAt: '',
      sources: [
        {
          accountId: 7,
          accountName: 'broken',
          siteId: 2,
          siteName: 'site-2',
          status: 'failed',
          announcements: [],
        },
      ],
    }).failures[0].errorCode,
    'announcements_fetch_failed',
  );
  assert.equal(isAnnouncementSourceOk(source(1, 1, [])), true);
  assert.equal(isAnnouncementSourceOk({ ...source(1, 1, []), status: 'failed' } as never), false);
});

test('filter searches title, body, site and account with no-match behavior', () => {
  const { items } = indexAnnouncements({
    generatedAt: '',
    sources: [source(11, 3, [announcement(1, { title: 'Holiday maintenance', content: 'Gateway window' })])],
  });
  assert.equal(filterAnnouncements(items, { q: 'holiday', siteId: null, unreadOnly: false }).length, 1);
  assert.equal(filterAnnouncements(items, { q: 'gateway', siteId: null, unreadOnly: false }).length, 1);
  assert.equal(filterAnnouncements(items, { q: 'site-3', siteId: null, unreadOnly: false }).length, 1);
  assert.equal(filterAnnouncements(items, { q: 'account-11', siteId: null, unreadOnly: false }).length, 1);
  assert.equal(filterAnnouncements(items, { q: 'missing', siteId: null, unreadOnly: false }).length, 0);
  assert.equal(filterAnnouncements(items, { q: '', siteId: 3, unreadOnly: false }).length, 1);
  assert.equal(filterAnnouncements(items, { q: '', siteId: 4, unreadOnly: false }).length, 0);
  assert.equal(filterAnnouncements(items, { q: '', siteId: null, unreadOnly: true }).length, 1);
  assert.equal(
    filterAnnouncements(
      indexAnnouncements({
        generatedAt: '',
        sources: [source(1, 1, [announcement(1, { readAt: '2026-12-24T00:00:00Z' })])],
      }).items,
      { q: '', siteId: null, unreadOnly: true },
    ).length,
    0,
  );
});

test('site options are unique and sorted; pagination clamps out-of-range pages', () => {
  const index = indexAnnouncements({
    generatedAt: '',
    sources: [
      source(1, 2, [announcement(1)]),
      source(2, 1, [announcement(2)]),
      source(3, 2, [announcement(3)]),
    ],
  });
  assert.deepEqual(announcementSiteOptions(index.items), [
    { siteId: 1, siteName: 'site-1' },
    { siteId: 2, siteName: 'site-2' },
  ]);
  assert.equal(ANNOUNCEMENT_PAGE_SIZE, 6);
  assert.equal(announcementPageCount(0), 1);
  assert.equal(announcementPageCount(6), 1);
  assert.equal(announcementPageCount(7), 2);
  assert.equal(clampAnnouncementPage(5, 7), 2);
  assert.equal(clampAnnouncementPage(0, 7), 1);
  const many = Array.from({ length: 8 }, (_, i) => index.items[0]);
  assert.equal(announcementPageSlice(many, 2).length, 2);
});

test('route, menu, api client and namespace are wired for a new announcements page', () => {
  const routes = readFileSync(join(srcRoot, 'app/routes.ts'), 'utf8');
  const app = readFileSync(join(srcRoot, 'app/App.tsx'), 'utf8');
  const shell = readFileSync(join(srcRoot, 'app/AppShell.tsx'), 'utf8');
  const uiKit = readFileSync(join(srcRoot, 'app/ui-kit.ts'), 'utf8');
  const endpoints = readFileSync(join(srcRoot, 'api/endpoints.ts'), 'utf8');
  const page = readFileSync(join(srcRoot, 'features/announcements/AnnouncementsPage.tsx'), 'utf8');

  assert.ok(routes.includes("'/announcements': () => import('@/features/announcements/AnnouncementsPage')"));
  assert.ok(app.includes('const AnnouncementsPage = lazy(routeChunks[\'/announcements\']);'));
  assert.ok(app.includes('<Route path="/announcements" element={<AnnouncementsPage />} />'));
  assert.ok(shell.includes("'/announcements': 'nav.announcements'"));
  assert.ok(shell.includes("key: '/announcements'"));
  assert.ok(uiKit.includes("route: '/announcements'"));
  assert.ok(endpoints.includes("announcements: () => get<AnnouncementListResponse>(`${ADMIN}/announcements`)"));
  assert.ok(page.includes('api.announcements'));
  assert.ok(page.includes('renderAnnouncementHtml'));
  assert.ok(page.includes('dangerouslySetInnerHTML={{ __html: html }}'));
  assert.equal(page.includes('dangerouslySetInnerHTML={{ __html: item.content'), false);
  assert.equal(page.includes('dangerouslySetInnerHTML={{ __html: selected.content'), false);
  assert.equal(page.includes('markRead'), false);
  assert.equal(page.includes('http://'), false);
  assert.equal(page.includes('https://'), false);
});

test('filters are URL-backed with announcement-prefixed parameters', () => {
  const page = readFileSync(join(srcRoot, 'features/announcements/AnnouncementsPage.tsx'), 'utf8');
  for (const key of ['announcementQ', 'announcementSite', 'announcementRead', 'announcementPage']) {
    assert.ok(page.includes(`'${key}'`), `missing URL parameter ${key}`);
  }
  assert.ok(page.includes('useSearchParams'));
  assert.ok(page.includes('setSearchParams((previous) => {'));
  assert.ok(page.includes('const next = new URLSearchParams(previous);'));
  assert.ok(page.includes("{ replace: true }"));
});

test('both locales ship the announcements namespace and the new navigation label', () => {
  const zh = JSON.parse(readFileSync(join(srcRoot, 'locales/zh-CN/announcements.json'), 'utf8'));
  const en = JSON.parse(readFileSync(join(srcRoot, 'locales/en-US/announcements.json'), 'utf8'));
  const keys = (value: unknown, prefix = ''): string[] => {
    if (value && typeof value === 'object') {
      return Object.entries(value).flatMap(([key, item]) => keys(item, prefix ? `${prefix}.${key}` : key));
    }
    return [prefix];
  };
  assert.deepEqual(keys(zh).sort(), keys(en).sort());
  const commonZh = JSON.parse(readFileSync(join(srcRoot, 'locales/zh-CN/common.json'), 'utf8'));
  const commonEn = JSON.parse(readFileSync(join(srcRoot, 'locales/en-US/common.json'), 'utf8'));
  assert.equal(commonZh.nav.announcements, '公告');
  assert.equal(commonEn.nav.announcements, 'Announcements');
  for (const language of ['zh-CN', 'en-US']) {
    const errors = JSON.parse(readFileSync(join(srcRoot, 'locales', language, 'errors.json'), 'utf8'));
    assert.equal(typeof errors.announcements_fetch_failed, 'string');
  }
});

test('markdown and raw HTML in announcements are rendered, not shown as raw syntax', () => {
  const html = announcementMarkdownToHtml([
    '# Title',
    '',
    '**bold** and *italic* and `inline`',
    '',
    '- one',
    '- two',
    '',
    '> quote',
    '',
    '```js',
    'const value = 1;',
    '```',
    '',
    '| key | value |',
    '| --- | --- |',
    '| a | b |',
    '',
    '<span>raw html</span>',
  ].join('\n'));
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<code>inline<\/code>/);
  assert.match(html, /<blockquote>/);
  assert.match(html, /<pre><code/);
  assert.match(html, /<table>/);
  assert.match(html, /<th>key<\/th>/);
  assert.match(html, /<span>raw html<\/span>/);
  assert.equal(announcementMarkdownToHtml('   '), '');
});

test('announcement HTML sanitizer is whitelist-only and blocks active content', () => {
  assert.ok(ANNOUNCEMENT_ALLOWED_TAGS.includes('p'));
  assert.ok(ANNOUNCEMENT_ALLOWED_TAGS.includes('table'));
  assert.ok(ANNOUNCEMENT_ALLOWED_TAGS.includes('a'));
  assert.ok(ANNOUNCEMENT_ALLOWED_ATTR.includes('href'));
  for (const tag of ['script', 'iframe', 'img', 'style', 'form', 'svg', 'video']) {
    assert.equal(ANNOUNCEMENT_ALLOWED_TAGS.includes(tag), false, `${tag} must not be allowed`);
    assert.ok(ANNOUNCEMENT_FORBID_TAGS.includes(tag), `${tag} must be explicitly forbidden`);
  }
  assert.equal(ANNOUNCEMENT_SANITIZE_OPTIONS.ALLOW_DATA_ATTR, false);
  assert.equal('USE_PROFILES' in ANNOUNCEMENT_SANITIZE_OPTIONS, false);
  assert.equal(ANNOUNCEMENT_ALLOWED_ATTR.includes('style'), false);

  const helper = readFileSync(join(srcRoot, 'features/announcements/announcement-markdown.ts'), 'utf8');
  assert.match(helper, /marked\.parse\(content/);
  assert.match(helper, /DOMPurify\.sanitize\(html, ANNOUNCEMENT_SANITIZE_OPTIONS\)/);
  assert.match(helper, /target', '_blank'/);
  assert.match(helper, /noopener noreferrer nofollow/);
  const pkg = JSON.parse(readFileSync(join(webRoot, 'package.json'), 'utf8'));
  assert.ok(pkg.dependencies.marked);
  assert.ok(pkg.dependencies.dompurify);
});

test('page source stays free of hardcoded CJK and uses the antd-only registered kit', () => {
  const page = readFileSync(join(srcRoot, 'features/announcements/AnnouncementsPage.tsx'), 'utf8');
  const model = readFileSync(join(srcRoot, 'features/announcements/announcements-model.ts'), 'utf8');
  const markdown = readFileSync(join(srcRoot, 'features/announcements/announcement-markdown.ts'), 'utf8');
  assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(page), false);
  assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(model), false);
  assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(markdown), false);
  assert.equal(/@heroui\/react/.test(page), false);
  assert.ok(page.includes("from 'antd'"));
});

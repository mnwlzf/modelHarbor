import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  announcementMonthKey,
  announcementReadOrigin,
  announcementReceiptTotals,
  announcementSiteOptions,
  announcementSiteSummaries,
  applyAnnouncementLocalRead,
  filterAnnouncements,
  groupAnnouncementsByMonth,
  indexAnnouncements,
  isAnnouncementPending,
  isAnnouncementSourceOk,
} from '../src/features/announcements/announcements-model.ts';
import {
  ANNOUNCEMENT_ALLOWED_ATTR,
  ANNOUNCEMENT_ALLOWED_TAGS,
  ANNOUNCEMENT_FORBID_TAGS,
  ANNOUNCEMENT_INLINE_TAGS,
  ANNOUNCEMENT_SANITIZE_OPTIONS,
  announcementMarkdownToHtml,
} from '../src/features/announcements/announcement-markdown.ts';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const srcRoot = join(webRoot, 'src');
const TZ = 'Asia/Shanghai';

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

test('same site announcement is grouped once with upstream receipts and local read kept separate', () => {
  const localReadAt = '2026-12-25T01:00:00Z';
  const index = indexAnnouncements({
    generatedAt: '2026-12-25T01:00:01Z',
    sources: [
      source(2, 1, [announcement(5, { readAt: '2026-12-24T01:00:00Z', localReadAt })]),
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
  // Upstream rollup remains partial: account 1 has not read it upstream.
  assert.equal(grouped.unreadCount, 1);
  assert.equal(grouped.readState, 'partial');
  // The local marker is independent and wins for this project's effective unread state.
  assert.equal(grouped.localReadAt, localReadAt);
  assert.equal(isAnnouncementPending(grouped), false);
  assert.equal(announcementReadOrigin(grouped), 'local');
  assert.equal(index.items.find((item) => item.id === 9)!.localReadAt, null);
});

test('upstream all-read/all-unread states stay distinct and local read does not rewrite receipts', () => {
  const allRead = indexAnnouncements({
    generatedAt: '',
    sources: [source(1, 1, [announcement(1, { readAt: '2026-12-24T00:00:00Z' })])],
  }).items[0];
  assert.equal(allRead.readState, 'read');
  assert.equal(allRead.unreadCount, 0);
  assert.equal(allRead.localReadAt, null);
  assert.equal(isAnnouncementPending(allRead), false);
  assert.equal(announcementReadOrigin(allRead), 'upstream');

  const allUnread = indexAnnouncements({
    generatedAt: '',
    sources: [source(1, 1, [announcement(1)])],
  }).items[0];
  assert.equal(allUnread.readState, 'unread');
  assert.equal(allUnread.unreadCount, 1);
  assert.equal(isAnnouncementPending(allUnread), true);
  assert.equal(announcementReadOrigin(allUnread), 'unread');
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

test('effective unread filter is local-first and search covers title, body, site and account', () => {
  const localReadAt = '2026-12-25T02:00:00Z';
  const { items } = indexAnnouncements({
    generatedAt: '',
    sources: [
      source(11, 3, [
        announcement(1, { title: 'Holiday maintenance', content: 'Gateway window', localReadAt }),
        announcement(2, { title: 'Invoice help', content: 'Billing question' }),
        announcement(3, { title: 'Already handled', content: 'Receipt', readAt: '2026-12-24T00:00:00Z' }),
      ]),
    ],
  });
  assert.equal(items.length, 3);
  assert.equal(isAnnouncementPending(items.find((item) => item.id === 1)!), false);
  assert.equal(isAnnouncementPending(items.find((item) => item.id === 2)!), true);
  assert.equal(isAnnouncementPending(items.find((item) => item.id === 3)!), false);
  assert.deepEqual(
    filterAnnouncements(items, { q: '', siteId: null, unreadOnly: true }).map((item) => item.id),
    [2],
  );
  assert.equal(filterAnnouncements(items, { q: 'holiday', siteId: null, unreadOnly: false }).length, 1);
  assert.equal(filterAnnouncements(items, { q: 'gateway', siteId: null, unreadOnly: false }).length, 1);
  assert.equal(filterAnnouncements(items, { q: 'site-3', siteId: null, unreadOnly: false }).length, 3);
  assert.equal(filterAnnouncements(items, { q: 'account-11', siteId: null, unreadOnly: false }).length, 3);
  assert.equal(filterAnnouncements(items, { q: 'billing', siteId: null, unreadOnly: false }).length, 1);
  assert.equal(filterAnnouncements(items, { q: 'missing', siteId: null, unreadOnly: false }).length, 0);
  assert.equal(filterAnnouncements(items, { q: '', siteId: 3, unreadOnly: false }).length, 3);
  assert.equal(filterAnnouncements(items, { q: '', siteId: 4, unreadOnly: false }).length, 0);
});

test('local read cache enrichment updates every source copy without touching upstream readAt', () => {
  const response = {
    generatedAt: '2026-12-25T00:00:00Z',
    sources: [
      source(1, 1, [announcement(5)]),
      source(2, 1, [announcement(5, { readAt: '2026-12-24T00:00:00Z' })]),
      source(3, 2, [announcement(5)]),
    ],
  };
  const localReadAt = '2026-12-25T03:04:05Z';
  const updated = applyAnnouncementLocalRead(response, 1, 5, localReadAt);
  assert.equal(updated.sources[0].announcements[0].localReadAt, localReadAt);
  assert.equal(updated.sources[1].announcements[0].localReadAt, localReadAt);
  assert.equal(updated.sources[1].announcements[0].readAt, '2026-12-24T00:00:00Z');
  assert.equal(updated.sources[2].announcements[0].localReadAt, undefined);
  // Pure helper: original cache response is not mutated.
  assert.equal(response.sources[0].announcements[0].localReadAt, undefined);
  assert.equal(response.sources[1].announcements[0].readAt, '2026-12-24T00:00:00Z');
  const indexed = indexAnnouncements(updated).items.find((item) => item.key === '1:5')!;
  assert.equal(indexed.localReadAt, localReadAt);
  assert.equal(indexed.readState, 'partial');
  assert.equal(indexed.unreadCount, 1);
});

test('months use the business timezone and preserve newest-first item order', () => {
  const { items } = indexAnnouncements({
    generatedAt: '',
    sources: [
      source(1, 1, [
        announcement(1, { createdAt: '2026-04-30T16:30:00Z', updatedAt: '2026-04-30T16:30:00Z' }),
        announcement(2, { createdAt: '2026-12-24T02:00:00+08:00', updatedAt: '2026-12-24T02:00:00+08:00' }),
        announcement(3, { createdAt: '2026-05-13T08:36:00+08:00', updatedAt: '2026-05-13T08:36:00+08:00' }),
      ]),
    ],
  });
  assert.equal(announcementMonthKey('2026-04-30T16:30:00Z', TZ), '2026-05');
  assert.equal(announcementMonthKey('2026-04-30T16:30:00Z', 'UTC'), '2026-04');
  const groups = groupAnnouncementsByMonth(items, TZ);
  assert.deepEqual(groups.map((group) => group.key), ['2026-12', '2026-05']);
  assert.deepEqual(groups[1].items.map((item) => item.id), [3, 1]);
  assert.deepEqual(groups[0], { key: '2026-12', year: '2026', month: '12', items: [items[0]] });
});

test('site options, receipt totals and site coverage keep upstream receipts independent of local reads', () => {
  const localReadAt = '2026-12-25T04:00:00Z';
  const { items } = indexAnnouncements({
    generatedAt: '',
    sources: [
      source(1, 2, [announcement(3, { readAt: '2026-12-24T00:00:00Z' })]),
      source(2, 1, [
        announcement(1, { readAt: '2026-12-24T00:00:00Z', localReadAt }),
        announcement(2),
      ]),
      source(3, 1, [announcement(1), announcement(2, { readAt: '2026-12-24T00:00:00Z' })]),
    ],
  });
  assert.deepEqual(announcementSiteOptions(items), [
    { siteId: 1, siteName: 'site-1' },
    { siteId: 2, siteName: 'site-2' },
  ]);
  assert.deepEqual(announcementReceiptTotals(items), { read: 3, total: 5, unread: 2, percent: 60 });
  const summaries = announcementSiteSummaries(items);
  const site1 = summaries.find((site) => site.siteId === 1)!;
  assert.equal(site1.accounts, 2);
  assert.equal(site1.totalReceipts, 4);
  assert.equal(site1.readReceipts, 2);
  assert.equal(site1.unreadReceipts, 2);
  // Both site-1 notices are pending here until item 1 gets a local read marker.
  assert.equal(site1.pending, 1);
  const beforeLocal = announcementSiteSummaries(indexAnnouncements({
    generatedAt: '',
    sources: [
      source(1, 2, [announcement(3, { readAt: '2026-12-24T00:00:00Z' })]),
      source(2, 1, [announcement(1, { readAt: '2026-12-24T00:00:00Z' }), announcement(2)]),
      source(3, 1, [announcement(1), announcement(2, { readAt: '2026-12-24T00:00:00Z' })]),
    ],
  }).items).find((site) => site.siteId === 1)!;
  assert.equal(beforeLocal.pending, 2);
  assert.equal(beforeLocal.unreadReceipts, 2);
  assert.equal(summaries[0].unreadReceipts >= summaries[summaries.length - 1].unreadReceipts, true);
});

test('route, menu, API client and namespace are wired for the chronicle page and local read endpoint', () => {
  const routes = readFileSync(join(srcRoot, 'app/routes.ts'), 'utf8');
  const app = readFileSync(join(srcRoot, 'app/App.tsx'), 'utf8');
  const shell = readFileSync(join(srcRoot, 'app/AppShell.tsx'), 'utf8');
  const uiKit = readFileSync(join(srcRoot, 'app/ui-kit.ts'), 'utf8');
  const endpoints = readFileSync(join(srcRoot, 'api/endpoints.ts'), 'utf8');
  const types = readFileSync(join(srcRoot, 'api/types.ts'), 'utf8');
  const page = readFileSync(join(srcRoot, 'features/announcements/AnnouncementsPage.tsx'), 'utf8');

  assert.ok(routes.includes("'/announcements': () => import('@/features/announcements/AnnouncementsPage')"));
  assert.ok(app.includes("const AnnouncementsPage = lazy(routeChunks['/announcements']);"));
  assert.ok(app.includes('<Route path="/announcements" element={<AnnouncementsPage />} />'));
  assert.ok(shell.includes("'/announcements': 'nav.announcements'"));
  assert.ok(shell.includes("key: '/announcements'"));
  assert.ok(uiKit.includes("route: '/announcements'"));
  assert.ok(endpoints.includes('announcements: () => get<AnnouncementListResponse>(`${ADMIN}/announcements`)'));
  assert.ok(endpoints.includes('markAnnouncementRead: (input: AnnouncementLocalReadInput) =>'));
  assert.ok(endpoints.includes('post<AnnouncementLocalReadResponse>(`${ADMIN}/announcements/read`, input)'));
  assert.ok(types.includes('localReadAt?: string;'));
  assert.ok(types.includes('export interface AnnouncementLocalReadResponse'));
  assert.ok(page.includes('api.announcements'));
  assert.ok(page.includes('api.markAnnouncementRead'));
  assert.ok(page.includes('applyAnnouncementLocalRead'));
  assert.ok(page.includes('renderAnnouncementHtml'));
  assert.ok(page.includes('renderAnnouncementInline'));
  assert.ok(page.includes('dangerouslySetInnerHTML={{ __html: html }}'));
  assert.equal(page.includes('dangerouslySetInnerHTML={{ __html: item.content'), false);
  assert.equal(page.includes('dangerouslySetInnerHTML={{ __html: item.title'), false);
  assert.equal(page.includes('http://'), false);
  assert.equal(page.includes('https://'), false);
  assert.equal(page.includes('@heroui/react'), false);
  assert.ok(page.includes("from 'antd'"));
});

test('chronicle filters and expanded item are URL-backed with announcement-prefixed parameters', () => {
  const page = readFileSync(join(srcRoot, 'features/announcements/AnnouncementsPage.tsx'), 'utf8');
  for (const key of ['announcementQ', 'announcementSite', 'announcementRead', 'announcementItem', 'announcementMonth']) {
    assert.ok(page.includes(`'${key}'`), `missing URL parameter ${key}`);
  }
  assert.equal(page.includes("page: 'announcementPage'"), false);
  assert.ok(page.includes('useSearchParams'));
  assert.ok(page.includes('setSearchParams((previous) => {'));
  assert.ok(page.includes('const next = new URLSearchParams(previous);'));
  assert.ok(page.includes('{ replace: true }'));
});

test('both locales ship the chronicle namespace, local-read wording and new error code', () => {
  const zh = JSON.parse(readFileSync(join(srcRoot, 'locales/zh-CN/announcements.json'), 'utf8'));
  const en = JSON.parse(readFileSync(join(srcRoot, 'locales/en-US/announcements.json'), 'utf8'));
  const keys = (value: unknown, prefix = ''): string[] => {
    if (value && typeof value === 'object') {
      return Object.entries(value).flatMap(([key, item]) => keys(item, prefix ? `${prefix}.${key}` : key));
    }
    return [prefix];
  };
  assert.deepEqual(keys(zh).sort(), keys(en).sort());
  for (const key of ['tags.localRead', 'timeline.localRead', 'timeline.localUnread', 'read.markFailed', 'coverage.title']) {
    const [group, leaf] = key.split('.');
    assert.equal(typeof zh[group][leaf], 'string', `zh missing ${key}`);
    assert.equal(typeof en[group][leaf], 'string', `en missing ${key}`);
  }
  const commonZh = JSON.parse(readFileSync(join(srcRoot, 'locales/zh-CN/common.json'), 'utf8'));
  const commonEn = JSON.parse(readFileSync(join(srcRoot, 'locales/en-US/common.json'), 'utf8'));
  assert.equal(commonZh.nav.announcements, '公告');
  assert.equal(commonEn.nav.announcements, 'Announcements');
  for (const language of ['zh-CN', 'en-US']) {
    const errors = JSON.parse(readFileSync(join(srcRoot, 'locales', language, 'errors.json'), 'utf8'));
    assert.equal(typeof errors.announcements_fetch_failed, 'string');
    assert.equal(typeof errors.invalid_announcement_read, 'string');
    assert.equal(typeof errors.announcements_unsupported, 'string');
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

test('title inline rendering is a narrow whitelist and plain snippets reuse the safe body pipeline', () => {
  assert.deepEqual(ANNOUNCEMENT_INLINE_TAGS, ['strong', 'b', 'em', 'i', 'del', 's', 'code', 'br']);
  for (const tag of ['a', 'img', 'script', 'iframe', 'svg', 'p', 'div']) {
    assert.equal(ANNOUNCEMENT_INLINE_TAGS.includes(tag), false, `${tag} must not be allowed in titles`);
  }
  const helper = readFileSync(join(srcRoot, 'features/announcements/announcement-markdown.ts'), 'utf8');
  assert.match(helper, /export function renderAnnouncementInline/);
  assert.match(helper, /marked\.parseInline\(content/);
  assert.match(helper, /ALLOWED_TAGS: ANNOUNCEMENT_INLINE_TAGS/);
  assert.match(helper, /ALLOWED_ATTR: \[\]/);
  assert.match(helper, /export function announcementPlainText/);
  assert.match(helper, /renderAnnouncementHtml\(content\)/);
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

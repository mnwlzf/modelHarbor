// FR-UI-040: pure grouping/filtering helpers for the read-only announcements page.
// A failed source is never folded into "no announcements"; it stays visible as unknown.

import type { AnnouncementListResponse, AnnouncementSource } from '@/api/types';

export const ANNOUNCEMENT_PAGE_SIZE = 6;

export type AnnouncementReadState = 'read' | 'unread' | 'partial';

export interface AnnouncementRecipient {
  accountId: number;
  accountName: string;
  readAt: string | null;
}

export interface AnnouncementView {
  key: string;
  id: number;
  siteId: number;
  siteName: string;
  title: string;
  content: string;
  notifyMode: string;
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
  updatedAt: string;
  recipients: AnnouncementRecipient[];
  unreadCount: number;
  readState: AnnouncementReadState;
}

export interface AnnouncementSourceFailure {
  accountId: number;
  accountName: string;
  siteId: number;
  siteName: string;
  errorCode: string;
}

export interface AnnouncementIndex {
  items: AnnouncementView[];
  failures: AnnouncementSourceFailure[];
  okSources: number;
  totalSources: number;
}

export interface AnnouncementFilter {
  q: string;
  siteId: number | null;
  unreadOnly: boolean;
}

export interface AnnouncementSiteOption {
  siteId: number;
  siteName: string;
}

function timestamp(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function readStateOf(recipients: AnnouncementRecipient[]): AnnouncementReadState {
  const unread = recipients.filter((recipient) => recipient.readAt === null).length;
  if (unread === 0) return 'read';
  if (unread === recipients.length) return 'unread';
  return 'partial';
}

// Group the same upstream announcement (same site + id) once, with each account's read state.
export function indexAnnouncements(response: AnnouncementListResponse): AnnouncementIndex {
  const byKey = new Map<string, AnnouncementView>();
  const failures: AnnouncementSourceFailure[] = [];
  let okSources = 0;

  for (const source of response.sources ?? []) {
    if (source.status !== 'ok') {
      failures.push({
        accountId: source.accountId,
        accountName: source.accountName,
        siteId: source.siteId,
        siteName: source.siteName,
        errorCode: source.errorCode || 'announcements_fetch_failed',
      });
      continue;
    }
    okSources += 1;
    for (const item of source.announcements ?? []) {
      const key = `${source.siteId}:${item.id}`;
      let group = byKey.get(key);
      if (!group) {
        group = {
          key,
          id: item.id,
          siteId: source.siteId,
          siteName: source.siteName,
          title: item.title,
          content: item.content,
          notifyMode: item.notifyMode,
          startsAt: item.startsAt ?? null,
          endsAt: item.endsAt ?? null,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
          recipients: [],
          unreadCount: 0,
          readState: 'read',
        };
        byKey.set(key, group);
      }
      if (!group.recipients.some((recipient) => recipient.accountId === source.accountId)) {
        group.recipients.push({
          accountId: source.accountId,
          accountName: source.accountName,
          readAt: item.readAt ?? null,
        });
      }
    }
  }

  const items = [...byKey.values()];
  for (const item of items) {
    item.recipients.sort((a, b) => a.accountId - b.accountId);
    item.unreadCount = item.recipients.filter((recipient) => recipient.readAt === null).length;
    item.readState = readStateOf(item.recipients);
  }
  items.sort((a, b) => timestamp(b.createdAt) - timestamp(a.createdAt) || b.id - a.id);
  failures.sort((a, b) => a.siteId - b.siteId || a.accountId - b.accountId);

  return { items, failures, okSources, totalSources: response.sources?.length ?? 0 };
}

export function filterAnnouncements(
  items: AnnouncementView[],
  filter: AnnouncementFilter,
): AnnouncementView[] {
  const needle = filter.q.trim().toLocaleLowerCase();
  return items.filter((item) => {
    if (filter.siteId !== null && item.siteId !== filter.siteId) return false;
    if (filter.unreadOnly && item.unreadCount === 0) return false;
    if (!needle) return true;
    const haystack = [
      item.title,
      item.content,
      item.siteName,
      ...item.recipients.map((recipient) => recipient.accountName),
    ];
    return haystack.some((value) => value.toLocaleLowerCase().includes(needle));
  });
}

export function announcementSiteOptions(items: AnnouncementView[]): AnnouncementSiteOption[] {
  const sites = new Map<number, AnnouncementSiteOption>();
  for (const item of items) {
    if (!sites.has(item.siteId)) sites.set(item.siteId, { siteId: item.siteId, siteName: item.siteName });
  }
  return [...sites.values()].sort((a, b) => a.siteName.localeCompare(b.siteName) || a.siteId - b.siteId);
}

export function announcementPageCount(total: number, pageSize = ANNOUNCEMENT_PAGE_SIZE): number {
  if (!Number.isFinite(total) || total <= 0) return 1;
  return Math.max(1, Math.ceil(total / pageSize));
}

export function clampAnnouncementPage(page: number, total: number, pageSize = ANNOUNCEMENT_PAGE_SIZE): number {
  if (!Number.isFinite(page) || page < 1) return 1;
  return Math.min(Math.trunc(page), announcementPageCount(total, pageSize));
}

export function announcementPageSlice(
  items: AnnouncementView[],
  page: number,
  pageSize = ANNOUNCEMENT_PAGE_SIZE,
): AnnouncementView[] {
  const safePage = clampAnnouncementPage(page, items.length, pageSize);
  return items.slice((safePage - 1) * pageSize, safePage * pageSize);
}

export function isAnnouncementSourceOk(source: AnnouncementSource): boolean {
  return source.status === 'ok';
}

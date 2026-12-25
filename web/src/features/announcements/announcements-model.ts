// FR-UP-044 / FR-UP-045 / FR-UI-040: pure grouping/filtering helpers for announcements.
// Upstream account receipts (readState/unreadCount) and the local ModelHarbor read marker
// (localReadAt) are separate facts. A failed source stays unknown, never "no announcements".

import type {
  AnnouncementItem,
  AnnouncementListResponse,
  AnnouncementSource,
} from '@/api/types';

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
  /** Upstream account receipts only: number of visible accounts with read_at empty. */
  unreadCount: number;
  /** Upstream receipt rollup only: read / unread / partial across visible accounts. */
  readState: AnnouncementReadState;
  /** FR-UP-045: when the ModelHarbor admin first opened it locally; null = not opened here. */
  localReadAt: string | null;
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

export interface AnnouncementMonthGroup {
  key: string;
  year: string;
  month: string;
  items: AnnouncementView[];
}

export interface AnnouncementSiteSummary {
  siteId: number;
  siteName: string;
  items: AnnouncementView[];
  accounts: number;
  unreadReceipts: number;
  totalReceipts: number;
  readReceipts: number;
  pending: number;
  latestCreatedAt: number;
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

// FR-UP-045: localReadAt is a project-local marker. Upstream readAt remains untouched.
function laterLocalRead(current: string | null, incoming: string | undefined): string | null {
  if (!incoming) return current;
  if (!current) return incoming;
  return timestamp(incoming) > timestamp(current) ? incoming : current;
}

// Group the same upstream announcement (same site + id) once, with each account's receipt
// and the independent local read timestamp attached to every source copy by the API.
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
          localReadAt: item.localReadAt ?? null,
        };
        byKey.set(key, group);
      } else {
        group.localReadAt = laterLocalRead(group.localReadAt, item.localReadAt);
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

// FR-UP-045 / FR-UI-040: the admin's effective unread state.
// Upstream already marks it fully read, or this project has a local read marker.
export function isAnnouncementPending(item: AnnouncementView): boolean {
  return item.localReadAt === null && item.readState !== 'read';
}

export function announcementReadOrigin(item: AnnouncementView): 'local' | 'upstream' | 'unread' {
  if (item.localReadAt !== null) return 'local';
  if (item.readState === 'read') return 'upstream';
  return 'unread';
}

export function filterAnnouncements(
  items: AnnouncementView[],
  filter: AnnouncementFilter,
): AnnouncementView[] {
  const needle = filter.q.trim().toLocaleLowerCase();
  return items.filter((item) => {
    if (filter.siteId !== null && item.siteId !== filter.siteId) return false;
    if (filter.unreadOnly && !isAnnouncementPending(item)) return false;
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

export function isAnnouncementSourceOk(source: AnnouncementSource): boolean {
  return source.status === 'ok';
}

// FR-UP-045: optimistic-free cache enrichment after POST /announcements/read succeeds.
// Every source copy of the same (siteId,id) receives the same localReadAt.
export function applyAnnouncementLocalRead(
  response: AnnouncementListResponse,
  siteId: number,
  id: number,
  localReadAt: string,
): AnnouncementListResponse {
  return {
    ...response,
    sources: response.sources.map((source) => {
      if (source.siteId !== siteId) return source;
      let changed = false;
      const announcements: AnnouncementItem[] = source.announcements.map((item) => {
        if (item.id !== id || item.localReadAt === localReadAt) return item;
        changed = true;
        return { ...item, localReadAt };
      });
      return changed ? { ...source, announcements } : source;
    }),
  };
}

function zonedYearMonth(value: string, timeZone: string): { year: string; month: string } | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value ?? '';
  const month = parts.find((part) => part.type === 'month')?.value ?? '';
  return year && month ? { year, month } : null;
}

export function announcementMonthKey(value: string, timeZone: string): string | null {
  const parts = zonedYearMonth(value, timeZone);
  return parts ? `${parts.year}-${parts.month}` : null;
}

// Preserves the input order (the index is already newest-first) and returns newest month first.
export function groupAnnouncementsByMonth(
  items: AnnouncementView[],
  timeZone: string,
): AnnouncementMonthGroup[] {
  const groups = new Map<string, AnnouncementMonthGroup>();
  for (const item of items) {
    const parts = zonedYearMonth(item.createdAt, timeZone);
    if (!parts) continue;
    const key = `${parts.year}-${parts.month}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, year: parts.year, month: parts.month, items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  return [...groups.values()];
}

export function announcementReceiptTotals(items: AnnouncementView[]): {
  read: number;
  total: number;
  unread: number;
  percent: number;
} {
  let read = 0;
  let total = 0;
  for (const item of items) {
    total += item.recipients.length;
    read += item.recipients.length - item.unreadCount;
  }
  return {
    read,
    total,
    unread: total - read,
    percent: total > 0 ? Math.round((read / total) * 100) : 0,
  };
}

export function announcementSiteSummaries(items: AnnouncementView[]): AnnouncementSiteSummary[] {
  const bySite = new Map<number, { siteId: number; siteName: string; items: AnnouncementView[]; accounts: Set<number> }>();
  for (const item of items) {
    let group = bySite.get(item.siteId);
    if (!group) {
      group = { siteId: item.siteId, siteName: item.siteName, items: [], accounts: new Set() };
      bySite.set(item.siteId, group);
    }
    group.items.push(item);
    for (const recipient of item.recipients) group.accounts.add(recipient.accountId);
  }
  return [...bySite.values()].map((group) => {
    const receipts = announcementReceiptTotals(group.items);
    return {
      siteId: group.siteId,
      siteName: group.siteName,
      items: group.items,
      accounts: group.accounts.size,
      unreadReceipts: receipts.unread,
      totalReceipts: receipts.total,
      readReceipts: receipts.read,
      pending: group.items.filter(isAnnouncementPending).length,
      latestCreatedAt: group.items.reduce((latest, item) => Math.max(latest, timestamp(item.createdAt)), 0),
    };
  }).sort((a, b) => (b.unreadReceipts - a.unreadReceipts)
    || (b.latestCreatedAt - a.latestCreatedAt)
    || (a.siteId - b.siteId));
}

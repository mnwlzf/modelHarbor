// FR-UP-044 / FR-UP-045 / FR-UI-040: the announcements chronicle.
// Reads upstream notices through the local admin API only. Expanding a notice records a
// ModelHarbor-local read marker (POST /announcements/read); it never marks anything read
// in Sub2API and never changes the upstream per-account receipts shown in the timeline.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  App,
  Button,
  Empty,
  Input,
  Segmented,
  Skeleton,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  ArrowRightOutlined,
  BarsOutlined,
  BellOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  CloseOutlined,
  DownOutlined,
  FileTextOutlined,
  HistoryOutlined,
  LockOutlined,
  MutedOutlined,
  ReloadOutlined,
  SearchOutlined,
  SyncOutlined,
  UpOutlined,
} from '@ant-design/icons';
import { api } from '@/api/endpoints';
import type { AnnouncementListResponse, AnnouncementLocalReadResponse } from '@/api/types';
import { PageToolbar } from '@/app/page-toolbar';
import { useRuntime } from '@/app/runtime';
import { codeText, errorText } from '@/lib/errors';
import { DASH, formatDateTime } from '@/lib/format';
import {
  announcementMonthKey,
  announcementReceiptTotals,
  announcementReadOrigin,
  announcementSiteOptions,
  announcementSiteSummaries,
  applyAnnouncementLocalRead,
  filterAnnouncements,
  groupAnnouncementsByMonth,
  indexAnnouncements,
  isAnnouncementPending,
  type AnnouncementView,
} from './announcements-model';
import {
  announcementPlainText,
  renderAnnouncementHtml,
  renderAnnouncementInline,
} from './announcement-markdown';
import './AnnouncementsPage.css';

const PARAM = {
  q: 'announcementQ',
  site: 'announcementSite',
  read: 'announcementRead',
  item: 'announcementItem',
  month: 'announcementMonth',
} as const;

const EMPTY_RESPONSE: AnnouncementListResponse = { generatedAt: '', sources: [] };
const ACCENT_COUNT = 5;

type ReadFilter = 'all' | 'unread';

interface MarkReadVariables {
  siteId: number;
  id: number;
  key: string;
}

function siteAccent(siteId: number): string {
  const index = ((Math.max(1, Math.trunc(siteId)) - 1) % ACCENT_COUNT) + 1;
  return `mh-ann-accent-${index}`;
}

function accountInitial(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toUpperCase() : '?';
}

function AnnouncementBody({ content }: { content: string }) {
  const html = useMemo(() => renderAnnouncementHtml(content), [content]);
  return <div className="mh-ann-prose" dangerouslySetInnerHTML={{ __html: html }} />;
}

function AnnouncementTitle({ title }: { title: string }) {
  const html = useMemo(() => renderAnnouncementInline(title), [title]);
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}

export default function AnnouncementsPage() {
  const { t, i18n } = useTranslation(['announcements', 'common']);
  const { message } = App.useApp();
  const { timeZone } = useRuntime();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';

  const [retainedKeys, setRetainedKeys] = useState<string[]>([]);
  const [locateTarget, setLocateTarget] = useState<{ key: string; nonce: number } | null>(null);
  const markInFlight = useRef<Set<string>>(new Set());
  const listRef = useRef<HTMLDivElement | null>(null);

  const query = useQuery({
    queryKey: ['announcements'],
    queryFn: api.announcements,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const index = useMemo(() => indexAnnouncements(query.data ?? EMPTY_RESPONSE), [query.data]);
  const items = index.items;

  const markRead = useMutation<AnnouncementLocalReadResponse, Error, MarkReadVariables>({
    mutationFn: ({ siteId, id }) => api.markAnnouncementRead({ siteId, id }),
    onSuccess: (data, variables) => {
      queryClient.setQueryData<AnnouncementListResponse>(['announcements'], (current) => (
        current ? applyAnnouncementLocalRead(current, variables.siteId, variables.id, data.localReadAt) : current
      ));
    },
    onError: (error, variables) => {
      setRetainedKeys((previous) => previous.filter((key) => key !== variables.key));
      message.error(t('read.markFailed', { reason: errorText(error) }));
    },
    onSettled: (_data, _error, variables) => {
      markInFlight.current.delete(variables.key);
    },
  });

  const q = searchParams.get(PARAM.q) ?? '';
  const rawSite = searchParams.get(PARAM.site);
  const siteId = rawSite && /^\d+$/.test(rawSite) && Number(rawSite) > 0 ? Number(rawSite) : null;
  const readFilter: ReadFilter = searchParams.get(PARAM.read) === 'unread' ? 'unread' : 'all';
  const unreadOnly = readFilter === 'unread';
  const rawMonth = searchParams.get(PARAM.month);
  const requestedMonth = rawMonth && /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : null;
  const rawItem = searchParams.get(PARAM.item);

  const sites = useMemo(() => announcementSiteOptions(items), [items]);
  const pendingItems = useMemo(() => items.filter(isAnnouncementPending), [items]);
  const receiptTotals = useMemo(() => announcementReceiptTotals(items), [items]);
  const siteSummaries = useMemo(() => announcementSiteSummaries(items), [items]);
  const snippets = useMemo(
    () => new Map(items.map((item) => [item.key, announcementPlainText(item.content)])),
    [items],
  );

  // Month index reflects search/site/read filters but ignores the month filter itself.
  const monthBase = useMemo(
    () => filterAnnouncements(items, { q, siteId, unreadOnly }),
    [items, q, siteId, unreadOnly],
  );
  const monthGroups = useMemo(
    () => groupAnnouncementsByMonth(monthBase, timeZone),
    [monthBase, timeZone],
  );
  const month = requestedMonth && monthGroups.some((group) => group.key === requestedMonth)
    ? requestedMonth
    : null;
  const ascendingMonths = useMemo(
    () => monthGroups.slice().sort((a, b) => a.key.localeCompare(b.key)),
    [monthGroups],
  );

  // Segmented counts ignore the read filter but respect search/site/month.
  const countScope = useMemo(() => {
    const scoped = filterAnnouncements(items, { q, siteId, unreadOnly: false });
    return month === null
      ? scoped
      : scoped.filter((item) => announcementMonthKey(item.createdAt, timeZone) === month);
  }, [items, q, siteId, month, timeZone]);
  const counts = useMemo(() => ({
    all: countScope.length,
    unread: countScope.filter(isAnnouncementPending).length,
  }), [countScope]);

  const visibleItems = useMemo(() => {
    const scoped = filterAnnouncements(items, { q, siteId, unreadOnly: false }).filter(
      (item) => month === null || announcementMonthKey(item.createdAt, timeZone) === month,
    );
    return scoped.filter((item) => !unreadOnly || isAnnouncementPending(item) || retainedKeys.includes(item.key));
  }, [items, q, siteId, month, timeZone, unreadOnly, retainedKeys]);
  const visibleGroups = useMemo(
    () => groupAnnouncementsByMonth(visibleItems, timeZone),
    [visibleItems, timeZone],
  );
  const expandedItem = rawItem ? visibleItems.find((item) => item.key === rawItem) : undefined;
  const expandedKey = expandedItem?.key ?? null;

  const allFailed = index.totalSources > 0 && index.okSources === 0 && index.failures.length > 0;
  const noSources = index.totalSources === 0;
  const hasFilters = q.trim() !== '' || siteId !== null || unreadOnly || month !== null;

  // Opening an announcement records "read here" once. Upstream account receipts stay untouched.
  useEffect(() => {
    if (!expandedItem || expandedItem.localReadAt || markInFlight.current.has(expandedItem.key)) return;
    markInFlight.current.add(expandedItem.key);
    if (unreadOnly && isAnnouncementPending(expandedItem)) {
      setRetainedKeys((previous) => (previous.includes(expandedItem.key) ? previous : [...previous, expandedItem.key]));
    }
    markRead.mutate({ siteId: expandedItem.siteId, id: expandedItem.id, key: expandedItem.key });
    // markRead is intentionally omitted: its callbacks change identity each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedItem?.key, expandedItem?.localReadAt, unreadOnly]);

  useEffect(() => {
    if (!locateTarget) return undefined;
    const element = listRef.current?.querySelector<HTMLElement>(`[data-ann-key="${locateTarget.key}"]`);
    if (!element) return undefined;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    element.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    const timer = window.setTimeout(() => setLocateTarget(null), 1650);
    return () => window.clearTimeout(timer);
  }, [locateTarget]);

  const formatAt = (value: string | null | undefined) => formatDateTime(value, locale, timeZone);

  const updateParams = (mutate: (params: URLSearchParams) => void) => {
    // FR-UI-004: resolve against the latest params so same-tick writes never overwrite.
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      mutate(next);
      next.delete('announcementPage');
      return next;
    }, { replace: true });
  };

  const resetTransient = () => {
    setRetainedKeys([]);
    setLocateTarget(null);
  };

  const setQuery = (value: string) => {
    resetTransient();
    updateParams((params) => {
      if (value) params.set(PARAM.q, value);
      else params.delete(PARAM.q);
      params.delete(PARAM.item);
    });
  };

  const setSiteFilter = (value: number | null) => {
    resetTransient();
    updateParams((params) => {
      if (value === null) params.delete(PARAM.site);
      else params.set(PARAM.site, String(value));
      params.delete(PARAM.item);
    });
  };

  const setReadFilter = (value: string) => {
    resetTransient();
    updateParams((params) => {
      if (value === 'unread') params.set(PARAM.read, 'unread');
      else params.delete(PARAM.read);
      params.delete(PARAM.item);
    });
  };

  const toggleMonth = (key: string) => {
    resetTransient();
    updateParams((params) => {
      if (month === key) params.delete(PARAM.month);
      else params.set(PARAM.month, key);
      params.delete(PARAM.item);
    });
  };

  const clearFilters = () => {
    resetTransient();
    updateParams((params) => {
      params.delete(PARAM.q);
      params.delete(PARAM.site);
      params.delete(PARAM.read);
      params.delete(PARAM.month);
      params.delete(PARAM.item);
    });
  };

  const toggleExpanded = (item: AnnouncementView) => {
    if (expandedKey === item.key) {
      setRetainedKeys((previous) => previous.filter((key) => key !== item.key));
      updateParams((params) => params.delete(PARAM.item));
      return;
    }
    updateParams((params) => params.set(PARAM.item, item.key));
  };

  const locatePending = () => {
    const target = pendingItems[0];
    if (!target) return;
    resetTransient();
    updateParams((params) => {
      params.delete(PARAM.q);
      params.delete(PARAM.site);
      params.delete(PARAM.read);
      params.delete(PARAM.month);
      params.set(PARAM.item, target.key);
    });
    setLocateTarget({ key: target.key, nonce: Date.now() });
  };

  const readTag = (item: AnnouncementView) => {
    const origin = announcementReadOrigin(item);
    if (origin === 'local') {
      return <Tag className="mh-ann-tag is-local" icon={<CheckCircleOutlined />}>{t('tags.localRead')}</Tag>;
    }
    if (origin === 'upstream') {
      return <Tag className="mh-ann-tag is-upstream" icon={<CheckOutlined />}>{t('tags.upstreamRead')}</Tag>;
    }
    return <Tag className="mh-ann-tag is-unread" icon={<ClockCircleOutlined />}>{t('tags.unread')}</Tag>;
  };

  const notifyTag = (item: AnnouncementView) => (
    item.notifyMode === 'popup'
      ? <Tag className="mh-ann-tag is-popup" icon={<BellOutlined />}>{t('tags.popup')}</Tag>
      : <Tag className="mh-ann-tag is-silent" icon={<MutedOutlined />}>{t('tags.silent')}</Tag>
  );

  const sourceHealthText = index.failures.length === 0
    ? t('coverage.sourcesOk', { ok: index.okSources, total: index.totalSources })
    : t('coverage.sourcesFailed', { count: index.failures.length });
  const summaryHealthText = index.failures.length === 0
    ? t('summary.readNote', {
      read: receiptTotals.read,
      total: receiptTotals.total,
      ok: index.okSources,
      sources: index.totalSources,
    })
    : t('summary.readNoteFailed', {
      read: receiptTotals.read,
      total: receiptTotals.total,
      failed: index.failures.length,
    });
  const earliest = items.length > 0 ? formatAt(items[items.length - 1].createdAt).slice(0, 10) : DASH;
  const latest = items.length > 0 ? formatAt(items[0].createdAt).slice(0, 10) : DASH;

  return (
    <div className="mh-ann-page">
      <PageToolbar>
        <Tooltip title={t('page.refresh')}>
          <Button
            aria-label={t('page.refresh')}
            icon={<ReloadOutlined spin={query.isFetching} />}
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          />
        </Tooltip>
      </PageToolbar>

      <header className="mh-ann-head">
        <div className="mh-ann-heading">
          <span className="mh-ann-title-mark" aria-hidden="true"><HistoryOutlined /></span>
          <div>
            <Typography.Title level={3} className="mh-ann-title">{t('page.title')}</Typography.Title>
            <Typography.Text type="secondary" className="mh-ann-sub">{t('page.subtitle')}</Typography.Text>
          </div>
        </div>
        <div className="mh-ann-head-meta">
          {query.data ? (
            <span className="mh-ann-updated">
              {t('page.updatedAt', { time: formatAt(query.data.generatedAt) })}
            </span>
          ) : null}
          <span className="mh-ann-source-hint">{t('page.sourceHint')}</span>
        </div>
      </header>

      {query.isPending ? (
        <div className="mh-ann-loading" role="status">
          <Typography.Text type="secondary">{t('state.loading')}</Typography.Text>
          <Skeleton active paragraph={{ rows: 6 }} />
        </div>
      ) : null}

      {query.isError ? (
        <Alert
          type="error"
          showIcon
          message={t('state.errorTitle')}
          description={(
            <div>
              <Typography.Text>{t('state.errorDescription')}</Typography.Text>
              <br />
              <Typography.Text type="secondary">{errorText(query.error)}</Typography.Text>
            </div>
          )}
          action={<Button size="small" onClick={() => void query.refetch()}>{t('actions.retry')}</Button>}
        />
      ) : null}

      {query.data && noSources ? (
        <Empty
          className="mh-ann-empty"
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={(
            <div>
              <Typography.Text strong>{t('state.noSourceTitle')}</Typography.Text>
              <br />
              <Typography.Text type="secondary">{t('state.noSourceDescription')}</Typography.Text>
            </div>
          )}
        >
          <Button type="primary" onClick={() => navigate('/upstream/accounts')}>{t('state.gotoAccounts')}</Button>
        </Empty>
      ) : null}

      {query.data && index.failures.length > 0 ? (
        <Alert
          type={index.okSources === 0 ? 'error' : 'warning'}
          showIcon
          message={t(index.okSources === 0 ? 'state.allFailedTitle' : 'state.partialTitle')}
          description={(
            <div>
              <Typography.Text>
                {t(index.okSources === 0 ? 'state.allFailedDescription' : 'state.partialDescription')}
              </Typography.Text>
              <ul className="mh-ann-failures">
                {index.failures.map((failure) => (
                  <li key={`${failure.siteId}-${failure.accountId}`} className="mh-ann-failure-row">
                    <Typography.Text strong>{failure.accountName}</Typography.Text>
                    <Tag>{failure.siteName}</Tag>
                    <Typography.Text type="secondary">#{failure.accountId}</Typography.Text>
                    <Typography.Text>{codeText(failure.errorCode)}</Typography.Text>
                  </li>
                ))}
              </ul>
            </div>
          )}
        />
      ) : null}

      {query.data && !noSources && !allFailed ? (
        <>
          <section className="mh-ann-strip" aria-label={t('summary.aria')}>
            <div className="mh-ann-total">
              <span className="mh-ann-total-number">{items.length}</span>
              <div>
                <div className="mh-ann-total-label">{t('summary.totalUnit', { sites: sites.length })}</div>
                <div className="mh-ann-total-sub">{earliest} — {latest}</div>
              </div>
            </div>
            {ascendingMonths.length > 0 ? (
              <div className="mh-ann-months" role="group" aria-label={t('summary.monthIndexAria')}>
                {ascendingMonths.map((group) => (
                  <Button
                    key={group.key}
                    type="text"
                    data-month={group.key}
                    className={`mh-ann-month${month === group.key ? ' is-active' : ''}`}
                    aria-pressed={month === group.key}
                    title={t('summary.monthNodeTitle', {
                      year: group.year,
                      month: Number(group.month),
                      count: group.items.length,
                    })}
                    onClick={() => toggleMonth(group.key)}
                  >
                    <span className="mh-ann-month-label">
                      {t('summary.monthLabel', { month: Number(group.month) })}
                      <em>{group.year}</em>
                    </span>
                    <span className="mh-ann-month-dots" aria-hidden="true">
                      {group.items.map((item) => (
                        <i key={item.key} className={`mh-ann-month-dot ${siteAccent(item.siteId)}`} />
                      ))}
                    </span>
                    <span className="mh-ann-month-count">{t('summary.monthCount', { count: group.items.length })}</span>
                  </Button>
                ))}
              </div>
            ) : (
              <div className="mh-ann-months-empty">{t('summary.emptyMonths')}</div>
            )}
            <div className="mh-ann-strip-side">
              {pendingItems.length > 0 ? (
                <Tooltip title={t('summary.locateHint')}>
                  <Button type="text" className="mh-ann-locate" onClick={locatePending}>
                    <BellOutlined />
                    <span><b>{pendingItems.length}</b> {t('summary.pendingUnit')}</span>
                    <ArrowRightOutlined />
                  </Button>
                </Tooltip>
              ) : (
                <span className="mh-ann-all-read"><CheckCircleOutlined /> {t('summary.allRead')}</span>
              )}
              <span className={`mh-ann-health${index.failures.length > 0 ? ' is-warn' : ''}`}>
                <i /> {summaryHealthText}
              </span>
            </div>
          </section>

          {items.length > 0 ? (
            <section className="mh-ann-controls" aria-label={t('filters.statusAria')}>
              <Input
                allowClear
                value={q}
                onChange={(event) => setQuery(event.target.value)}
                prefix={<SearchOutlined />}
                placeholder={t('filters.search')}
                aria-label={t('filters.searchAria')}
                className="mh-ann-search"
              />
              <div className="mh-ann-controls-right">
                <Segmented
                  className="mh-ann-seg"
                  aria-label={t('filters.statusAria')}
                  value={readFilter}
                  options={[
                    { value: 'all', label: `${t('filters.all')} ${counts.all}` },
                    { value: 'unread', label: `${t('filters.unread')} ${counts.unread}` },
                  ]}
                  onChange={(value) => setReadFilter(String(value))}
                />
                {hasFilters ? (
                  <Button
                    type="text"
                    className="mh-ann-clear"
                    icon={<CloseOutlined />}
                    onClick={clearFilters}
                  >
                    {t('filters.clear')}
                  </Button>
                ) : null}
              </div>
            </section>
          ) : null}

          <div className="mh-ann-grid">
            <section className="mh-ann-main" aria-label={t('timeline.regionAria')}>
              <div className="mh-ann-list" ref={listRef}>
                {visibleGroups.length === 0 ? (
                  <div className="mh-ann-empty-card">
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={(
                        <div>
                          <Typography.Text strong>
                            {items.length === 0
                              ? t(index.failures.length > 0 ? 'state.sourceUnknownTitle' : 'state.emptyTitle')
                              : t('state.noMatchTitle')}
                          </Typography.Text>
                          <br />
                          <Typography.Text type="secondary">
                            {items.length === 0
                              ? (index.failures.length > 0
                                ? t('state.sourceUnknownDescription', { count: index.failures.length })
                                : t('state.emptyDescription'))
                              : t('state.noMatchDescription')}
                          </Typography.Text>
                        </div>
                      )}
                    >
                      {items.length > 0 && hasFilters ? (
                        <Button onClick={clearFilters}>{t('filters.clear')}</Button>
                      ) : null}
                    </Empty>
                  </div>
                ) : visibleGroups.map((group) => (
                  <section
                    key={group.key}
                    className="mh-ann-month-group"
                    aria-label={t('timeline.monthLabel', { year: group.year, month: Number(group.month) })}
                  >
                    <div className="mh-ann-month-head">
                      <span className="mh-ann-month-name">
                        {t('timeline.monthLabel', { year: group.year, month: Number(group.month) })}
                      </span>
                      <span className="mh-ann-month-rule-count">
                        {t('timeline.monthCount', { count: group.items.length })}
                      </span>
                      <span className="mh-ann-month-rule" />
                    </div>
                    <div className="mh-ann-entries">
                      {group.items.map((item) => {
                        const expanded = expandedKey === item.key;
                        const pending = isAnnouncementPending(item);
                        const receipts = item.recipients.length - item.unreadCount;
                        const stamp = formatAt(item.createdAt);
                        const matched = /^(\d{4}\/\d{2}\/\d{2}) (\d{2}:\d{2})/.exec(stamp);
                        const day = matched ? matched[1].slice(-2) : DASH;
                        const time = matched ? matched[2] : DASH;
                        const updatedDiff = Math.abs(Date.parse(item.updatedAt) - Date.parse(item.createdAt));
                        const validityStart = item.startsAt ? formatAt(item.startsAt) : t('timeline.validityImmediate');
                        const validityEnd = item.endsAt ? formatAt(item.endsAt) : t('timeline.validityNever');
                        const validityText = t('timeline.validity', {
                          range: t('timeline.validityRange', { start: validityStart, end: validityEnd }),
                        });
                        const bodyId = `mh-ann-body-${item.key}`;
                        return (
                          <article
                            key={item.key}
                            data-ann-key={item.key}
                            className={`mh-ann-entry ${siteAccent(item.siteId)}${expanded ? ' is-expanded' : ''}${pending ? ' is-pending' : ''}${locateTarget?.key === item.key ? ' is-located' : ''}`}
                          >
                            <div className="mh-ann-date" aria-hidden="true">
                              <span className="mh-ann-day">{day}</span>
                              <span className="mh-ann-time">{time}</span>
                            </div>
                            <div className="mh-ann-rail" aria-hidden="true"><span className="mh-ann-dot" /></div>
                            <div className="mh-ann-body">
                              <div className="mh-ann-card">
                                <Button
                                  type="text"
                                  className="mh-ann-entry-head"
                                  aria-expanded={expanded}
                                  aria-controls={bodyId}
                                  onClick={() => toggleExpanded(item)}
                                >
                                  <span className="mh-ann-entry-main">
                                    <span className="mh-ann-entry-meta">
                                      <span className="mh-ann-site"><i />{item.siteName}</span>
                                      {readTag(item)}
                                      {notifyTag(item)}
                                      {retainedKeys.includes(item.key) && !pending ? (
                                        <Tag className="mh-ann-tag is-retained">{t('timeline.retained')}</Tag>
                                      ) : null}
                                    </span>
                                    <span className="mh-ann-entry-title"><AnnouncementTitle title={item.title} /></span>
                                    <span className="mh-ann-snippet">{snippets.get(item.key) ?? ''}</span>
                                  </span>
                                  <span className="mh-ann-toggle">
                                    <span>{expanded ? t('timeline.collapse') : t('timeline.expand')}</span>
                                    {expanded ? <UpOutlined /> : <DownOutlined />}
                                  </span>
                                </Button>
                                <div className="mh-ann-expanded" id={bodyId} hidden={!expanded}>
                                  {expanded ? (
                                    <div className="mh-ann-expanded-inner">
                                      <div className="mh-ann-detail-meta">
                                        <span className="mh-ann-detail-item">
                                          <ClockCircleOutlined />
                                          <span>{t('timeline.published', { time: formatAt(item.createdAt) })}</span>
                                        </span>
                                        {updatedDiff >= 1000 ? (
                                          <span className="mh-ann-detail-item is-updated">
                                            <SyncOutlined />
                                            <span>{t('timeline.updated', { time: formatAt(item.updatedAt) })}</span>
                                          </span>
                                        ) : null}
                                        <span className="mh-ann-detail-item">
                                          <BellOutlined />
                                          <span>{validityText}</span>
                                        </span>
                                      </div>
                                      <AnnouncementBody content={item.content} />
                                      <div className="mh-ann-receipts" aria-label={t('timeline.receipts')}>
                                        <div className="mh-ann-receipts-head">
                                          <span className="mh-ann-receipts-title">
                                            <FileTextOutlined />
                                            <span>{t('timeline.receipts')}</span>
                                          </span>
                                          <span className={`mh-ann-local-state ${item.localReadAt ? 'is-read' : 'is-unread'}`}>
                                            {item.localReadAt ? <CheckCircleOutlined /> : <ClockCircleOutlined />}
                                            <span>
                                              {item.localReadAt
                                                ? t('timeline.localRead', { time: formatAt(item.localReadAt) })
                                                : t('timeline.localUnread')}
                                            </span>
                                          </span>
                                        </div>
                                        <div className="mh-ann-receipt-list">
                                          {item.recipients.map((recipient) => {
                                            const recipientUnread = recipient.readAt === null;
                                            const status = recipientUnread
                                              ? t('timeline.recipientUnread')
                                              : t('timeline.recipientRead', { time: formatAt(recipient.readAt) });
                                            return (
                                              <span
                                                key={recipient.accountId}
                                                className={`mh-ann-receipt${recipientUnread ? ' is-unread' : ''}`}
                                                title={`${recipient.accountName} #${recipient.accountId} · ${status}`}
                                              >
                                                <span className="mh-ann-receipt-avatar">{accountInitial(recipient.accountName)}</span>
                                                <span className="mh-ann-receipt-name">{recipient.accountName}</span>
                                                {recipientUnread ? <BellOutlined /> : <CheckCircleOutlined />}
                                                <span>{status}</span>
                                              </span>
                                            );
                                          })}
                                          <span className="mh-ann-receipt-count">
                                            {t('timeline.receiptCount', { read: receipts, total: item.recipients.length })}
                                          </span>
                                        </div>
                                      </div>
                                    </div>
                                  ) : null}
                                </div>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            </section>

            <aside className="mh-ann-aside" aria-label={t('coverage.aria')}>
              <section className="mh-ann-ledger">
                <div className="mh-ann-ledger-head">
                  <div>
                    <div className="mh-ann-ledger-kicker"><BarsOutlined /><span>{t('coverage.kicker')}</span></div>
                    <Typography.Title level={5} className="mh-ann-ledger-title">{t('coverage.title')}</Typography.Title>
                  </div>
                  <span className="mh-ann-ledger-percent">{receiptTotals.percent}%</span>
                </div>
                <div
                  className="mh-ann-ledger-bar"
                  role="progressbar"
                  aria-label={t('coverage.percentAria')}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={receiptTotals.percent}
                >
                  <i style={{ width: `${receiptTotals.percent}%` }} />
                </div>
                <div className="mh-ann-ledger-note">
                  {t('coverage.note', {
                    read: receiptTotals.read,
                    total: receiptTotals.total,
                    sources: sourceHealthText,
                  })}
                </div>
                <div className="mh-ann-ledger-sites">
                  {siteSummaries.map((site) => {
                    const percent = site.totalReceipts > 0 ? Math.round((site.readReceipts / site.totalReceipts) * 100) : 0;
                    const active = siteId === site.siteId;
                    return (
                      <Button
                        key={site.siteId}
                        type="text"
                        data-site-id={site.siteId}
                        className={`mh-ann-ledger-site ${siteAccent(site.siteId)}${active ? ' is-active' : ''}${site.unreadReceipts > 0 ? ' has-unread' : ''}`}
                        aria-pressed={active}
                        title={t('coverage.siteTitle', { site: site.siteName })}
                        onClick={() => setSiteFilter(active ? null : site.siteId)}
                      >
                        <span className="mh-ann-ledger-row">
                          <span className="mh-ann-ledger-name"><i />{site.siteName}</span>
                          <span className="mh-ann-ledger-ratio">
                            <b>{site.readReceipts}</b> / {site.totalReceipts} {t('coverage.siteReadUnit')}
                          </span>
                        </span>
                        <span className="mh-ann-ledger-progress"><i style={{ width: `${percent}%` }} /></span>
                        <span className="mh-ann-ledger-sub">
                          <span>{t('coverage.siteCount', { count: site.items.length, accounts: site.accounts })}</span>
                          {site.unreadReceipts > 0 ? (
                            <em>{t('coverage.siteUnread', { count: site.unreadReceipts })}</em>
                          ) : null}
                        </span>
                      </Button>
                    );
                  })}
                </div>
                <div className="mh-ann-ledger-foot"><LockOutlined /><span>{t('coverage.foot')}</span></div>
              </section>
            </aside>
          </div>
        </>
      ) : null}
    </div>
  );
}

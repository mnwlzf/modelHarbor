// FR-UP-044 / FR-UI-040: read-only announcements aggregated from the Sub2API accounts
// ModelHarbor manages. The browser only talks to the local admin API; no upstream URL
// or credential is exposed. Failed sources remain visible as unknown, not as empty.

import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  Input,
  Pagination,
  Segmented,
  Select,
  Skeleton,
  Space,
  Statistic,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { BellOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { api } from '@/api/endpoints';
import { PageToolbar } from '@/app/page-toolbar';
import { useRuntime } from '@/app/runtime';
import { codeText, errorText } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import {
  ANNOUNCEMENT_PAGE_SIZE,
  announcementPageSlice,
  announcementSiteOptions,
  clampAnnouncementPage,
  filterAnnouncements,
  indexAnnouncements,
  type AnnouncementView,
  type AnnouncementReadState,
} from './announcements-model';
import { renderAnnouncementHtml } from './announcement-markdown';
import './AnnouncementsPage.css';

const PARAM = {
  q: 'announcementQ',
  site: 'announcementSite',
  read: 'announcementRead',
  page: 'announcementPage',
} as const;

type ReadFilter = 'all' | 'unread';

function readStateKey(state: AnnouncementReadState): string {
  if (state === 'unread') return 'tags.unread';
  if (state === 'partial') return 'tags.partial';
  return 'tags.read';
}

function readStateColor(state: AnnouncementReadState): string {
  if (state === 'unread') return 'gold';
  if (state === 'partial') return 'orange';
  return 'default';
}

function AnnouncementRichText({ content }: { content: string }) {
  const html = useMemo(() => renderAnnouncementHtml(content), [content]);
  return <div className="mh-ann-markdown" dangerouslySetInnerHTML={{ __html: html }} />;
}

export default function AnnouncementsPage() {
  const { t, i18n } = useTranslation(['announcements', 'common']);
  const { timeZone } = useRuntime();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';

  const query = useQuery({
    queryKey: ['announcements'],
    queryFn: api.announcements,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const index = useMemo(
    () => indexAnnouncements(query.data ?? { generatedAt: '', sources: [] }),
    [query.data],
  );

  const q = searchParams.get(PARAM.q) ?? '';
  const rawSite = searchParams.get(PARAM.site);
  const siteId = rawSite && /^\d+$/.test(rawSite) ? Number(rawSite) : null;
  const readFilter: ReadFilter = searchParams.get(PARAM.read) === 'unread' ? 'unread' : 'all';
  const rawPage = Number.parseInt(searchParams.get(PARAM.page) ?? '1', 10);
  const filtered = useMemo(
    () => filterAnnouncements(index.items, { q, siteId, unreadOnly: readFilter === 'unread' }),
    [index.items, q, siteId, readFilter],
  );
  const page = clampAnnouncementPage(Number.isFinite(rawPage) ? rawPage : 1, filtered.length);
  const visible = announcementPageSlice(filtered, page);
  const siteOptions = useMemo(() => announcementSiteOptions(index.items), [index.items]);
  const selected = useMemo(
    () => index.items.find((item) => item.key === selectedKey) ?? null,
    [index.items, selectedKey],
  );
  useEffect(() => {
    if (selectedKey !== null && selected === null) setSelectedKey(null);
  }, [selectedKey, selected]);
  const unreadAnnouncements = index.items.filter((item) => item.unreadCount > 0).length;
  const hasActiveFilters = q !== '' || siteId !== null || readFilter === 'unread';
  const canFilter = index.items.length > 0;

  const updateParams = (mutate: (params: URLSearchParams) => void) => {
    // FR-UI-004: resolve against the latest params so same-tick writes never overwrite.
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      mutate(next);
      return next;
    }, { replace: true });
  };
  const setQuery = (value: string) => {
    updateParams((params) => {
      if (value) params.set(PARAM.q, value);
      else params.delete(PARAM.q);
      params.delete(PARAM.page);
    });
  };
  const setSite = (value: number | 'all') => {
    updateParams((params) => {
      if (value === 'all') params.delete(PARAM.site);
      else params.set(PARAM.site, String(value));
      params.delete(PARAM.page);
    });
  };
  const setReadFilter = (value: string) => {
    updateParams((params) => {
      if (value === 'unread') params.set(PARAM.read, 'unread');
      else params.delete(PARAM.read);
      params.delete(PARAM.page);
    });
  };
  const setPage = (value: number) => {
    updateParams((params) => {
      if (value <= 1) params.delete(PARAM.page);
      else params.set(PARAM.page, String(value));
    });
  };
  const clearFilters = () => {
    updateParams((params) => {
      params.delete(PARAM.q);
      params.delete(PARAM.site);
      params.delete(PARAM.read);
      params.delete(PARAM.page);
    });
  };

  const readTag = (item: AnnouncementView) => (
    <Tag color={readStateColor(item.readState)}>{t(readStateKey(item.readState))}</Tag>
  );
  const notifyLabel = (mode: string) => (mode === 'popup' ? t('tags.popup') : t('tags.silent'));
  const formatAt = (value: string | null | undefined) => formatDateTime(value, locale, timeZone);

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
          <Typography.Title level={3} className="mh-ann-title">
            <BellOutlined aria-hidden="true" /> {t('page.title')}
          </Typography.Title>
          <Typography.Text type="secondary">{t('page.subtitle')}</Typography.Text>
        </div>
        <div className="mh-ann-head-meta">
          {query.data ? (
            <Typography.Text type="secondary" className="mh-ann-updated">
              {t('page.updatedAt', { time: formatAt(query.data.generatedAt) })}
            </Typography.Text>
          ) : null}
          <Typography.Text type="secondary" className="mh-ann-source-hint">
            {t('page.sourceHint')}
          </Typography.Text>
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
          description={
            <Space direction="vertical" size={4}>
              <Typography.Text>{t('state.errorDescription')}</Typography.Text>
              <Typography.Text type="secondary">{errorText(query.error)}</Typography.Text>
            </Space>
          }
          action={
            <Button size="small" onClick={() => void query.refetch()}>
              {t('actions.retry')}
            </Button>
          }
        />
      ) : null}

      {query.data ? (
        <>
          <div className="mh-ann-summary">
            <Card size="small" className="mh-ann-stat">
              <Statistic title={t('summary.announcements')} value={index.items.length} />
            </Card>
            <Card size="small" className="mh-ann-stat">
              <Statistic title={t('summary.unread')} value={unreadAnnouncements} />
            </Card>
            <Card size="small" className="mh-ann-stat">
              <Statistic title={t('summary.sources')} value={index.okSources} />
              <Typography.Text type="secondary" className="mh-ann-stat-note">
                {t('summary.sourcesDetail', { ok: index.okSources, total: index.totalSources })}
              </Typography.Text>
            </Card>
            <Card size="small" className="mh-ann-stat">
              <Statistic title={t('summary.failures')} value={index.failures.length} />
              {index.failures.length > 0 ? (
                <Typography.Text type="secondary" className="mh-ann-stat-note">
                  {t('summary.failedDetail', { count: index.failures.length })}
                </Typography.Text>
              ) : null}
            </Card>
          </div>

          {canFilter ? (
            <Card size="small" className="mh-ann-filters">
              <Flex wrap="wrap" gap="small" align="center">
                <Input
                  allowClear
                  value={q}
                  onChange={(event) => setQuery(event.target.value)}
                  prefix={<SearchOutlined />}
                  placeholder={t('filters.search')}
                  aria-label={t('filters.searchAria')}
                  className="mh-ann-search"
                />
                <Select
                  value={siteId ?? 'all'}
                  options={[
                    { value: 'all', label: t('filters.site') },
                    ...siteOptions.map((option) => ({ value: option.siteId, label: option.siteName })),
                  ]}
                  onChange={(value) => setSite(value === 'all' ? 'all' : Number(value))}
                  aria-label={t('filters.siteAria')}
                  className="mh-ann-site-select"
                />
                <Segmented
                  value={readFilter}
                  options={[
                    { value: 'all', label: t('filters.all') },
                    { value: 'unread', label: t('filters.unread') },
                  ]}
                  onChange={(value) => setReadFilter(String(value))}
                />
                {hasActiveFilters ? (
                  <Button type="text" onClick={clearFilters}>
                    {t('filters.clear')}
                  </Button>
                ) : null}
              </Flex>
            </Card>
          ) : null}

          {index.failures.length > 0 ? (
            <Alert
              type={index.okSources === 0 ? 'error' : 'warning'}
              showIcon
              message={t(index.okSources === 0 ? 'state.allFailedTitle' : 'state.partialTitle')}
              description={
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
              }
            />
          ) : null}

          {index.totalSources === 0 ? (
            <Empty
              className="mh-ann-empty"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <Space direction="vertical" size={4}>
                  <Typography.Text strong>{t('state.noSourceTitle')}</Typography.Text>
                  <Typography.Text type="secondary">{t('state.noSourceDescription')}</Typography.Text>
                </Space>
              }
            >
              <Button type="primary" onClick={() => navigate('/upstream/accounts')}>
                {t('state.gotoAccounts')}
              </Button>
            </Empty>
          ) : null}

          {index.totalSources > 0 &&
          index.okSources > 0 &&
          index.items.length === 0 &&
          index.failures.length === 0 ? (
            <Empty
              className="mh-ann-empty"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <Space direction="vertical" size={4}>
                  <Typography.Text strong>{t('state.emptyTitle')}</Typography.Text>
                  <Typography.Text type="secondary">{t('state.emptyDescription')}</Typography.Text>
                </Space>
              }
            />
          ) : null}

          {index.items.length > 0 && filtered.length === 0 ? (
            <Empty
              className="mh-ann-empty"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <Space direction="vertical" size={4}>
                  <Typography.Text strong>{t('state.noMatchTitle')}</Typography.Text>
                  <Typography.Text type="secondary">{t('state.noMatchDescription')}</Typography.Text>
                </Space>
              }
            >
              <Button onClick={clearFilters}>{t('filters.clear')}</Button>
            </Empty>
          ) : null}

          {visible.length > 0 ? (
            <>
              <div className="mh-ann-list">
                {visible.map((item) => (
                  <Card
                    key={item.key}
                    size="small"
                    className={`mh-ann-card${item.readState !== 'read' ? ' is-unread' : ''}`}
                  >
                    <div className="mh-ann-card-top">
                      <Button
                        type="text"
                        className="mh-ann-card-title"
                        onClick={() => setSelectedKey(item.key)}
                      >
                        {item.title}
                      </Button>
                      <Button type="link" className="mh-ann-open" onClick={() => setSelectedKey(item.key)}>
                        {t('list.open')}
                      </Button>
                    </div>
                    <Space wrap size={[4, 4]} className="mh-ann-card-tags">
                      {readTag(item)}
                      {item.notifyMode === 'popup' ? <Tag color="processing">{t('tags.popup')}</Tag> : null}
                      <Tag>{item.siteName}</Tag>
                    </Space>
                    <div className="mh-ann-snippet">
                      <AnnouncementRichText content={item.content} />
                    </div>
                    <Flex wrap="wrap" gap="small" className="mh-ann-card-meta">
                      <Typography.Text type="secondary">
                        {t('list.recipients', { count: item.recipients.length })}
                      </Typography.Text>
                      {item.unreadCount > 0 ? (
                        <Typography.Text type="secondary">
                          {t('list.unreadRecipients', { count: item.unreadCount })}
                        </Typography.Text>
                      ) : null}
                      <Typography.Text type="secondary">
                        {t('list.publishedAt', { time: formatAt(item.createdAt) })}
                      </Typography.Text>
                    </Flex>
                  </Card>
                ))}
              </div>
              <Pagination
                className="mh-ann-pagination"
                current={page}
                pageSize={ANNOUNCEMENT_PAGE_SIZE}
                total={filtered.length}
                showSizeChanger={false}
                onChange={setPage}
                showTotal={(total, range) =>
                  t('list.pageInfo', { from: range[0], to: range[1], total })
                }
              />
            </>
          ) : null}
        </>
      ) : null}

      <Drawer
        open={selected !== null}
        onClose={() => setSelectedKey(null)}
        width="min(720px, 100vw)"
        title={t('drawer.title')}
        footer={
          <div className="mh-ann-drawer-footer">
            <Button onClick={() => setSelectedKey(null)}>{t('drawer.close')}</Button>
          </div>
        }
      >
        {selected ? (
          <div className="mh-ann-detail">
            <Typography.Title level={4} className="mh-ann-detail-title">
              {selected.title}
            </Typography.Title>
            <Space wrap size={[6, 6]} className="mh-ann-detail-tags">
              {readTag(selected)}
              <Tag color={selected.notifyMode === 'popup' ? 'processing' : 'default'}>
                {notifyLabel(selected.notifyMode)}
              </Tag>
            </Space>
            <Descriptions
              size="small"
              column={1}
              bordered
              className="mh-ann-detail-meta"
              items={[
                { key: 'site', label: t('drawer.site'), children: selected.siteName },
                {
                  key: 'validity',
                  label: t('drawer.validity'),
                  children: t('drawer.validityRange', {
                    start: selected.startsAt ? formatAt(selected.startsAt) : t('drawer.immediate'),
                    end: selected.endsAt ? formatAt(selected.endsAt) : t('drawer.never'),
                  }),
                },
                {
                  key: 'published',
                  label: t('drawer.published'),
                  children: formatAt(selected.createdAt),
                },
                {
                  key: 'updated',
                  label: t('drawer.updated'),
                  children: formatAt(selected.updatedAt),
                },
                {
                  key: 'notify',
                  label: t('drawer.notifyMode'),
                  children: notifyLabel(selected.notifyMode),
                },
              ]}
            />
            <Typography.Title level={5}>{t('drawer.content')}</Typography.Title>
            <div className="mh-ann-content">
              <AnnouncementRichText content={selected.content} />
            </div>
            <Typography.Title level={5}>{t('drawer.recipients')}</Typography.Title>
            <div className="mh-ann-recipient-head">
              <Typography.Text type="secondary">{t('drawer.account')}</Typography.Text>
              <Typography.Text type="secondary">{t('drawer.readStatus')}</Typography.Text>
            </div>
            <ul className="mh-ann-recipients">
              {selected.recipients.map((recipient) => (
                <li key={recipient.accountId} className="mh-ann-recipient-row">
                  <span className="mh-ann-recipient-main">
                    <Typography.Text strong>{recipient.accountName}</Typography.Text>
                    <Typography.Text type="secondary">#{recipient.accountId}</Typography.Text>
                  </span>
                  <Tag color={recipient.readAt ? 'default' : 'gold'}>
                    {recipient.readAt
                      ? t('drawer.readAt', { time: formatAt(recipient.readAt) })
                      : t('drawer.unread')}
                  </Tag>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Drawer>
    </div>
  );
}

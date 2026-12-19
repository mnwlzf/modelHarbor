import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRightOutlined, ApartmentOutlined, AppstoreOutlined, RightOutlined } from '@ant-design/icons';
import { Button, Card, Col, Drawer, Empty, Flex, Progress, Row, Skeleton, Table, Tooltip, type TableColumnsType } from 'antd';
import type { ConsumptionGroup, ConsumptionReport, KeySourcesSite } from '@/api/types';
import { DASH, decimalSharePercentValue, formatCoverage, formatNumber, formatSpendShare, formatUsd } from '@/lib/format';
import type { ReportFilterController } from './use-report-filters';
import { costSourceRows, type CostScope } from './cost-scope';

const PREVIEW_SIZE = 5;
const LEVEL_LABELS = { sites: 'sources.sites', accounts: 'sources.accounts', tokens: 'sources.tokens' } as const;

interface Props {
  report?: ConsumptionReport;
  loading: boolean;
  hasError: boolean;
  controller: ReportFilterController;
  scope: CostScope;
  sites: KeySourcesSite[];
  onPick: (scope: CostScope, tab?: 'records') => void;
}

// FR-UI-016: use the already ranked report groups, including probe-only groups. A click
// updates the URL scope atomically; no client-side monetary totals or extra report queries.
export default function CostSources({ report, loading, hasError, controller, scope, sites, onPick }: Props) {
  const { t, i18n } = useTranslation(['cost', 'common']);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const [showAll, setShowAll] = useState(false);
  const { level, rows } = costSourceRows(scope, sites, report);
  const sourceGroups = report?.[level] ?? [];
  const models = report?.models ?? [];
  const money = (value?: string | null) => formatUsd(value, locale);
  const drillSource = (next: CostScope) => {
    setShowAll(false);
    onPick(next, next.tokenId !== undefined ? 'records' : undefined);
  };
  const columns: TableColumnsType<(typeof rows)[number]> = [
    { title: t(`dims.${level}`), key: 'source', render: (_, row) => (
      <Button type="link" onClick={() => drillSource(row.scope)}>{row.name || `#${row.id}`} <RightOutlined /></Button>
    ) },
    { title: t('dims.combined'), key: 'combined', align: 'right', render: (_, row) => <strong>{money(row.totals?.combinedActualUsd)}</strong> },
    { title: t('dims.actual'), key: 'business', align: 'right', render: (_, row) => money(row.totals?.actualUsd) },
    { title: t('dims.probe'), key: 'probe', align: 'right', render: (_, row) => money(row.totals?.probe.actualUsd) },
    { title: t('dims.coverage'), key: 'coverage', align: 'right', render: (_, row) => row.totals ? formatCoverage(row.totals, locale) : DASH },
    { title: t('sources.gaps'), key: 'gaps', align: 'right', render: (_, row) => row.totals ? `${formatNumber(row.totals.pending, locale)} / ${formatNumber(row.totals.unknown, locale)}` : DASH },
  ];

  const ranking = (groups: ConsumptionGroup[], isModel: boolean) => {
    if (loading) return <Skeleton active paragraph={{ rows: 4 }} />;
    if (groups.length === 0) return (
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={hasError && !report ? t('common:state.errorTitle') : t('sources.empty')} />
    );
    const total = report?.totals.combinedActualUsd;
    return (
      <ol className="mh-cost-ranking">
        {groups.slice(0, PREVIEW_SIZE).map((group, index) => {
          const label = group.name || DASH;
          const width = decimalSharePercentValue(group.combinedActualUsd, total, 2);
          const filterable = isModel ? Boolean(group.name) :
            group.kind === 'site' ? group.siteId > 0 : group.kind === 'account' ? group.accountId > 0 : group.tokenId > 0;
          const filterLabel = group.kind === 'token' ? t('sources.openToken', { name: label })
            : t('dims.filterHint', { name: label });
          const incomplete = group.pending > 0 || group.unknown > 0 || group.probe.unpriced > 0;
          return (
            <li key={`${group.kind}:${group.id}:${group.name}`}>
              <Flex align="center" gap={10}>
                <span className="mh-cost-rank" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                {filterable ? (
                  <Tooltip title={label === DASH ? filterLabel : label}>
                    <Button size="small" type="link" className="mh-cost-source-name"
                      aria-label={filterLabel} onClick={() => {
                        if (isModel) controller.selectGroup('model', group);
                        else if (group.kind === 'site') drillSource({ siteId: group.siteId });
                        else if (group.kind === 'account') drillSource({ siteId: group.siteId || scope.siteId, accountId: group.accountId });
                        else drillSource({ siteId: group.siteId || scope.siteId, accountId: group.accountId || scope.accountId, tokenId: group.tokenId });
                      }}>
                      <span className="mh-cost-ellipsis">{label}</span><RightOutlined />
                    </Button>
                  </Tooltip>
                ) : <span className="mh-cost-ellipsis mh-cost-source-name" title={label}>{label}</span>}
                <strong className="mh-cost-source-amount">{money(group.combinedActualUsd)}</strong>
                <span className="mh-cost-share">{width !== null ? formatSpendShare(group.combinedActualUsd, total, locale) : DASH}</span>
              </Flex>
              <div className="mh-cost-ranking-track">
                {width !== null ? (
                  <div aria-hidden="true" className="mh-cost-progress">
                    <Progress percent={width} showInfo={false} size={['100%', 4]}
                      strokeColor={isModel ? 'var(--mh-chart-3)' : 'var(--mh-chart-1)'} />
                  </div>
                ) : <div className="mh-cost-rule" />}
                {!isModel ? (
                  <Flex gap={8} justify="space-between" wrap="wrap" className="mh-cost-ranking-note">
                    <span>{t('sources.split', { business: money(group.actualUsd), probe: money(group.probe.actualUsd) })}</span>
                    <Tooltip title={t('sources.coverageHint', {
                      pending: formatNumber(group.pending, locale), unknown: formatNumber(group.unknown, locale),
                      unpriced: formatNumber(group.probe.unpriced, locale),
                    })}>
                      <span tabIndex={incomplete ? 0 : undefined}>{t('statement.coverageValue', { value: formatCoverage(group, locale) })}</span>
                    </Tooltip>
                  </Flex>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    );
  };

  return (
    <div className="mh-cost-rankings">
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={15}>
          <Card className="mh-cost-ranking-card" size="small"
            title={<h2><ApartmentOutlined /> {t(LEVEL_LABELS[level])}</h2>}
            extra={scope.tokenId === undefined ? (
              <Button type="link" size="small" onClick={() => setShowAll(true)}>{t('sources.viewAll')} <ArrowRightOutlined /></Button>
            ) : null}>
            {scope.tokenId !== undefined ? (
              <Flex vertical gap="middle" align="start">
                <p className="mh-cost-muted">{t('sources.keyScope')}</p>
                <Button type="primary" onClick={() => onPick(scope, 'records')}>{t('tab.records')} <RightOutlined /></Button>
              </Flex>
            ) : (
              <>
                <p className="mh-cost-muted">{t('sources.hint')}</p>
                {ranking(sourceGroups, false)}
              </>
            )}
          </Card>
        </Col>
        <Col xs={24} lg={9}>
          <Card className="mh-cost-ranking-card" size="small"
            title={<h2><AppstoreOutlined /> {t('sources.models')}</h2>}
            extra={<Button type="link" size="small" onClick={() => controller.setMany({ Tab: 'dims', Dim: undefined })}>{t('sources.viewAll')} <ArrowRightOutlined /></Button>}>
            <p className="mh-cost-muted">{t('sources.modelHint')}</p>
            {ranking(models, true)}
          </Card>
        </Col>
      </Row>
      <Drawer title={t(LEVEL_LABELS[level])} open={showAll} width="min(1050px, 100vw)" onClose={() => setShowAll(false)} destroyOnHidden>
        <Table rowKey="id" columns={columns} dataSource={rows} loading={loading} scroll={{ x: 760 }}
          pagination={{ pageSize: 20, hideOnSinglePage: true, showSizeChanger: false }}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('sources.empty')} /> }} />
      </Drawer>
    </div>
  );
}

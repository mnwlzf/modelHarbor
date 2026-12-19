import { useTranslation } from 'react-i18next';
import { ArrowRightOutlined, ApartmentOutlined, AppstoreOutlined, RightOutlined } from '@ant-design/icons';
import { Button, Card, Col, Empty, Flex, Progress, Row, Skeleton, Tooltip } from 'antd';
import type { ConsumptionGroup, ConsumptionReport } from '@/api/types';
import { DASH, decimalSharePercentValue, formatCoverage, formatNumber, formatSpendShare, formatUsd } from '@/lib/format';
import type { ReportFilterController } from './use-report-filters';

const PREVIEW_SIZE = 5;
const LEVEL_LABELS = { sites: 'sources.sites', accounts: 'sources.accounts', tokens: 'sources.tokens' } as const;

interface Props {
  report?: ConsumptionReport;
  loading: boolean;
  hasError: boolean;
  controller: ReportFilterController;
}

// FR-UI-016: use the already ranked report groups, including probe-only groups. A click
// updates the URL scope atomically; no client-side monetary totals or extra report queries.
export default function CostSources({ report, loading, hasError, controller }: Props) {
  const { t, i18n } = useTranslation(['cost', 'common']);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const { filters } = controller;
  const level = filters.tokenId !== undefined || filters.accountId !== undefined ? 'tokens'
    : filters.siteId !== undefined ? 'accounts' : 'sites';
  const sourceGroups = report?.[level] ?? [];
  const models = report?.models ?? [];
  const money = (value?: string | null) => formatUsd(value, locale);
  const openDimension = (dim: string) => controller.setMany({ Tab: 'dims', Dim: dim === 'models' ? undefined : dim });
  const drillSource = (group: ConsumptionGroup) => {
    if (group.kind === 'token') {
      controller.setMany({
        SiteId: group.siteId > 0 ? String(group.siteId) : undefined,
        AccountId: group.accountId > 0 ? String(group.accountId) : undefined,
        TokenId: String(group.tokenId), Tab: 'records',
      });
    } else controller.selectGroup(group.kind, group);
  };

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
                      aria-label={filterLabel} onClick={() => isModel ? controller.selectGroup('model', group) : drillSource(group)}>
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
            extra={<Button type="link" size="small" onClick={() => openDimension(level)}>{t('sources.viewAll')} <ArrowRightOutlined /></Button>}>
            <p className="mh-cost-muted">{t('sources.hint')}</p>
            {ranking(sourceGroups, false)}
          </Card>
        </Col>
        <Col xs={24} lg={9}>
          <Card className="mh-cost-ranking-card" size="small"
            title={<h2><AppstoreOutlined /> {t('sources.models')}</h2>}
            extra={<Button type="link" size="small" onClick={() => openDimension('models')}>{t('sources.viewAll')} <ArrowRightOutlined /></Button>}>
            <p className="mh-cost-muted">{t('sources.modelHint')}</p>
            {ranking(models, true)}
          </Card>
        </Col>
      </Row>
    </div>
  );
}

import { useTranslation } from 'react-i18next';
import { ArrowRightOutlined, InfoCircleOutlined, WalletOutlined } from '@ant-design/icons';
import { Button, Col, Flex, Progress, Row, Skeleton, Tag, Tooltip } from 'antd';
import type { ConsumptionTotals } from '@/api/types';
import { DASH, coverageParts, decimalSharePercentValue, formatCoverage, formatNumber, formatSpendShare, formatUsd, sharePercentValue } from '@/lib/format';

export type LedgerState = 'paused' | 'pending' | 'normal' | 'unknown';

interface Props {
  totals?: ConsumptionTotals;
  loading: boolean;
  compact: boolean;
  ledgerState: LedgerState;
  onCollection: () => void;
}

const LEDGER_COLORS: Record<LedgerState, string> = {
  paused: 'error', pending: 'warning', normal: 'success', unknown: 'default',
};
const LEDGER_LABELS: Record<LedgerState, string> = {
  paused: 'status.paused', pending: 'status.pending', normal: 'status.normal', unknown: 'status.unknown',
};

// FR-UI-016 / FR-BILL-013 / FR-BILL-015: one statement, using the same backend totals as the detailed views.
export default function CostStatement({ totals, loading, compact, ledgerState, onCollection }: Props) {
  const { t, i18n } = useTranslation('cost');
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const money = (value?: string | null) => formatUsd(value, locale);
  const number = (value?: number) => formatNumber(value, locale);
  const coverage = totals ? coverageParts(totals) : undefined;
  const coverageText = totals ? formatCoverage(totals, locale) : DASH;
  const coverageWidth = sharePercentValue(coverage?.numerator, coverage?.denominator, 1);
  const scope = coverage && coverage.denominator > 0
    ? t('statement.reconciled', { matched: number(coverage.numerator), denominator: number(coverage.denominator) })
    : totals ? t('card.coverageEmpty') : DASH;
  const status = (
    <Button size="small" type="text" className="mh-cost-text-action" onClick={onCollection}>
      <Tag className="mh-cost-tag" bordered={false} color={LEDGER_COLORS[ledgerState]}>
        {t(LEDGER_LABELS[ledgerState])} <ArrowRightOutlined />
      </Tag>
    </Button>
  );

  if (compact) {
    return (
      <Flex className="mh-cost-compact" align="center" wrap="wrap" gap="small" aria-busy={loading}>
        <Tooltip title={t('card.actualHint')}><span>{t('card.actual')}</span></Tooltip>
        <strong className="mh-cost-compact-amount">{money(totals?.combinedActualUsd)}</strong>
        <span className="mh-cost-muted">{t('statement.coverageValue', { value: coverageText })}</span>
        {status}
      </Flex>
    );
  }

  const probe = totals?.probe;
  const combined = totals?.combinedActualUsd;
  const businessWidth = decimalSharePercentValue(totals?.actualUsd, combined, 2);
  const probeWidth = decimalSharePercentValue(probe?.actualUsd, combined, 2);
  const showComposition = businessWidth !== null && probeWidth !== null;
  const shareLabel = showComposition ? formatSpendShare(probe?.actualUsd, combined, locale) : DASH;
  const probeHint = probe && t('card.probeNote', {
    calls: number(probe.calls), unpriced: number(probe.unpriced), input: number(probe.input),
    output: number(probe.output), cacheRead: number(probe.cacheRead), cacheCreation: number(probe.cacheCreation),
  });

  return (
    <section className="mh-cost-statement" aria-label={t('statement.label')} aria-busy={loading}>
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={15}>
          <Flex vertical gap={8} className="mh-cost-spend">
            <Flex gap={8} align="center" wrap="wrap">
              <h2 className="mh-cost-caption"><WalletOutlined /> {t('card.actual')}</h2>
              <Tooltip title={t('card.actualHint')}><InfoCircleOutlined aria-label={t('card.actualHint')} tabIndex={0} /></Tooltip>
              {probe && probe.unpriced > 0 ? (
                <span className="mh-cost-unpriced">{t('statement.unpriced', { count: number(probe.unpriced) })}</span>
              ) : null}
            </Flex>
            {loading ? <Skeleton.Input active size="large" /> : (
              <Flex gap={12} align="baseline" wrap="wrap">
                <strong className="mh-cost-amount">{money(combined)}</strong>
                <span className="mh-cost-unit">{t('statement.currency')}</span>
              </Flex>
            )}
            {showComposition ? (
              <div aria-hidden="true" className="mh-cost-progress">
                <Progress percent={100} success={{ percent: businessWidth, strokeColor: 'var(--mh-cost-business)' }}
                  strokeColor="var(--mh-cost-probe)" showInfo={false} size={['100%', 5]} />
              </div>
            ) : <div className="mh-cost-rule" />}
            <Flex align="start" wrap="wrap" gap="small" className="mh-cost-breakdown">
              <Flex vertical gap={3} className="mh-cost-breakdown-item">
                <span className="mh-cost-muted"><i className="mh-cost-swatch" />{t('statement.business')}</span>
                <strong>{money(totals?.actualUsd)}</strong>
              </Flex>
              <Flex vertical gap={3} className="mh-cost-breakdown-item">
                <Tooltip title={probeHint || t('card.probeHint')}>
                  <span className="mh-cost-muted" tabIndex={0}><i className="mh-cost-swatch is-probe" />{t('card.probe')}</span>
                </Tooltip>
                <strong>{money(probe?.actualUsd)}{shareLabel !== DASH ? <small> · {shareLabel}</small> : null}</strong>
              </Flex>
              <Flex vertical gap={3} className="mh-cost-breakdown-item">
                <Tooltip title={t('card.listedHint')}><span className="mh-cost-muted" tabIndex={0}>{t('card.listed')}</span></Tooltip>
                <strong>{money(totals?.combinedListedUsd)}</strong>
              </Flex>
            </Flex>
          </Flex>
        </Col>
        <Col xs={24} lg={9}>
          <Flex vertical gap={12} justify="center" className="mh-cost-reconcile">
            <Flex align="center" justify="space-between" gap={6} wrap="wrap">
              <Tooltip title={t('card.coverageHint')}>
                <h2 className="mh-cost-caption" tabIndex={0}>{t('card.coverage')} <InfoCircleOutlined /></h2>
              </Tooltip>
              {status}
            </Flex>
            <Flex align="center" gap="large" wrap="wrap">
              {loading ? <Skeleton.Avatar active size={104} /> : coverageWidth !== null ? (
                <Progress type="circle" size={104} strokeWidth={8} percent={coverageWidth}
                  strokeColor="var(--mh-chart-1)" trailColor="var(--mh-border-subtle)"
                  aria-label={t('card.coverage')} format={() => <strong className="mh-cost-coverage">{coverageText}</strong>} />
              ) : <strong className="mh-cost-coverage">{DASH}</strong>}
              <Flex vertical gap={6} className="mh-cost-bill-counts">
                <span>{scope}</span>
                <Flex gap={8} justify="space-between"><span>{t('dims.pending')}</span><strong>{number(totals?.pending)}</strong></Flex>
                <Flex gap={8} justify="space-between"><span>{t('dims.unknown')}</span><strong>{number(totals?.unknown)}</strong></Flex>
                <Tooltip title={t('card.requestsHint')}>
                  <Flex gap={8} justify="space-between" tabIndex={0}><span>{t('card.requests')}</span><strong>{number(totals?.requests)}</strong></Flex>
                </Tooltip>
              </Flex>
            </Flex>
          </Flex>
        </Col>
      </Row>
    </section>
  );
}

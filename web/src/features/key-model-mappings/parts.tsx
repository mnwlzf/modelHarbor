import type { ReactNode } from 'react';
import { Tag, Tooltip } from 'antd';
import {
  BranchesOutlined,
  CheckCircleFilled,
  InfoCircleOutlined,
  ThunderboltOutlined,
  WarningFilled,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { KeyModelRow, KeyModelTargetInfo, KeyModelTraffic } from '@/api/types';
import { formatDateTime, formatNumber } from '@/lib/format';
import { enumLabel } from '@/lib/status';
import {
  formatRateWindowRange,
  hasTraffic,
  keyStateOf,
  trafficSegments,
  type KeyState,
} from './model';

// FR-UI-003: the key state is always a dot plus text, never colour alone.
export function KeyStateText({ keyInfo }: { keyInfo: { enabled: boolean; revoked?: boolean } }) {
  const { t } = useTranslation(['keyModelMappings']);
  const state: KeyState = keyStateOf(keyInfo);
  const dot =
    state === 'enabled' ? 'is-success' : state === 'revoked' ? 'is-error' : 'is-default';
  const label =
    state === 'enabled'
      ? t('key.stateEnabled')
      : state === 'revoked'
        ? t('key.stateRevoked')
        : t('key.stateDisabled');
  return (
    <span className={`mh-kmm-state is-${state}`}>
      <i className={`mh-dp-dot ${dot}`} aria-hidden="true" />
      {label}
    </span>
  );
}

// FR-I18N-007: target unavailability reason codes live in the shared status dictionary;
// an unknown code stays visible as `<code>?` instead of disappearing.
export function TargetReason({ code }: { code: string }) {
  const { t } = useTranslation(['keyModelMappings']);
  const label = code ? enumLabel('keyModelTarget', code) : t('target.fallback');
  return <span className="mh-kmm-reason">{label}</span>;
}

/** Localized reason string for places that interpolate it into a sentence. */
export function targetReasonLabel(code: string, fallback: string): string {
  return code ? enumLabel('keyModelTarget', code) : fallback;
}

interface TargetFactsProps {
  info: KeyModelTargetInfo;
  locale: string;
  /** Table rows show the reason inline; the drawer's selected box already has a sentence. */
  showReason?: boolean;
}

/**
 * Static preflight facts for one target: active/rate-pass channel counts, the rate window,
 * upstream names and the reason when the target is not statically routable.
 */
export function TargetFacts({ info, locale, showReason = true }: TargetFactsProps) {
  const { t } = useTranslation(['keyModelMappings']);
  const rateRange = formatRateWindowRange(info.rateMin, info.rateMax, locale) || t('rate.any');
  const upstream = info.upstreamNames.join(', ');
  return (
    <span className="mh-kmm-facts">
      {info.eligible ? (
        <span className="mh-kmm-fact is-ok">
          <CheckCircleFilled aria-hidden="true" />
          {t('target.routable')}
        </span>
      ) : showReason ? (
        <span className="mh-kmm-fact is-warn">
          <WarningFilled aria-hidden="true" />
          <TargetReason code={info.reasonCode} />
        </span>
      ) : null}
      <span className="mh-kmm-fact">
        {t('target.channels', {
          active: formatNumber(info.activeChannels, locale),
          ratePass: formatNumber(info.ratePassChannels, locale),
        })}
      </span>
      <span className="mh-kmm-fact">{t('target.rateWindow', { range: rateRange })}</span>
      {upstream ? (
        <Tooltip title={upstream}>
          <span className="mh-kmm-fact mh-kmm-fact-upstream">
            {t('target.upstream', { names: upstream })}
          </span>
        </Tooltip>
      ) : null}
    </span>
  );
}

interface TrafficCellProps {
  traffic: KeyModelTraffic;
  locale: string;
}

/**
 * Real traffic for one request name under this key. Outcome-unknown is its own segment and
 * is never treated as failure; a name with no history says so instead of showing `0 成功`.
 */
export function TrafficCell({ traffic, locale }: TrafficCellProps) {
  const { t } = useTranslation(['keyModelMappings']);
  if (!hasTraffic(traffic)) {
    return <span className="mh-kmm-no-traffic">{t('traffic.empty')}</span>;
  }

  const segments = trafficSegments(traffic);
  const succeeded = t('traffic.succeeded', { count: formatNumber(traffic.succeeded, locale) });
  const failed = t('traffic.failed', { count: formatNumber(traffic.failed, locale) });
  const unknown = t('traffic.unknown', { count: formatNumber(traffic.outcomeUnknown, locale) });
  const cancelled = t('traffic.cancelled', { count: formatNumber(traffic.cancelled, locale) });
  const running = t('traffic.running', { count: formatNumber(traffic.running, locale) });

  const ariaParts: string[] = [succeeded];
  if (traffic.failed > 0) ariaParts.push(failed);
  if (traffic.outcomeUnknown > 0) ariaParts.push(unknown);
  if (traffic.cancelled > 0) ariaParts.push(cancelled);
  if (traffic.running > 0) ariaParts.push(running);

  const breakdown: ReactNode[] = [];
  if (traffic.failed > 0) {
    breakdown.push(
      <span key="failed" className="mh-kmm-traffic-part is-failed">
        {failed}
      </span>,
    );
  }
  if (traffic.outcomeUnknown > 0) {
    breakdown.push(
      <span key="unknown" className="mh-kmm-traffic-part is-unknown">
        {unknown}
      </span>,
    );
  }
  if (traffic.cancelled > 0) {
    breakdown.push(
      <span key="cancelled" className="mh-kmm-traffic-part is-cancelled">
        {cancelled}
      </span>,
    );
  }
  if (traffic.running > 0) {
    breakdown.push(
      <span key="running" className="mh-kmm-traffic-part is-running">
        {running}
      </span>,
    );
  }

  return (
    <span className="mh-kmm-traffic">
      <span className="mh-kmm-traffic-top">
        <span className="mh-kmm-traffic-total">
          {t('traffic.total', { count: formatNumber(traffic.total, locale) })}
        </span>
        <span className="mh-kmm-traffic-ok">{succeeded}</span>
      </span>
      <span
        className="mh-kmm-bar"
        role="img"
        aria-label={t('traffic.barAria', { detail: ariaParts.join(' · ') })}
      >
        {segments
          .filter((segment) => segment.count > 0)
          .map((segment) => (
            <span
              key={segment.key}
              className={`mh-kmm-bar-seg is-${segment.key}`}
              style={{ width: `${segment.percent}%` }}
            />
          ))}
      </span>
      <span className="mh-kmm-traffic-breakdown">
        {breakdown.length === 0 ? (
          <span className="mh-kmm-traffic-all">{t('traffic.allSucceeded')}</span>
        ) : (
          breakdown
        )}
      </span>
    </span>
  );
}

interface ModeCellProps {
  row: KeyModelRow;
  locale: string;
  timeZone: string;
}

/** "直通" vs "显式映射": an explicit mapping is already saved and effective, never a draft. */
export function ModeCell({ row, locale, timeZone }: ModeCellProps) {
  const { t } = useTranslation(['keyModelMappings']);
  const title =
    row.mapped && row.updatedAt
      ? t('mode.updatedAt', { time: formatDateTime(row.updatedAt, locale, timeZone) })
      : undefined;
  return (
    <span className="mh-kmm-mode-cell">
      {row.mapped ? (
        <Tag bordered={false} className="mh-kmm-mode is-mapped" title={title}>
          <BranchesOutlined aria-hidden="true" />
          {t('mode.mapped')}
        </Tag>
      ) : (
        <Tag bordered={false} className="mh-kmm-mode is-direct" title={title}>
          <ThunderboltOutlined aria-hidden="true" />
          {t('mode.direct')}
        </Tag>
      )}
      <span className="mh-kmm-mode-hint">
        {row.mapped ? t('source.mappedHint') : t('source.directHint')}
      </span>
    </span>
  );
}

/** Legend shared by the table footer: traffic states + the static-preflight caveat. */
export function TrafficLegend() {
  const { t } = useTranslation(['keyModelMappings']);
  const items = [
    { key: 'succeeded', label: t('traffic.legendSucceeded') },
    { key: 'failed', label: t('traffic.legendFailed') },
    { key: 'unknown', label: t('traffic.legendUnknown') },
    { key: 'cancelled', label: t('traffic.legendCancelled') },
    { key: 'running', label: t('traffic.legendRunning') },
  ];
  return (
    <div className="mh-kmm-legend">
      <span className="mh-kmm-legend-items" aria-label={t('traffic.legendTitle')}>
        {items.map((item) => (
          <span key={item.key} className="mh-kmm-legend-item">
            <i className={`mh-kmm-legend-dot is-${item.key}`} aria-hidden="true" />
            {item.label}
          </span>
        ))}
      </span>
      <span className="mh-kmm-legend-hint">
        <InfoCircleOutlined aria-hidden="true" />
        {t('table.staticHint')}
      </span>
    </div>
  );
}

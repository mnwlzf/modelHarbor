import { metricsLabels, dimensionLabels, viewLabels } from './cache-labels';
import { useTranslation } from 'react-i18next';
import { Fragment, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Button, Card, Empty, Flex, Progress, Segmented, Select, Tooltip } from 'antd';
import {
  ArrowRightOutlined,
  CheckOutlined,
  CloseOutlined,
  LeftOutlined,
  PlusOutlined,
  RightOutlined,
} from '@ant-design/icons';
import type { CacheHour, CacheStats } from '@/api/types';
import { DASH, formatPercentFloor } from '@/lib/format';
import {
  cacheFormat,
  cacheHourKey,
  cacheMetrics,
  cachePart,
  cacheTimeline,
  cacheValue,
  groupCacheRows,
  type CacheDimension,
  type CacheMetric,
  type CachePart,
} from './cache-analysis';
import { CacheCharts, type CacheChartSpec } from './CacheCharts';
import './CacheExplore.css';

const paths: Record<string, CacheDimension[]> = {
  models: ['model', 'site', 'account', 'token', 'key'],
  resources: ['site', 'account', 'token', 'model', 'key'],
  downstream: ['key', 'model', 'site', 'account', 'token'],
};
const facts: CacheMetric[] = ['rate', 'cacheCostUsd', 'cacheRead', 'input', 'cacheCreation', 'prompt'];
const batch = 8;
const tone = (i: number) => `var(--mh-chart-${(i % 4) + 1})`;
const nameOf = (parts: CachePart[]) => parts.map((p) => p.label || DASH).join(' / ');
const filterable = (parts: CachePart[]) =>
  parts.every((p) => (typeof p.value === 'number' ? p.value > 0 : p.value.length > 0));
type Group = ReturnType<typeof groupCacheRows>[number];

// FR-BILL-031: use one common decimal scale for exact USD ordering and the savings share.
function scaled(groups: Group[], key: 'netSavedUsd' | 'cacheCostUsd') {
  const scale = groups.reduce((n, g) => Math.max(n, g.stats[key]?.split('.')[1]?.length ?? 0), 0);
  return (stats: CacheStats) => {
    const raw = stats[key];
    if (raw == null) return null;
    const [whole, fraction = ''] = raw.split('.');
    return BigInt(whole + fraction.padEnd(scale, '0'));
  };
}

function rank(groups: Group[], sort: CacheMetric) {
  const score =
    sort === 'netSavedUsd' || sort === 'cacheCostUsd'
      ? scaled(groups, sort)
      : (s: CacheStats) => cacheValue(s, sort);
  return groups
    .map((group) => ({ group, value: score(group.stats) }))
    .sort((a, b) => {
      if (a.value === b.value)
        return b.group.stats.prompt - a.group.stats.prompt || b.group.stats.pending - a.group.stats.pending;
      if (a.value == null) return 1;
      if (b.value == null) return -1;
      return a.value > b.value ? -1 : 1;
    })
    .map((item) => item.group);
}

function highestSavings(groups: Group[]) {
  const net = scaled(groups, 'netSavedUsd');
  let total = 0n;
  let best: { group: Group; amount: bigint } | undefined;
  for (const group of groups) {
    const amount = net(group.stats);
    if (amount == null) continue;
    total += amount;
    if (!best || amount > best.amount) best = { group, amount };
  }
  return { total, best };
}

function comparison(
  picks: Group[],
  axis: string[],
  metric: CacheMetric,
  locale: string,
  title: string,
  unit: string,
): CacheChartSpec {
  const lines = picks.map((g, i) => ({ key: g.id, label: nameOf(g.parts), color: tone(i) }));
  const series = picks.map((g) => cacheTimeline(g.rows, axis));
  const summary = Object.fromEntries(picks.map((g) => [g.id, cacheFormat(g.stats, metric, locale)]));
  const points = axis.map((key, i) => {
    const values: Record<string, number | null> = {};
    const display: Record<string, string> = {};
    lines.forEach((line, j) => {
      const stats = series[j][i];
      values[line.key] = stats ? cacheValue(stats, metric) : null;
      display[line.key] = stats ? cacheFormat(stats, metric, locale) : DASH;
    });
    const hourly = key.includes('T');
    const time = (k: string) => Date.parse(hourly ? `${k}:00Z` : k);
    const gapBefore = i > 0 && time(key) - time(axis[i - 1]) > (hourly ? 1 : 24) * 3600000;
    return { label: hourly ? `${key.slice(5).replace('T', ' ')}:00` : key, values, display, gapBefore };
  });
  return { id: 'source-comparison', lines, title, unit, summary, points };
}

interface Props {
  hours: CacheHour[];
  locale: string;
  axis: string[];
  onFilter: (parts: CachePart[]) => void;
  onInspect: (rows: CacheHour[], title: string) => void;
}

// FR-UI-018: drill locally until the user explicitly applies a path to the entire report.
export function CacheExplore({ hours, locale, axis, onFilter, onInspect }: Props) {
  const { t } = useTranslation('cache');
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [mode, setMode] = useState('models');
  const [custom, setCustom] = useState<CacheDimension[]>(['model', 'site']);
  const [drill, setDrill] = useState<CachePart[]>([]);
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [metric, setMetric] = useState<CacheMetric>('rate');
  const [sort, setSort] = useState<CacheMetric>('prompt');
  const editing = mode === 'custom';
  const path = editing ? custom : paths[mode];
  const next = editing ? undefined : path[drill.length + 1];
  const dims = useMemo(() => (editing ? path : [path[drill.length]]), [editing, path, drill.length]);
  const groups = useMemo(() => groupCacheRows(hours, dims, drill), [hours, dims, drill]);
  const ordered = useMemo(() => rank(groups, sort), [groups, sort]);
  const { best, total } = useMemo(() => highestSavings(groups), [groups]);
  const picks = useMemo(() => {
    if (chosen) return chosen.map((id) => groups.find((g) => g.id === id)).filter((g): g is Group => !!g);
    const eligible = ordered.filter((g) => cacheFormat(g.stats, metric, locale) !== DASH);
    return (eligible.length ? eligible : ordered).slice(0, 3);
  }, [chosen, groups, ordered, metric, locale]);
  const dimName = (dim: CacheDimension) => t(dimensionLabels[dim]);
  const name = dims.map(dimName).join(' × ');
  const title = `${t('explore.compare', { name })} · ${t(metricsLabels[metric])} · ${t(axis[0]?.includes('T') ? 'explore.hour' : 'explore.day')}`;
  const unit = metric === 'rate' || metric === 'coverage' ? '%' : metric.endsWith('Usd') ? 'USD' : '';
  const chart = useMemo(
    () => comparison(picks, axis, metric, locale, title, unit),
    [picks, axis, metric, locale, title, unit],
  );
  const options = cacheMetrics.map((value) => ({ value, label: t(metricsLabels[value]) }));
  const summary = !best
    ? t('explore.unknownGain')
    : total <= 0n
      ? t('explore.noGain')
      : t('explore.highest', {
          name: nameOf(best.group.parts),
          amount: cacheFormat(best.group.stats, 'netSavedUsd', locale),
          share: formatPercentFloor(best.amount, total, locale, 1),
        });

  function navigate(parts: CachePart[]) {
    setDrill(parts);
    setChosen(null);
    setExpanded(false);
  }
  function changeMode(value: string) {
    setMode(value);
    navigate([]);
  }
  function updateCustom(value: CacheDimension[]) {
    setCustom(value);
    navigate([]);
  }
  function toggle(id: string) {
    const current = picks.map((g) => g.id);
    if (current.includes(id)) setChosen(current.filter((key) => key !== id));
    else if (current.length < 4) setChosen([...current, id]);
  }
  function inspectPoint(index: number) {
    const rows = picks.flatMap((g) => g.rows.filter((row) => cacheHourKey(row).startsWith(axis[index])));
    onInspect(rows, [title, axis[index]].join(' · '));
  }

  return (
    <section className="cache-explore" aria-labelledby={headingId}>
      <Flex align="center" justify="space-between" wrap gap={12}>
        <h2 id={headingId} ref={heading} tabIndex={-1}>
          {t('explore.title')}
        </h2>
        <Segmented
          value={mode}
          onChange={changeMode}
          options={[...Object.keys(paths), 'custom'].map((value) => ({
            value,
            label: t(viewLabels[value as keyof typeof viewLabels]),
          }))}
        />
      </Flex>
      <Flex className="ce-path" align="center" justify="space-between" wrap gap={8}>
        <Flex align="center" wrap gap={8}>
          {path.map((dim, i) => (
            <Fragment key={dim}>
              {i > 0 && (editing ? '×' : <RightOutlined />)}
              <span className={dims.includes(dim) ? 'ce-current' : undefined}>{dimName(dim)}</span>
            </Fragment>
          ))}
        </Flex>
        {!editing && (
          <Button type="text" size="small" onClick={() => changeMode('custom')}>
            {t('explore.customize')}
            <ArrowRightOutlined />
          </Button>
        )}
      </Flex>
      {editing && (
        <Flex vertical gap={10} className="ce-edit">
          <Flex align="center" wrap gap={8}>
            {t('explore.selected')}
            {custom.map((dim, i) => (
              <Flex key={dim} className="ce-choice" align="center">
                <Button
                  size="small"
                  type="text"
                  disabled={!i}
                  aria-label={t('explore.move', { name: dimName(dim) })}
                  icon={<LeftOutlined />}
                  onClick={() => {
                    const order = [...custom];
                    [order[i - 1], order[i]] = [order[i], order[i - 1]];
                    updateCustom(order);
                  }}
                />
                {dimName(dim)}
                <Button
                  size="small"
                  type="text"
                  disabled={custom.length < 2}
                  aria-label={t('explore.remove', { name: dimName(dim) })}
                  icon={<CloseOutlined />}
                  onClick={() => updateCustom(custom.filter((d) => d !== dim))}
                />
              </Flex>
            ))}
          </Flex>
          <Flex align="center" wrap gap={8}>
            {paths.models
              .filter((dim) => !custom.includes(dim))
              .map((dim) => (
                <Button
                  key={dim}
                  size="small"
                  type="link"
                  icon={<PlusOutlined />}
                  onClick={() => updateCustom([...custom, dim])}
                >
                  {dimName(dim)}
                </Button>
              ))}
            <small>{t('explore.orderHint')}</small>
          </Flex>
        </Flex>
      )}
      {!!drill.length && (
        <Flex align="center" wrap gap={6} className="ce-crumbs">
          <Button size="small" type="link" onClick={() => navigate([])}>
            {t('explore.all')}
          </Button>
          {drill.map((part, i) => (
            <Fragment key={part.dim}>
              <RightOutlined />
              <Button size="small" type="link" onClick={() => navigate(drill.slice(0, i + 1))}>
                {part.label || DASH}
              </Button>
            </Fragment>
          ))}
          <Button
            size="small"
            type="text"
            disabled={!filterable(drill)}
            style={{ marginInlineStart: 'auto' }}
            onClick={() => onFilter(drill)}
          >
            {t('explore.sync')}
            <ArrowRightOutlined />
          </Button>
        </Flex>
      )}
      {!groups.length ? (
        <Empty description={t('explore.empty')} />
      ) : (
        <>
          <Flex align="center" justify="end" wrap gap={8}>
            <Select<CacheMetric>
              aria-label={t('explore.metric')}
              value={metric}
              options={options}
              onChange={setMetric}
            />
          </Flex>
          {picks.length ? (
            <CacheCharts charts={[chart]} onInspect={inspectPoint} />
          ) : (
            <Empty description={t('explore.choose')} />
          )}
          <Flex justify="space-between" align="center" gap={10} wrap className="ce-summary">
            <span>{summary}</span>
            <small role="status">
              {picks.length === 4 ? t('explore.limit') : t('explore.picked', { total: picks.length })}
            </small>
          </Flex>
          <Flex justify="space-between" align="center" wrap gap={10} className="ce-head">
            <h3>
              {t('explore.details', { name })}{' '}
              <small>{t('explore.groups', { total: groups.length.toLocaleString(locale) })}</small>
            </h3>
            <Flex align="center" wrap gap={8}>
              <Button size="small" type="text" onClick={() => setChosen(null)}>
                {t('explore.reset')}
              </Button>
              <Select<CacheMetric>
                aria-label={t('explore.sort')}
                value={sort}
                onChange={setSort}
                options={options.slice(0, 13).map((o) => ({ ...o, label: `${o.label} ↓` }))}
              />
            </Flex>
          </Flex>
          <div className="ce-grid">
            {ordered.slice(0, expanded ? ordered.length : batch).map((group, index) => {
              const { id, parts, stats, rows } = group;
              const position = picks.indexOf(group);
              const selected = position >= 0;
              const full = [...drill, ...parts];
              const label = nameOf(parts);
              const rate = cacheValue(stats, 'rate');
              const blocked = !selected && picks.length === 4;
              const count = next ? new Set(rows.map((row) => cachePart(row, next).value)).size : 0;
              return (
                <Card
                  key={id}
                  size="small"
                  className={`ce-group${selected ? ' ce-picked' : ''}`}
                  style={{ '--ce-color': tone(selected ? position : index) } as CSSProperties}
                >
                  <Flex justify="space-between" align="start" gap={6}>
                    <h4>{label}</h4>
                    <Tooltip title={blocked ? t('explore.limit') : t('explore.pick', { name: label })}>
                      <Button
                        className="ce-pick"
                        disabled={blocked}
                        size="small"
                        aria-label={t('explore.pick', { name: label })}
                        aria-pressed={selected}
                        icon={selected ? <CheckOutlined /> : <PlusOutlined />}
                        onClick={() => toggle(id)}
                      />
                    </Tooltip>
                  </Flex>
                  <small>
                    {drill.length
                      ? nameOf(drill)
                      : t('explore.caption', {
                          settled: cacheFormat(stats, 'settled', locale),
                          pending: cacheFormat(stats, 'pending', locale),
                        })}
                  </small>
                  <div className="ce-gain">
                    <strong>{cacheFormat(stats, 'netSavedUsd', locale)}</strong>{' '}
                    <small>{t('metrics.netSavedUsd')}</small>
                  </div>
                  {rate != null ? (
                    <Progress percent={rate} size="small" showInfo={false} strokeColor="var(--ce-color)" />
                  ) : (
                    <div className="ce-missing" />
                  )}
                  <dl>
                    {facts.map((key) => (
                      <div key={key}>
                        <dt>{t(metricsLabels[key])}</dt>
                        <dd>{cacheFormat(stats, key, locale)}</dd>
                      </div>
                    ))}
                  </dl>
                  <Flex align="center" justify="space-between" wrap gap={4} className="ce-actions">
                    <Button type="text" size="small" onClick={() => onInspect(rows, nameOf(full))}>
                      {t('explore.inspect')}
                    </Button>
                    <Button
                      type="link"
                      size="small"
                      disabled={!next && !filterable(full)}
                      onClick={() => {
                        if (!next) return onFilter(full);
                        navigate(full);
                        heading.current?.focus({ preventScroll: true });
                        heading.current?.closest('section')?.scrollIntoView({ block: 'start' });
                      }}
                    >
                      {next
                        ? t('explore.next', { total: count.toLocaleString(locale), name: dimName(next) })
                        : t('explore.filter')}
                      <RightOutlined />
                    </Button>
                  </Flex>
                </Card>
              );
            })}
          </div>
          {ordered.length > batch && (
            <Button
              block
              className="ce-expand"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded
                ? t('explore.less')
                : t('explore.more', { total: (ordered.length - batch).toLocaleString(locale) })}
            </Button>
          )}
        </>
      )}
    </section>
  );
}

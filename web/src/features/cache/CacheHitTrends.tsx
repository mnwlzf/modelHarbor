import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Empty, Tooltip } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import type { CacheHour } from '@/api/types';
import { cachePart, type CachePart } from './cache-analysis';
import { CacheCharts, type CacheChartSpec } from './CacheCharts';
import {
  cacheHitAt,
  cacheHitColor,
  cacheHitLabel,
  cacheHitLevels,
  cacheHitModel,
  cacheHitRateText,
  cacheHitSlot,
  cacheHitWithModel,
  type CacheHitLevel,
  type CacheHitMode,
  type CacheHitSelection,
} from './cache-hit-trends';
import './CacheHitTrends.css';

const pageSize = 8;
type Props = {
  rows: CacheHour[];
  days: string[];
  mode: CacheHitMode;
  selection: CacheHitSelection;
  locale: string;
  onChange: (next: CacheHitSelection) => void;
  onInspect: (rows: CacheHour[], title: string) => void;
  onFilter: (parts: CachePart[]) => void;
};

// FR-UI-047: one trend with explicit site -> account -> distribution key -> model drill.
export function CacheHitTrends({ rows, days, mode, selection, locale, onChange, onInspect, onFilter }: Props) {
  const { t } = useTranslation('cache');
  const id = useId();
  const [offset, setOffset] = useState(0);
  const [picked, setPicked] = useState<string[]>([]);
  const model = useMemo(() => cacheHitModel(rows, selection, days, mode, locale), [rows, selection, days, mode, locale]);
  const { dimension, axis, series: items, points, scoped } = model;
  const path = cacheHitLevels.flatMap((level) => (model.selection[level] ? [model.selection[level]] : []));
  const next = dimension === 'site' ? 'account' : dimension === 'account' ? 'key' : dimension === 'key' ? 'model' : undefined;
  const keys = items.filter((item) => dimension !== 'model' || cacheHitAt(rows, cacheHitWithModel(model.selection, item)).some((row) => row.prompt > 0)).map((part) => JSON.stringify(part.value));
  const saved = picked.filter((key) => keys.includes(key));
  const displayed = keys.length ? items.filter((part) => saved.length ? saved.includes(JSON.stringify(part.value))
    : keys.slice(offset * pageSize, (offset + 1) * pageSize).includes(JSON.stringify(part.value))) : items.slice(offset * pageSize, (offset + 1) * pageSize);
  const visible = displayed.map((part) => JSON.stringify(part.value));
  const hourAxis = mode !== 'daily';
  const bucketTitle = t(mode === 'daily' ? 'explore.day' : 'explore.hour');
  const title = `${t('hit.title')} · ${t(`hit.level.${dimension}`)} · ${bucketTitle}`;
  const lines = model.lines.filter((line) => visible.includes(line.key));
  const summary = useMemo<Record<string, string>>(() => Object.fromEntries(lines.map(({ key, summary: value }) => [key, value])), [lines]);
  const charts = useMemo<CacheChartSpec[]>(() => {
    if (!lines.length) return [];
    const withData = points.filter((point, i) => (mode === 'continuous' && points[i - 1] && points[i - 2]?.values[lines[0]?.key ?? ''] !== undefined) || lines.some((line) => point.values[line.key] != null));
    return [{
      id: `${id}-${dimension}-${mode}`, title, unit: '%', lines: lines.map(({ key, label, color }) => ({ key, label, color })), summary,
      points: withData.map((point) => ({ ...point, values: Object.fromEntries(visible.map((key) => [key, point.values[key]])), display: Object.fromEntries(visible.map((key) => [key, point.display[key]])) })),
    }];
  }, [id, mode, dimension, title, lines, points, visible, summary]);
  const latest = [...points].reverse().find((point) => visible.some((key) => point.values[key] != null));
  function jump(part: CachePart) {
    if (dimension !== 'site' && dimension !== 'account' && dimension !== 'key') return;
    const selected: CacheHitSelection = { ...model.selection };
    if (dimension === 'site') { selected.account = undefined; selected.key = undefined; }
    if (dimension === 'account') { selected.key = undefined; }
    selected[dimension] = part;
    setPicked([]);
    setOffset(0);
    onChange(selected);
  }
  function toggle(key: string) {
    setPicked(saved.includes(key) ? saved.filter((other) => other !== key) : [...saved, key]);
  }
  function chartDisplay(key: string) {
    const chart = charts[0];
    if (!chart) return '—';
    for (const point of [...chart.points].reverse()) {
      const value = point.display?.[key];
      if (point.values[key] != null && value !== undefined) return value;
    }
    return '—';
  }

  return <section className="mh-hit" aria-labelledby={`${id}-title`} data-hit-dimension={dimension}>
    <header className="mh-hit-head">
      <div><h2 id={`${id}-title`}>{t('hit.title')}</h2><p>{t('hit.hint')}</p></div>
      <span className="mh-hit-route"><b>{t('hit.level.site')}</b><RightOutlined /><b>{t('hit.level.account')}</b>
        <RightOutlined /><b>{t('hit.level.key')}</b><RightOutlined /><b>{t('hit.level.model')}</b></span>
    </header>
    <nav className="mh-hit-path" aria-label={t('hit.pathLabel')}>
      <Button size="small" type="text" aria-current={!path.length ? 'location' : undefined}
        onClick={() => { onChange({}); setPicked([]); setOffset(0); }}>{t('hit.allSites')}</Button>
      {path.map((part, index) => <span key={part.dim}>
        <RightOutlined aria-hidden />
        <Button size="small" type="text" aria-current={index === path.length - 1 ? 'location' : undefined} onClick={() => {
          const keep = Object.fromEntries(path.slice(0, index + 1).map((item) => [item.dim, item]));
          onChange(keep);
          setPicked([]);
          setOffset(0);
        }}>{cacheHitLabel(part)} <small>{t(`hit.level.${part.dim}`)}</small></Button>
      </span>)}
    </nav>
    {!scoped.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('hit.noRows')} /> : <>
      <div className="mh-hit-summary">
        <span>{t('hit.basisLabel')} <strong>{t(`hit.level.${dimension}`)}</strong></span>
        <span>{t(mode === 'daily' ? 'hit.days' : 'hit.hours', { count: axis.length })}</span>
        <span>{saved.length ? t('hit.comparing', { count: saved.length }) : t('hit.seriesCount', { count: keys.length })}</span>
      </div>
      {path.length > 0 && next && <div>
        <Button size="small" type="text" disabled={path.some((part) => typeof part.value === 'number' && part.value <= 0)}
          onClick={() => onFilter(path)}>{t('hit.apply')}</Button>
      </div>}
      {charts.length ? <div className="mh-hit-plot" data-series={charts[0].lines.length}><CacheCharts charts={charts} onInspect={(index) => {
        const chart = charts[0];
        const point = chart?.points[index];
        if (!point) return;
        const bucket = axis.find((item) => item.label === point.label);
        if (!bucket) return;
        onInspect(scoped.filter((row) => (hourAxis ? cacheHitSlot(row) === bucket.key : row.day === bucket.key)
          && visible.includes(JSON.stringify(cachePart(row, dimension).value))), `${title} · ${point.label}`);
      }} format={(_, key) => chartDisplay(key)} /></div>
        : <div className="mh-hit-empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('hit.noHours')} /></div>}
      <p className="mh-hit-basis">{t('hit.basisNote')} {dimension === 'model' ? t('hit.modelNote') : t('hit.groupNote')}</p>
      <div className="mh-hit-series" role="group" aria-label={t('hit.seriesLabel')}>
        {items.map((part, index) => {
          const key = JSON.stringify(part.value);
          const isVisible = visible.includes(key);
          return <Tooltip key={key} title={t(next ? 'hit.drillHint' : 'hit.compareHint')}>
            <button type="button" className="mh-hit-item" aria-pressed={isVisible && keys.includes(key)}
              aria-label={next ? t('hit.drillAria', { name: cacheHitLabel(part), next: t(`hit.level.${next}`) })
                : t('hit.seriesAria', { label: cacheHitLabel(part), color: index + 1 })}
              onClick={() => next ? jump(part) : toggle(key)}>
              <i style={{ background: cacheHitColor(index) }} /><span>{cacheHitLabel(part)}</span>
              <b>{isVisible && latest ? latest.display[key] : keys.includes(key) ? cacheHitRateText(cacheHitAt(scoped, { ...model.selection, [dimension]: part }), locale) : '—'}</b>
              {next && <RightOutlined aria-hidden />}
            </button>
          </Tooltip>;
        })}
      </div>
      <footer className="mh-hit-footer">
        <span>{saved.length ? t('hit.compareHint') : t('hit.pageHint')}</span>
        {saved.length > 0 && <Button size="small" type="link" onClick={() => setPicked([])}>{t('hit.reset')}</Button>}
        {saved.length === 0 && keys.length > pageSize && <span className="mh-hit-pager">
          <span>{t('hit.pageOf', { from: offset * pageSize + 1, to: Math.min(keys.length, (offset + 1) * pageSize), total: keys.length })}</span>
          <Button size="small" disabled={offset <= 0} onClick={() => setOffset(offset - 1)}>{t('hit.previous')}</Button>
          <Button size="small" disabled={(offset + 1) * pageSize >= keys.length} onClick={() => setOffset(offset + 1)}>{t('hit.next')}</Button>
        </span>}
      </footer>
    </>}
    <p className="mh-hit-note">{!scoped.length && path.length ? t('hit.noRowsNote') + ' ' : ''}{t('hit.note')}</p>
  </section>;
}

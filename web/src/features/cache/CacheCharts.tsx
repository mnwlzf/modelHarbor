import { type ComponentRef, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Empty, Tooltip } from 'antd';
import { useTranslation } from 'react-i18next';
import { DASH } from '@/lib/format';
import './CacheCharts.css';

export type CacheChartPoint = {
  label: string;
  values: Record<string, number | null>;
  /** Exact display strings, e.g. for USD projected onto the numeric axis. */
  display?: Record<string, string>;
  /** Omitted hours between two known points, not a null sample. */
  gapBefore?: boolean;
};
export type CacheChartLine = { key: string; label: string; color: string };
export type CacheChartSpec = {
  id: string;
  title: string;
  unit: string;
  lines: CacheChartLine[];
  points: CacheChartPoint[];
  summary?: Record<string, string>;
  peak?: boolean;
};

type Props = {
  charts: CacheChartSpec[];
  onInspect?: (index: number) => void;
  format?: (value: number, lineKey: string) => string;
};
type Cursor = { id: string; index: number } | null;

const top = 14;
const defaultHeight = 184;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

function valueAt(point: CacheChartPoint, key: string) {
  const value = point.values[key];
  return Number.isFinite(value) ? value : null;
}

function geometry(chart: CacheChartSpec, lines: CacheChartLine[], width: number, locale: string, height: number) {
  const { points, unit } = chart;
  const bottom = height - 30;
  const percent = unit === '%';
  let low = 0;
  let high = 0;
  let hasData = false;
  let peak: CacheChartPoint | undefined;
  let peakValue = -Infinity;
  for (const point of points) {
    for (const line of lines) {
      const value = valueAt(point, line.key);
      if (value === null) continue;
      hasData = true;
      low = Math.min(low, value);
      high = Math.max(high, value);
      if (line === lines[0] && value > peakValue) {
        peakValue = value;
        peak = point;
      }
    }
  }

  // Keep zero on a grid line even when net savings cross it.
  const intervals = low < 0 && high > 0 ? 3 : 4;
  const rawStep = (high - low || 1) / intervals;
  const scale = 10 ** Math.floor(Math.log10(rawStep));
  const rounded = Math.ceil(rawStep / scale * 2) * scale / 2;
  const step = percent ? 25 : unit === 'USD' ? rounded : Math.ceil(rounded);
  const min = Math.floor(low / step) * step;
  const max = min + 4 * step;
  const y = (value: number) => bottom - (value - min) / (max - min) * (bottom - top);
  const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumSignificantDigits: 4 });
  const ticks = Array.from({ length: 5 }, (_, i) => {
    const value = (Math.round(min / step) + i) * step;
    return { y: y(value), label: percent ? `${value}%` : compact.format(value) };
  });
  const left = Math.max(42, ...ticks.map(tick => tick.label.length * 7 + 12));
  const right = Math.max(left + 1, width - 18);
  const last = points.length - 1;
  const x = (index: number) => last > 0 ? left + index / last * (right - left) : (left + right) / 2;
  const nearest = (px: number) => clamp(Math.round((px - left) / (right - left) * last), 0, last);
  const labelWidth = points.reduce((w, point) => Math.max(w, point.label.length * 6.5 + 22), 66);
  const count = Math.min(points.length, Math.max(2, Math.floor((right - left) / labelWidth)));
  const labels = Array.from({ length: count }, (_, i) => {
    const index = Math.round(i * last / Math.max(1, count - 1));
    return { index, x: clamp(x(index), labelWidth / 2, width - labelWidth / 2) };
  });

  const curves = lines.map(({ key, color }) => {
    let path = '';
    let area = '';
    let gaps = '';
    const dots = [];
    const values = points.map(point => valueAt(point, key));
    let start = 0;
    for (let i = 0; i <= last; i++) {
      const value = values[i];
      if (value === null) continue;
      const px = x(i);
      const py = y(value);
      const previous = values[i - 1];
      const begins = previous == null || points[i].gapBefore;
      const ends = values[i + 1] == null || points[i + 1].gapBefore;
      if (begins) {
        if (previous != null) gaps += `M${x(i - 1)} ${y(previous)}L${px} ${py}`;
        start = i;
        path += `M${px} ${py}`;
        area += `M${px} ${y(0)}V${py}`;
      } else {
        const bend = (px - x(i - 1)) * 0.28;
        const segment = `C${x(i - 1) + bend} ${y(previous)},${px - bend} ${py},${px} ${py}`;
        path += segment;
        area += segment;
      }
      if (ends) area += `V${y(0)}H${x(start)}Z`;
      if (begins || ends || last < 8) dots.push(<circle key={i} cx={px} cy={py} r={3.35} />);
    }
    return { key, color, path, area, gaps, dots };
  });
  return { hasData, peak, left, right, x, y, nearest, ticks, labels, curves };
}

function Chart({ chart, cursor, move, onInspect, format, height }: Omit<Props, 'charts'> & {
  chart: CacheChartSpec;
  cursor: Cursor;
  move: (next: Cursor) => void;
  height: number;
}) {
  const { t, i18n } = useTranslation('cache');
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const gradient = useId();
  const plot = useRef<HTMLDivElement>(null);
  const tooltip = useRef<ComponentRef<typeof Tooltip>>(null);
  const [width, setWidth] = useState(520);
  const [solo, setSolo] = useState<string>();
  const { points, lines, id } = chart;
  const bottom = height - 30;
  const selected = lines.length > 1 ? lines.find(line => line.key === solo) : undefined;
  const visible = useMemo(() => selected ? [selected] : lines, [selected, lines]);
  const graph = useMemo(() => geometry(chart, visible, width, locale, height), [chart, visible, width, locale, height]);
  const { x, y, peak, curves } = graph;
  const index = cursor?.index ?? -1;
  const point = points[index];
  const active = cursor?.id === id && !!point;

  useLayoutEffect(() => {
    tooltip.current?.forceAlign();
  }, [index, width]);

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(plot.current!);
    return () => observer.disconnect();
  }, []);

  function display(sample: CacheChartPoint, key: string) {
    const value = valueAt(sample, key);
    if (value === null) return DASH;
    return sample.display?.[key] ?? format?.(value, key) ?? value.toLocaleString(locale);
  }
  function show(next: number) {
    if (!active || index !== next) move({ id, index: next });
  }
  function inspect(next: number) {
    if (!onInspect) return show(next);
    move(null);
    onInspect(next);
  }
  const nearest = (clientX: number) => graph.nearest(clientX - plot.current!.getBoundingClientRect().left);
  const last = points.length - 1;
  const main = visible[0];

  return <article className="mh-cache-chart">
    <header>
      <h3>{chart.title} <small>{chart.unit}</small></h3>
      {chart.peak !== false && peak && <span className="mh-cache-peak">
        {lines.length > 1 && <span>{main.label} </span>}{t('charts.peak')} {display(peak, main.key)} · {peak.label}
      </span>}
    </header>
    <div className="mh-cache-legend">
      {lines.map(line => {
        const text = <span className="mh-cache-series">
          <i style={{ background: line.color }} />
          <span>{line.label}</span>
          <b style={{ color: line.color }}>{point ? display(point, line.key) : chart.summary?.[line.key]}</b>
        </span>;
        return lines.length === 1 ? <span key={line.key}>{text}</span> : (
          <Button key={line.key} type="text" size="small" aria-pressed={selected === line}
            title={t('charts.solo', { label: line.label })} data-muted={!!selected && selected !== line}
            onClick={() => setSolo(selected === line ? undefined : line.key)}>{text}</Button>
        );
      })}
    </div>
    <div ref={plot} className="mh-cache-plot" data-inspect={!!onInspect} style={{ minHeight: height }}>
      {!graph.hasData ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('charts.empty')} /> : <>
        <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} tabIndex={0} role="group"
          aria-label={chart.title} aria-description={onInspect ? t('charts.keys') : undefined}
          onPointerMove={event => { if (event.pointerType !== 'touch') show(nearest(event.clientX)); }}
          onPointerLeave={() => { if (active) move(null); }} onBlur={() => { if (active) move(null); }}
          onClick={event => inspect(nearest(event.clientX))}
          onFocus={event => { if (event.currentTarget.matches(':focus-visible')) show(0); }}
          onKeyDown={event => {
            switch (event.key) {
              case 'ArrowLeft': show(Math.max(0, index - 1)); break;
              case 'ArrowRight': show(Math.min(last, index + 1)); break;
              case 'Home': show(0); break;
              case 'End': show(last); break;
              case 'Enter': inspect(active ? index : 0); break;
              case 'Escape': move(null); break;
              default: return;
            }
            event.preventDefault();
          }}>
          <defs><linearGradient id={gradient} x2="0%" y2="100%">
            <stop stopColor={main.color} stopOpacity={0.2} />
            <stop offset="100%" stopColor={main.color} stopOpacity={0.015} />
          </linearGradient></defs>
          <g aria-hidden="true">
            {graph.ticks.map(tick => <g key={tick.y}>
              <path d={`M${graph.left} ${tick.y}H${graph.right}`} stroke="var(--mh-border)" strokeDasharray="3 4" />
              <text x={graph.left - 8} y={tick.y + 4} textAnchor="end">{tick.label}</text>
            </g>)}
            {graph.labels.map(label => <text key={label.index} x={label.x} y={height - 6} textAnchor="middle">
              {points[label.index].label}
            </text>)}
            <path d={curves[0].area} fill={`url(#${gradient})`} />
            {curves.map(curve => <g key={curve.key} fill="none" stroke={curve.color}>
              <path d={curve.path} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
              {curve.gaps && <path d={curve.gaps} strokeWidth={1.5} strokeDasharray="3 4" opacity={0.55} />}
              <g fill={curve.color} stroke="var(--mh-bg-container)" strokeWidth={1.2}>{curve.dots}</g>
            </g>)}
            {point && <g transform={`translate(${x(index)} 0)`}>
              <path d={`M0 ${top - 5}V${bottom}`} stroke="var(--mh-text-tertiary)" strokeDasharray="4 3" />
              {visible.map(line => {
                const value = valueAt(point, line.key);
                return value === null ? null : <circle key={line.key} cy={y(value)} r={4.5}
                  fill={line.color} stroke="var(--mh-bg-container)" strokeWidth={2} />;
              })}
            </g>}
          </g>
        </svg>
        {active && <Tooltip ref={tooltip} open trigger={[]} placement={x(index) > width / 2 ? 'left' : 'right'}
          styles={{ root: { pointerEvents: 'none' } }} title={<div className="mh-cache-chart-tip" role="status">
            <strong>{point.label}</strong>
            {visible.map(line => <div key={line.key}>
              <i style={{ background: line.color }} /><span>{line.label}</span><b>{display(point, line.key)}</b>
            </div>)}
          </div>}>
          <span className="mh-cache-anchor" style={{ left: x(index) }} />
        </Tooltip>}
      </>}
    </div>
  </article>;
}

// FR-UI-018: all trend tiles use the same ordered time buckets. Comparison has its own cursor.
export function CacheCharts({ charts, onInspect, format, height = defaultHeight }: Props & { height?: number }) {
  const [cursor, setCursor] = useState<Cursor>(null);
  return <div className="mh-cache-charts">
    {charts.map(chart => <Chart key={chart.id} chart={chart} cursor={cursor} move={setCursor} height={height}
      onInspect={onInspect} format={format} />)}
  </div>;
}

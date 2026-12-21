import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConsumptionDay } from '@/api/types';
import { dayStateKey, money, shortDay, weekday, type SeriesKey } from './cost-bento-utils';

interface Props {
  days: readonly ConsumptionDay[];
  calendarDays: number;
  series: SeriesKey;
  locale: string;
  onPickDay: (day: string) => void;
}

function niceCeil(max: number): number {
  if (!(max > 0) || !Number.isFinite(max)) return 1;
  const exp = Math.floor(Math.log(max) / Math.LN10);
  const base = 10 ** exp;
  const frac = max / base;
  const choices = [1, 1.2, 1.6, 2, 2.5, 3, 4, 5, 6, 8, 10];
  for (const choice of choices) if (frac <= choice + 1e-9) return choice * base;
  return 10 * base;
}

function axisLabel(value: number, step: number, locale: string): string {
  let decimals = 0;
  for (let d = 0; d <= 4; d++) {
    if (Math.abs(step * 10 ** d - Math.round(step * 10 ** d)) < 1e-7) {
      decimals = d;
      break;
    }
  }
  return `$${new Intl.NumberFormat(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value)}`;
}

function valueOf(day: ConsumptionDay, series: SeriesKey): string | null {
  return series === 'combined' ? day.combinedActualUsd : day.actualUsd;
}

// FR-UI-016: stacked daily bars; hover/focus gives a summary, click opens that day's ledger.
export default function CostBentoChart({ days, calendarDays, series, locale, onPickDay }: Props) {
  const { t } = useTranslation('cost');
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return undefined;
    const measure = () => setWidth(Math.round(node.clientWidth));
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const layout = useMemo(() => {
    const W = width || 600;
    const compact = W < 460;
    const H = compact ? 188 : 160;
    const padL = compact ? 38 : 46;
    const padR = compact ? 10 : 16;
    const padT = compact ? 30 : 34;
    const padB = compact ? 45 : 47;
    const plotL = padL;
    const plotR = W - padR;
    const plotT = padT;
    const plotB = H - padB;
    const plotW = Math.max(1, plotR - plotL);
    const plotH = Math.max(1, plotB - plotT);
    const n = Math.max(1, days.length);
    const stepX = plotW / n;
    let barW = Math.min(compact ? 26 : 34, Math.max(14, stepX * 0.34));
    if (n === 1) barW = Math.min(compact ? 48 : 64, plotW * 0.2);
    const centers = days.map((_, i) => plotL + stepX * (i + 0.5));
    const rawValues = days.map((day) => valueOf(day, series));
    const known = rawValues.map((raw) => (raw === null || raw === '' ? null : Number(raw))).filter((v): v is number => v !== null && Number.isFinite(v));
    const maxValue = known.length ? Math.max(...known) : 0;
    const yMax = niceCeil(maxValue);
    const step = yMax / 4;
    let peakIndex = -1;
    rawValues.forEach((raw, i) => {
      if (raw === null || raw === '') return;
      const v = Number(raw);
      if (peakIndex < 0 || v > Number(rawValues[peakIndex])) peakIndex = i;
    });
    const todayIndex = days.findIndex((day) => day.state === 'today');
    return { W, H, compact, plotL, plotR, plotT, plotB, plotW, plotH, stepX, barW, centers, rawValues, yMax, step, peakIndex, todayIndex };
  }, [days, series, width]);

  const hasData = layout.rawValues.some((raw) => raw !== null && raw !== '');
  if (!days.length || !hasData) {
    return (
      <div className="mhb-chart-wrap mhb-chart-empty-wrap">
        <div className="chart-empty">
          <b>{t('bento.chart.emptyTitle')}</b>
          <span>{t('bento.chart.emptyBody')}</span>
        </div>
      </div>
    );
  }

  const { W, H, compact, plotL, plotR, plotT, plotB, plotW, plotH, barW, centers, rawValues, yMax, step, peakIndex, todayIndex } = layout;
  const barX = (index: number) => centers[index] - barW / 2;
  const bars = days.map((day, index) => {
    const raw = rawValues[index];
    if (raw === null || raw === '') return null;
    const total = Number(raw);
    const actual = day.actualUsd === null ? null : Number(day.actualUsd);
    const probeRaw = day.probe.actualUsd;
    const probe = probeRaw === null ? null : Number(probeRaw);
    const totalH = Math.max(2, Math.min(plotH, total / yMax * plotH));
    const business = series === 'combined' ? (actual ?? 0) : total;
    const probePart = series === 'combined'
      ? (probe ?? Math.max(0, total - business))
      : 0;
    return { day, index, total, totalH, business, probePart };
  });
  const activeBar = active !== null ? bars[active] : null;
  const activeDay = active !== null ? days[active] : null;
  const activeRaw = active !== null ? rawValues[active] : null;

  const onPointerEnter = (event: PointerEvent<SVGGElement>, index: number) => {
    if (event.pointerType === 'mouse') setActive(index);
  };
  const onKeyDown = (event: KeyboardEvent<SVGGElement>, index: number) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onPickDay(days[index].day);
    }
  };

  const tipLeft = active !== null ? Math.max(4, Math.min(W - 212, centers[active] - 104)) : 0;

  return (
    <div ref={wrapRef} className="mhb-chart-wrap" style={{ height: H }}>
      {width > 0 ? (
        <svg className="ec-svg" viewBox={`0 0 ${W} ${H}`} width="100%" height="100%" preserveAspectRatio="xMidYMid meet" role="group" aria-label={t('bento.chart.aria')}>
          <defs>
            <linearGradient id="mhb-grad-biz" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--mh-brand-hover)" />
              <stop offset="1" stopColor="var(--mh-brand)" />
            </linearGradient>
            <linearGradient id="mhb-grad-probe" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--mh-status-warning)" />
              <stop offset="1" stopColor="var(--mh-chart-3)" />
            </linearGradient>
          </defs>
          {[0, 1, 2, 3, 4].map((grid) => {
            const y = plotT + plotH * (1 - grid / 4);
            return (
              <g key={grid}>
                <line className={`ec-grid${grid === 0 ? ' ec-base' : ''}`} x1={plotL} y1={y} x2={plotR} y2={y} />
                <text className="ec-axis" x={plotL - 7} y={y + 3.5} textAnchor="end">{axisLabel(step * grid, step, locale)}</text>
              </g>
            );
          })}
          <text className="ec-axis" x={plotL} y="16">{t(series === 'combined' ? 'bento.chart.axisCombined' : 'bento.chart.axisBusiness')}</text>
          {calendarDays > days.length ? <text className="ec-axis" x={plotR} y="16" textAnchor="end">{t('bento.chart.emptyDaysNote')}</text> : null}
          {days.map((_, index) => (
            <rect key={`track-${index}`} className="ec-bar-bg" x={barX(index)} y={plotT + 5} width={barW} height={plotB - plotT - 5} rx={Math.min(barW / 2, 16)} />
          ))}
          {bars.map((bar) => {
            if (!bar) return null;
            const x = barX(bar.index);
            const rx = Math.min(barW / 2, 7);
            const onlyProbe = series === 'combined' && bar.business <= 0 && bar.probePart > 0;
            let businessH = 0;
            let probeH = 0;
            if (series === 'combined') {
              businessH = bar.business > 0 ? Math.max(1.2, Math.min(bar.totalH, bar.business / yMax * plotH)) : 0;
              probeH = bar.probePart > 0 ? Math.max(onlyProbe ? bar.totalH : 1.2, bar.totalH - businessH) : 0;
              if (businessH + probeH > bar.totalH) probeH = Math.max(0, bar.totalH - businessH);
            } else {
              businessH = bar.totalH;
            }
            return (
              <g key={`bar-${bar.day.day}`} className="ec-bar-group">
                {onlyProbe ? (
                  <rect className="ec-bar-single" x={x} y={plotB - bar.totalH} width={barW} height={bar.totalH} rx={rx} />
                ) : (
                  <>
                    {businessH > 0 ? <rect className="ec-bar-biz" x={x} y={plotB - businessH} width={barW} height={businessH} rx={rx} /> : null}
                    {probeH > 0 ? <rect className="ec-bar-probe" x={x} y={plotB - businessH - probeH} width={barW} height={probeH} rx={rx} /> : null}
                  </>
                )}
              </g>
            );
          })}
          {bars.map((bar) => {
            if (!bar) return null;
            const label = money(rawValues[bar.index], locale);
            let anchor: 'start' | 'middle' | 'end' = 'middle';
            let labelX = centers[bar.index];
            if (labelX - label.length * 3.3 < 2) { anchor = 'start'; labelX = Math.max(2, barX(bar.index)); }
            if (anchor === 'middle' && labelX + label.length * 3.3 > W - 2) { anchor = 'end'; labelX = Math.min(W - 2, barX(bar.index) + barW); }
            const y = Math.max(plotT + 11, plotB - bar.totalH - 7);
            return <text key={`value-${bar.day.day}`} className={`ec-value${bar.index === peakIndex ? ' is-peak' : ''}`} x={labelX} y={y} textAnchor={anchor}>{label}</text>;
          })}
          {days.map((day, index) => {
            const isPeak = index === peakIndex;
            const isToday = index === todayIndex;
            const suffix = W >= 300
              ? isToday ? ` · ${t('bento.chart.todayTag')}` : isPeak ? ` · ${t('bento.chart.peakTag')}` : ''
              : '';
            return (
              <g key={`x-${day.day}`}>
                <text className="ec-date" x={centers[index]} y={plotB + (compact ? 18 : 20)} textAnchor="middle">{shortDay(day.day)}</text>
                <text className="ec-weekday" x={centers[index]} y={plotB + (compact ? 31 : 34)} textAnchor="middle">{weekday(day.day, locale)}{suffix}</text>
              </g>
            );
          })}
          {bars.map((bar) => {
            if (!bar) return null;
            const x = barX(bar.index);
            const top = plotB - bar.totalH;
            const text = `${shortDay(bar.day.day)} ${weekday(bar.day.day, locale)}, ${t(dayStateKey(bar.day.state))}, ${t(series === 'combined' ? 'bento.chart.ariaCombined' : 'bento.chart.ariaBusiness')} ${money(series === 'combined' ? bar.day.combinedActualUsd : bar.day.actualUsd, locale)}, ${t('bento.common.business')} ${money(bar.day.actualUsd, locale)}, ${t('bento.common.probe')} ${money(bar.day.probe.actualUsd, locale)}, ${t('bento.common.listed')} ${money(bar.day.listedUsd, locale)}`;
            return (
              <g
                key={`hit-${bar.day.day}`}
                className="ec-point"
                tabIndex={0}
                role="button"
                aria-label={text}
                onPointerEnter={(event) => onPointerEnter(event, bar.index)}
                onPointerLeave={() => setActive((current) => (current === bar.index ? null : current))}
                onFocus={() => setActive(bar.index)}
                onBlur={() => setActive((current) => (current === bar.index ? null : current))}
                onClick={(event) => { event.stopPropagation(); onPickDay(bar.day.day); }}
                onKeyDown={(event) => onKeyDown(event, bar.index)}
              >
                <rect className="ec-hit" x={x - 10} y={plotT - 4} width={barW + 20} height={plotB - plotT + 26} />
                <rect className="ec-halo" x={x - 5} y={top - 5} width={barW + 10} height={bar.totalH + 10} rx={Math.min(barW / 2 + 4, 11)} />
              </g>
            );
          })}
        </svg>
      ) : null}
      {activeBar && activeDay && activeRaw !== null && active !== null ? (
        <div className="mhb-chart-tip" style={{ left: tipLeft, top: 4 }} role="status">
          <div className="tip-head">
            <span className="tip-date">{shortDay(activeDay.day)} · {weekday(activeDay.day, locale)}</span>
            <span className="tip-state">{t(dayStateKey(activeDay.state))}</span>
          </div>
          <div className="tip-main">
            <span>{t(series === 'combined' ? 'bento.chart.labelCombined' : 'bento.chart.labelBusiness')}</span>
            <b>{money(activeRaw, locale)}</b>
          </div>
          <div className="tip-rows">
            <div className="tip-row"><span>{t('bento.common.business')}</span><b>{money(activeDay.actualUsd, locale)}</b></div>
            <div className="tip-row"><span>{t('bento.common.probe')}</span><b>{money(activeDay.probe.actualUsd, locale)}</b></div>
            <div className="tip-row"><span>{t('bento.common.listed')}</span><b>{money(activeDay.listedUsd, locale)}</b></div>
            <div className="tip-row"><span>{t('bento.common.requests')}</span><b>{numberText(activeDay.requests, locale)}</b></div>
            <div className="tip-row"><span>{t('bento.common.pending')}</span><b>{numberText(activeDay.pending, locale)}</b></div>
          </div>
          <div className="tip-foot">{t('bento.chart.tipHint')}</div>
        </div>
      ) : null}
    </div>
  );
}

function numberText(value: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(value);
}

// FR-UI-044: dark command-center pipeline. One visible upstream account is one
// shared five-station line; every routing model is a glowing capsule inside the
// conveyor band at its real station. A newer snapshot moves the same capsule to
// a new station only when the real evidence state changes. No looped motion or
// fake replay exists here.
// Presentational only: no fetching, no writes, no browser-clock state judgment.
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { CanvasModel, CanvasNodeId, CanvasNode } from './canvas-contract';
import {
  buildPipelineAccounts,
  PIPELINE_STATION_IDS,
  type PipelineAccount,
  type PipelineChip,
} from './pipeline-model';
import './ModelPipelineCanvas.css';

export interface ModelPipelineCanvasProps {
  model: CanvasModel;
  empty?: boolean;
}

const DASH = '\u2014';
/** Layout contract shared with ModelPipelineCanvas.css. */
export const PIPELINE_BELT_TOP = 132;
export const PIPELINE_CHIP_TOP = PIPELINE_BELT_TOP + 24;
export const PIPELINE_CHIP_HEIGHT = 42;
export const PIPELINE_CHIP_ROW_STEP = 52;
const STATION_CENTERS: Record<CanvasNodeId, number> = {
  entry: 10,
  queue: 30,
  gates: 50,
  execute: 70,
  next: 90,
};
const ACCOUNT_ACCENTS = ['#22d3ee', '#a78bfa', '#f472b6', '#fbbf24', '#34d399', '#60a5fa'];
const STATION_KEYS: Record<CanvasNodeId, { name: string; unit: string }> = {
  entry: { name: 'canvas.node.entry.name', unit: 'canvas.node.entry.metricUnit' },
  queue: { name: 'canvas.node.queue.name', unit: 'canvas.node.queue.metricUnit' },
  gates: { name: 'canvas.node.gates.name', unit: 'canvas.node.gates.metricUnit' },
  execute: { name: 'canvas.node.execute.name', unit: 'canvas.node.execute.metricUnit' },
  next: { name: 'canvas.node.next.name', unit: 'canvas.node.next.metricUnit' },
};
const EVENT_STATUS_KEYS = new Set(['passed', 'failed', 'retry']);

type AccentStyle = CSSProperties & Record<'--mp-tab-accent', string>;

function fmt(value: number): string {
  return new Intl.NumberFormat('en-US').format(value);
}

function stationNode(flow: CanvasNode[], id: CanvasNodeId): CanvasNode | undefined {
  return flow.find((node) => node.id === id);
}

function toneClass(tone: string): string {
  return `mp-tone-${tone}`;
}

function eventStatus(status: string): 'passed' | 'failed' | 'retry' | 'other' {
  return EVENT_STATUS_KEYS.has(status) ? (status as 'passed' | 'failed' | 'retry') : 'other';
}

export function ModelPipelineCanvas({ model, empty = false }: ModelPipelineCanvasProps) {
  const { t, i18n } = useTranslation('probeWorkspace');
  const accounts = useMemo(() => buildPipelineAccounts(model.flows ?? []), [model.flows]);
  const [focusAccountId, setFocusAccountId] = useState<string | null>(null);

  useEffect(() => {
    if (focusAccountId && !accounts.some((account) => account.id === focusAccountId)) {
      setFocusAccountId(null);
    }
  }, [accounts, focusAccountId]);

  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const timeZone = model.timeZone ?? 'Asia/Shanghai';
  const timeFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }),
    [locale, timeZone],
  );

  if (empty || accounts.length === 0) {
    return (
      <section className="mp mp-empty-shell" aria-label={t('canvas.labels.modelCanvasAria')}>
        <div className="mp-empty" role="status">
          <span className="mp-empty-mark" aria-hidden="true" />
          <p>{t('canvas.labels.emptyFilterModels')}</p>
        </div>
      </section>
    );
  }

  const stateLabel = (stateId: string): string =>
    t(`canvas.state.${stateId}.label`, { defaultValue: stateId });
  const focusIndex = Math.max(
    0,
    accounts.findIndex((account) => account.id === focusAccountId),
  );
  const focused = accounts[focusIndex] as PipelineAccount;
  const stationCards = PIPELINE_STATION_IDS.map((station) => ({
    station,
    node: stationNode(focused.flow.nodes, station),
  }));
  const chipsByStation = new Map<CanvasNodeId, PipelineChip[]>();
  for (const chip of focused.chips) {
    const list = chipsByStation.get(chip.station) ?? [];
    list.push(chip);
    chipsByStation.set(chip.station, list);
  }
  const maxRows = Math.max(
    1,
    ...PIPELINE_STATION_IDS.map((station) => chipsByStation.get(station)?.length ?? 0),
  );
  const bandHeight = maxRows * PIPELINE_CHIP_ROW_STEP + 40;
  const stageHeight = PIPELINE_BELT_TOP + bandHeight;
  const latest =
    focused.events.length > 0 ? focused.events[focused.events.length - 1] : undefined;
  const latestStatus = latest ? eventStatus(latest.status) : 'other';

  return (
    <section className="mp" aria-label={t('canvas.labels.modelCanvasAria')}>
      <header className="mp-top">
        <div className="mp-brand">
          <span className="mp-brand-mark" aria-hidden="true" />
          <span className="mp-brand-text">
            <b>MODEL PIPELINE</b>
            <i>{t('canvas.models.boardTitle')}</i>
          </span>
        </div>

        <div className="mp-account-tabs" role="tablist" aria-label={t('canvas.models.accountTabsAria')}>
          {accounts.map((account, index) => {
            const active = account.id === focused.id;
            const style: AccentStyle = {
              '--mp-tab-accent': ACCOUNT_ACCENTS[index % ACCOUNT_ACCENTS.length] as string,
            };
            return (
              <button
                key={`tab-${account.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={`${account.siteName} / ${account.accountName} · ${t('canvas.flow.accountModels', { count: account.modelCount })}`}
                className={`mp-account-tab${active ? ' is-active' : ''}`}
                style={style}
                onClick={() => setFocusAccountId(account.id)}
              >
                <span className="mp-tab-dot" aria-hidden="true" />
                <span className="mp-tab-account">{account.accountName}</span>
                <span className="mp-tab-site">{account.siteName}</span>
                <span className="mp-tab-count">{fmt(account.modelCount)}</span>
              </button>
            );
          })}
        </div>

        <span className="mp-live-badge">
          <i aria-hidden="true" />
          {t('canvas.models.liveNow')}
          <b>5s</b>
        </span>
      </header>

      <article className="mp-account" aria-label={`${focused.siteName} / ${focused.accountName}`}>
        <header className="mp-hero">
          <div className="mp-hero-title">
            <span className="mp-hero-kicker">
              {focused.siteName} <i aria-hidden="true">/</i> {t('canvas.flow.accountOverline')}
            </span>
            <h2>{focused.accountName}</h2>
          </div>
          <div className="mp-hero-stats">
            <div className="mp-hero-stat">
              <b>{fmt(focused.modelCount)}</b>
              <span>{t('canvas.models.statModels')}</span>
            </div>
            <div className="mp-hero-stat">
              <b>{fmt(focused.total)}</b>
              <span>{t('canvas.models.statEvidence')}</span>
            </div>
            <div className="mp-hero-stat">
              <b>{fmt(focused.events.length)}</b>
              <span>{t('canvas.models.statExecutions')}</span>
            </div>
          </div>
        </header>

        <div className="mp-line">
          <div className="mp-line-inner" style={{ height: stageHeight }}>
            <div className="mp-belt" aria-hidden="true" style={{ top: PIPELINE_BELT_TOP }}>
              <span className="mp-belt-glow" />
              <span className="mp-belt-grid" />
              <span className="mp-belt-chevrons" />
            </div>

            <div className="mp-stations">
              {stationCards.map(({ station, node }) => {
                const name = t(STATION_KEYS[station].name);
                const unit = t(STATION_KEYS[station].unit);
                return (
                  <div
                    className={`mp-station mp-station-${station}`}
                    key={`${focused.id}-${station}`}
                  >
                    <div className="mp-orb" aria-hidden="true">
                      <span className="mp-orb-halo" />
                      <span className="mp-orb-ring" />
                      <span className="mp-orb-core">{node?.num ?? DASH}</span>
                    </div>
                    <div
                      className="mp-station-meta"
                      aria-label={`${node?.num ?? ''} ${name} ${node?.metric ?? DASH} ${unit}`}
                    >
                      <span className="mp-station-name">{name}</span>
                      <span className="mp-station-metric">
                        <b>{node?.metric ?? DASH}</b>
                        <i>{unit}</i>
                      </span>
                    </div>
                    <span className="mp-station-beam" aria-hidden="true" />
                  </div>
                );
              })}
            </div>

            <div
              className="mp-chip-layer"
              role="list"
              aria-label={t('canvas.models.chipsAria')}
            >
              {focused.chips.map((chip) => {
                const dock = chipsByStation.get(chip.station) ?? [];
                const row = dock.indexOf(chip);
                const label = stateLabel(chip.state);
                const style: CSSProperties = {
                  left: `${STATION_CENTERS[chip.station]}%`,
                  top: PIPELINE_CHIP_TOP + row * PIPELINE_CHIP_ROW_STEP,
                };
                return (
                  <div
                    key={chip.id}
                    role="listitem"
                    className={`mp-chip ${toneClass(chip.tone)}`}
                    style={style}
                    aria-label={`${chip.model} · ${label}`}
                    title={[
                      chip.model,
                      label,
                      chip.protocols.join(' / '),
                      `${fmt(chip.total)} ${t('canvas.labels.evidenceUnit')}`,
                      t('canvas.flow.modelKeys', { count: chip.tokenCount }),
                      `${fmt(chip.recentExecutions)} ${t('canvas.labels.eventUnit')}`,
                    ].join(' · ')}
                  >
                    <span className="mp-chip-glow" aria-hidden="true" />
                    <span className="mp-chip-dot" aria-hidden="true" />
                    <span className="mp-chip-text">
                      <span className="mp-chip-model">{chip.model}</span>
                      <span className="mp-chip-state">{label}</span>
                    </span>
                    {chip.total > 1 ? (
                      <span className="mp-chip-count" aria-hidden="true">
                        ×{fmt(chip.total)}
                      </span>
                    ) : null}
                  </div>
                );
              })}

              {stationCards.map(({ station }) => {
                const dock = chipsByStation.get(station) ?? [];
                if (dock.length > 0) return null;
                return (
                  <span
                    key={`${focused.id}-empty-${station}`}
                    className="mp-dock-empty"
                    aria-hidden="true"
                    style={{ left: `${STATION_CENTERS[station]}%`, top: PIPELINE_CHIP_TOP + 8 }}
                  >
                    {station === 'execute'
                      ? t('canvas.models.executeHint')
                      : DASH}
                  </span>
                );
              })}
            </div>
          </div>
        </div>

        <footer className="mp-account-foot">
          <span className="mp-exec-legend">
            <i className={`mp-legend-dot is-${latestStatus}`} aria-hidden="true" />
            {t('canvas.models.executionSummary', {
              events: focused.events.length,
              passed: focused.eventCounts.passed,
              failed: focused.eventCounts.failed,
              retry: focused.eventCounts.retry,
            })}
          </span>
          {latest ? (
            <span className="mp-latest-event">
              {t('canvas.models.latestEvent', {
                model: latest.model,
                status: stateLabel(latestStatus === 'other' ? 'other' : latestStatus),
                time: timeFormatter.format(new Date(latest.atMs)),
              })}
            </span>
          ) : (
            <span className="mp-latest-event">{t('canvas.models.noEvents')}</span>
          )}
        </footer>
      </article>
    </section>
  );
}

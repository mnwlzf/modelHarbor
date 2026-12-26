// FR-UI-044: the real-time model pipeline view. One account is one shared
// line; every routing model is a chip at the station its real evidence state
// puts it on. When a newer snapshot changes that state, the same chip glides
// to its new station. There is no simulated loop or fake movement: the only
// motion is a real state transition between two snapshots.
// Presentational only: no fetching, no writes, no browser-clock state judgment.
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { CanvasModel, CanvasNodeId, CanvasNode, CanvasTone } from './canvas-contract';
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
export const PIPELINE_DOCK_TOP = 94;
export const PIPELINE_CHIP_HEIGHT = 38;
export const PIPELINE_CHIP_ROW_STEP = 44;
const STATION_CENTERS: Record<CanvasNodeId, number> = {
  entry: 10,
  queue: 30,
  gates: 50,
  execute: 70,
  next: 90,
};
const STATION_KEYS: Record<CanvasNodeId, { name: string; unit: string }> = {
  entry: { name: 'canvas.node.entry.name', unit: 'canvas.node.entry.metricUnit' },
  queue: { name: 'canvas.node.queue.name', unit: 'canvas.node.queue.metricUnit' },
  gates: { name: 'canvas.node.gates.name', unit: 'canvas.node.gates.metricUnit' },
  execute: { name: 'canvas.node.execute.name', unit: 'canvas.node.execute.metricUnit' },
  next: { name: 'canvas.node.next.name', unit: 'canvas.node.next.metricUnit' },
};
const EVENT_STATUS_KEYS = new Set(['passed', 'failed', 'retry']);

function fmt(value: number): string {
  return new Intl.NumberFormat('en-US').format(value);
}

function stationNode(flow: CanvasNode[], id: CanvasNodeId): CanvasNode | undefined {
  return flow.find((node) => node.id === id);
}

function toneClass(tone: CanvasTone): string {
  return `mp-tone-${tone}`;
}

function eventStatus(status: string): 'passed' | 'failed' | 'retry' | 'other' {
  return EVENT_STATUS_KEYS.has(status) ? (status as 'passed' | 'failed' | 'retry') : 'other';
}

export function ModelPipelineCanvas({ model, empty = false }: ModelPipelineCanvasProps) {
  const { t, i18n } = useTranslation('probeWorkspace');
  const accounts = useMemo(() => buildPipelineAccounts(model.flows ?? []), [model.flows]);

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

  return (
    <section className="mp" aria-label={t('canvas.labels.modelCanvasAria')}>
      {accounts.map((account, accountIndex) => {
        const stationCards = PIPELINE_STATION_IDS.map((station) => ({
          station,
          node: stationNode(account.flow.nodes, station),
        }));
        const chipsByStation = new Map<CanvasNodeId, PipelineChip[]>();
        for (const chip of account.chips) {
          const list = chipsByStation.get(chip.station) ?? [];
          list.push(chip);
          chipsByStation.set(chip.station, list);
        }
        const maxRows = Math.max(
          1,
          ...PIPELINE_STATION_IDS.map((station) => chipsByStation.get(station)?.length ?? 0),
        );
        const lineHeight = PIPELINE_DOCK_TOP + maxRows * PIPELINE_CHIP_ROW_STEP + 6;
        const latest = account.events.length > 0 ? account.events[account.events.length - 1] : undefined;
        const latestStatus = latest ? eventStatus(latest.status) : 'other';
        return (
          <article
            key={`pipeline-${account.id}`}
            className="mp-account"
            aria-label={`${account.siteName} / ${account.accountName}`}
          >
            <header className="mp-account-head">
              <span className="mp-account-index" aria-hidden="true">
                {String(accountIndex + 1).padStart(2, '0')}
              </span>
              <div className="mp-account-title">
                <span className="mp-account-overline">{t('canvas.flow.accountOverline')}</span>
                <h2>
                  {account.siteName} / {account.accountName}
                </h2>
              </div>
              <div className="mp-account-stats">
                <span className="mp-stat-pill">
                  {t('canvas.flow.accountModels', { count: account.modelCount })}
                </span>
                <span className="mp-stat-pill">
                  {t('canvas.flow.siteTotal', { count: fmt(account.total) })}
                </span>
                <span className="mp-live-pill">
                  <i aria-hidden="true" />
                  {t('canvas.models.liveNow')}
                </span>
              </div>
            </header>

            <div className="mp-line">
              <div className="mp-line-inner" style={{ height: lineHeight }}>
                <div className="mp-belt" aria-hidden="true">
                  <span className="mp-belt-dash" />
                </div>

                <div className="mp-stations">
                  {stationCards.map(({ station, node }) => {
                    const name = t(STATION_KEYS[station].name);
                    const unit = t(STATION_KEYS[station].unit);
                    return (
                      <div className="mp-station" key={`${account.id}-${station}`}>
                        <div
                          className={`mp-station-card ${toneClass(node?.tone ?? 'accent')}`}
                          aria-label={`${node?.num ?? ''} ${name} ${node?.metric ?? DASH} ${unit}`}
                        >
                          <div className="mp-station-top">
                            <span className="mp-station-num">{node?.num ?? DASH}</span>
                            <span className="mp-station-name">{name}</span>
                          </div>
                          <div className="mp-station-metric">
                            {node?.metric ?? DASH}
                            <span className="mp-station-unit">{unit}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div
                  className="mp-chip-layer"
                  role="list"
                  aria-label={t('canvas.models.chipsAria')}
                >
                  {account.chips.map((chip) => {
                    const dock = chipsByStation.get(chip.station) ?? [];
                    const row = dock.indexOf(chip);
                    const label = stateLabel(chip.state);
                    const style = {
                      left: `${STATION_CENTERS[chip.station]}%`,
                      top: PIPELINE_DOCK_TOP + row * PIPELINE_CHIP_ROW_STEP,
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
                        key={`${account.id}-empty-${station}`}
                        className="mp-dock-empty"
                        aria-hidden="true"
                        style={{ left: `${STATION_CENTERS[station]}%` }}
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
                  events: account.events.length,
                  passed: account.eventCounts.passed,
                  failed: account.eventCounts.failed,
                  retry: account.eventCounts.retry,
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
        );
      })}
    </section>
  );
}

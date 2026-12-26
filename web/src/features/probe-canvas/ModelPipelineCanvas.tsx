// FR-UI-044: dark command-center pipeline. One visible upstream account is one
// shared five-station line. Only in-transit / actionable models occupy capsules
// on the main line; each station shows at most PIPELINE_VISIBLE_CAP capsules,
// overflow folds into +N, and healthy models are parked in the next-round
// "healthy pool". Clicking the pool or +N opens a searchable side grid.
// A newer snapshot moves the same capsule only on a real state change; a due
// model leaves the pool and rides the belt to its new station. No looped motion.
// Presentational only: no fetching, no writes, no browser-clock state judgment.
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { CanvasModel, CanvasNodeId, CanvasNode } from './canvas-contract';
import {
  buildPipelineAccounts,
  isHealthyParked,
  PIPELINE_STATION_IDS,
  PIPELINE_VISIBLE_CAP,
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
type DrawerView =
  | { accountId: string; kind: 'healthy' }
  | { accountId: string; kind: 'station'; station: CanvasNodeId };

interface ChipPlacement {
  left: string;
  top: number;
  pooled: boolean;
  overflow: boolean;
}

interface StationDisplay {
  visibleCount: number;
  hiddenCount: number;
  healthyCount: number;
  poolTop: number | null;
  moreTop: number | null;
}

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
  const [drawer, setDrawer] = useState<DrawerView | null>(null);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  const focused = accounts.find((account) => account.id === focusAccountId) ?? accounts[0];

  useEffect(() => {
    if (focusAccountId && !accounts.some((account) => account.id === focusAccountId)) {
      setFocusAccountId(null);
    }
  }, [accounts, focusAccountId]);

  useEffect(() => {
    if (drawer && (!focused || drawer.accountId !== focused.id)) setDrawer(null);
  }, [drawer, focused]);

  useEffect(() => {
    if (!drawer) return;
    setQuery('');
    searchRef.current?.focus({ preventScroll: true });
  }, [drawer]);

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

  if (empty || accounts.length === 0 || !focused) {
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
    accounts.findIndex((account) => account.id === focused.id),
  );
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

  // Decide where each capsule sits. Pooled healthy capsules and overflow capsules
  // stay mounted at their collapsed station (opacity 0) so a real state change
  // can animate the same DOM node back onto the main line.
  const placements = new Map<string, ChipPlacement>();
  const displayByStation = new Map<CanvasNodeId, StationDisplay>();
  let maxRows = 1;
  for (const station of PIPELINE_STATION_IDS) {
    const all = chipsByStation.get(station) ?? [];
    const healthy = station === 'next' ? all.filter((chip) => isHealthyParked(chip)) : [];
    const eligible = station === 'next' ? all.filter((chip) => !isHealthyParked(chip)) : all;
    const visible = eligible.slice(0, PIPELINE_VISIBLE_CAP);
    const hidden = eligible.slice(PIPELINE_VISIBLE_CAP);
    let rows = visible.length;
    let poolTop: number | null = null;
    let moreTop: number | null = null;
    for (const [index, chip] of visible.entries()) {
      placements.set(chip.id, {
        left: `${STATION_CENTERS[station]}%`,
        top: PIPELINE_CHIP_TOP + index * PIPELINE_CHIP_ROW_STEP,
        pooled: false,
        overflow: false,
      });
    }
    if (healthy.length > 0) {
      poolTop = PIPELINE_CHIP_TOP + rows * PIPELINE_CHIP_ROW_STEP;
      rows += 1;
      for (const chip of healthy) {
        placements.set(chip.id, {
          left: `${STATION_CENTERS[station]}%`,
          top: poolTop,
          pooled: true,
          overflow: false,
        });
      }
    }
    if (hidden.length > 0) {
      moreTop = PIPELINE_CHIP_TOP + rows * PIPELINE_CHIP_ROW_STEP;
      rows += 1;
      for (const chip of hidden) {
        placements.set(chip.id, {
          left: `${STATION_CENTERS[station]}%`,
          top: moreTop,
          pooled: false,
          overflow: true,
        });
      }
    }
    displayByStation.set(station, {
      visibleCount: visible.length,
      hiddenCount: hidden.length,
      healthyCount: healthy.length,
      poolTop,
      moreTop,
    });
    maxRows = Math.max(maxRows, rows);
  }
  const bandHeight = maxRows * PIPELINE_CHIP_ROW_STEP + 40;
  const stageHeight = PIPELINE_BELT_TOP + bandHeight;
  const latest =
    focused.events.length > 0 ? focused.events[focused.events.length - 1] : undefined;
  const latestStatus = latest ? eventStatus(latest.status) : 'other';

  const openDrawer = (next: DrawerView) => {
    setDrawer((current) => {
      if (
        current &&
        current.accountId === next.accountId &&
        current.kind === next.kind &&
        (current.kind !== 'station' || (next.kind === 'station' && current.station === next.station))
      ) {
        return null;
      }
      return next;
    });
  };

  let drawerChips: PipelineChip[] = [];
  if (drawer) {
    drawerChips =
      drawer.kind === 'healthy'
        ? focused.chips.filter((chip) => isHealthyParked(chip))
        : focused.chips.filter((chip) => chip.station === drawer.station);
  }
  const normalizedQuery = query.trim().toLowerCase();
  const visibleDrawerChips = normalizedQuery
    ? drawerChips.filter((chip) =>
        [chip.model, ...chip.protocols, stateLabel(chip.state)]
          .join(' ')
          .toLowerCase()
          .includes(normalizedQuery),
      )
    : drawerChips;
  const drawerTitle = drawer
    ? drawer.kind === 'healthy'
      ? t('canvas.models.drawerHealthyTitle')
      : t('canvas.models.drawerStationTitle', {
          station: t(STATION_KEYS[drawer.station].name),
        })
    : '';
  const drawerSubtitle = drawer
    ? drawer.kind === 'healthy'
      ? t('canvas.models.drawerHealthySubtitle')
      : t('canvas.models.drawerStationSubtitle', {
          count: fmt(drawerChips.length),
        })
    : '';

  return (
    <section
      className={`mp${drawer ? ' has-drawer' : ''}`}
      aria-label={t('canvas.labels.modelCanvasAria')}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && drawer) {
          event.stopPropagation();
          setDrawer(null);
        }
      }}
    >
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
                onClick={() => {
                  setFocusAccountId(account.id);
                  setDrawer(null);
                }}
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

      <div className="mp-body">
        <div className="mp-scroll">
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
                    const placement = placements.get(chip.id);
                    if (!placement) return null;
                    const label = stateLabel(chip.state);
                    const style: CSSProperties = {
                      left: placement.left,
                      top: placement.top,
                    };
                    return (
                      <div
                        key={chip.id}
                        role="listitem"
                        aria-hidden={placement.pooled || placement.overflow}
                        className={`mp-chip ${toneClass(chip.tone)}${placement.pooled ? ' is-pooled' : ''}${placement.overflow ? ' is-overflow' : ''}`}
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
                    const display = displayByStation.get(station);
                    if (!display) return null;
                    if (station === 'execute') {
                      return (
                        <span
                          key={`${focused.id}-empty-${station}`}
                          className="mp-dock-empty"
                          aria-hidden="true"
                          style={{ left: `${STATION_CENTERS[station]}%`, top: PIPELINE_CHIP_TOP + 8 }}
                        >
                          {t('canvas.models.executeHint')}
                        </span>
                      );
                    }
                    if (display.visibleCount > 0 || display.healthyCount > 0 || display.hiddenCount > 0) {
                      return null;
                    }
                    return (
                      <span
                        key={`${focused.id}-empty-${station}`}
                        className="mp-dock-empty"
                        aria-hidden="true"
                        style={{ left: `${STATION_CENTERS[station]}%`, top: PIPELINE_CHIP_TOP + 8 }}
                      >
                        {DASH}
                      </span>
                    );
                  })}

                  {PIPELINE_STATION_IDS.map((station) => {
                    const display = displayByStation.get(station);
                    if (!display) return null;
                    return (
                      <span key={`overlays-${focused.id}-${station}`} className="mp-station-overlays">
                        {display.healthyCount > 0 && display.poolTop !== null && station === 'next' ? (
                          <button
                            type="button"
                            className="mp-pool mp-tone-good"
                            style={{
                              left: `${STATION_CENTERS[station]}%`,
                              top: display.poolTop,
                            }}
                            aria-haspopup="dialog"
                            aria-expanded={drawer?.kind === 'healthy'}
                            aria-label={t('canvas.models.poolAria', { count: display.healthyCount })}
                            onClick={() => openDrawer({ accountId: focused.id, kind: 'healthy' })}
                          >
                            <span className="mp-pool-icon" aria-hidden="true">✓</span>
                            <span className="mp-pool-text">
                              <b>{t('canvas.models.healthyPool')}</b>
                              <i>{t('canvas.models.poolHint')}</i>
                            </span>
                            <span className="mp-pool-count">{fmt(display.healthyCount)}</span>
                          </button>
                        ) : null}
                        {display.hiddenCount > 0 && display.moreTop !== null ? (
                          <button
                            type="button"
                            className="mp-more"
                            style={{
                              left: `${STATION_CENTERS[station]}%`,
                              top: display.moreTop,
                            }}
                            aria-haspopup="dialog"
                            aria-expanded={drawer?.kind === 'station' && drawer.station === station}
                            aria-label={t('canvas.models.moreAria', { count: display.hiddenCount })}
                            onClick={() =>
                              openDrawer({ accountId: focused.id, kind: 'station', station })
                            }
                          >
                            <b>+{fmt(display.hiddenCount)}</b>
                            <span>{t('canvas.models.moreLabel')}</span>
                          </button>
                        ) : null}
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
        </div>

        {drawer ? (
          <>
            <div
              className="mp-drawer-backdrop"
              aria-hidden="true"
              onClick={() => setDrawer(null)}
            />
            <aside
              className="mp-drawer"
              role="dialog"
              aria-modal="false"
              aria-label={drawerTitle}
            >
              <header className="mp-drawer-head">
                <div className="mp-drawer-heading">
                  <span className="mp-drawer-kicker">
                    {focused.siteName} <i aria-hidden="true">/</i> {focused.accountName}
                  </span>
                  <h3>{drawerTitle}</h3>
                  <p>{drawerSubtitle}</p>
                </div>
                <button
                  type="button"
                  className="mp-drawer-close"
                  aria-label={t('canvas.models.closeDrawer')}
                  onClick={() => setDrawer(null)}
                >
                  ×
                </button>
              </header>

              <div className="mp-drawer-tools">
                <input
                  ref={searchRef}
                  type="search"
                  className="mp-drawer-search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t('canvas.models.drawerSearchPlaceholder')}
                  aria-label={t('canvas.models.drawerSearchPlaceholder')}
                />
                <span className="mp-drawer-showing">
                  {t('canvas.models.drawerShowing', {
                    visible: visibleDrawerChips.length,
                    total: drawerChips.length,
                  })}
                </span>
              </div>

              <div className="mp-drawer-grid">
                {visibleDrawerChips.length === 0 ? (
                  <div className="mp-drawer-empty">{t('canvas.models.drawerEmpty')}</div>
                ) : (
                  visibleDrawerChips.map((chip) => {
                    const label = stateLabel(chip.state);
                    return (
                      <div
                        key={`drawer-${chip.id}`}
                        className={`mp-drawer-item ${toneClass(chip.tone)}`}
                        title={[
                          chip.model,
                          label,
                          chip.protocols.join(' / '),
                          `${fmt(chip.total)} ${t('canvas.labels.evidenceUnit')}`,
                          t('canvas.flow.modelKeys', { count: chip.tokenCount }),
                          `${fmt(chip.recentExecutions)} ${t('canvas.labels.eventUnit')}`,
                        ].join(' · ')}
                      >
                        <span className="mp-drawer-dot" aria-hidden="true" />
                        <span className="mp-drawer-item-text">
                          <b>{chip.model}</b>
                          <i>{label}</i>
                          <em>{chip.protocols.join(' / ') || DASH}</em>
                        </span>
                        {chip.total > 1 ? (
                          <span className="mp-drawer-count">×{fmt(chip.total)}</span>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            </aside>
          </>
        ) : null}
      </div>
    </section>
  );
}

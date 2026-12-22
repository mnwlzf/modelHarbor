// FR-UI-034 / FR-UX-020: local what-if dispatch drawer. Reorders only lanes that real
// planning allowed into the candidate set; nothing is written to configuration and no
// upstream request is sent. Rendered in a body portal so the fixed overlay is never
// clipped by the page layout.
import { useEffect, useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { formatNumber } from '@/lib/format';
import { formatMultiplier } from '../model-pool-routing';
import {
  SIM_OBJECTIVE_IDS,
  objectiveHint,
  objectiveLabel,
} from './tower-i18n';
import {
  buildSimulation,
  type SimulationObjective,
  type TranslateFunction,
} from './tower-model';

export interface SimulationDrawerProps {
  open: boolean;
  /** The full selected route; only its lanes and demand are read. */
  route: Parameters<typeof buildSimulation>[0];
  objective: SimulationObjective;
  onObjectiveChange: (objective: SimulationObjective) => void;
  onClose: () => void;
  locale: string;
  t: TranslateFunction;
}

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export default function SimulationDrawer({
  open,
  route,
  objective,
  onObjectiveChange,
  onClose,
  locale,
  t,
}: SimulationDrawerProps) {
  const drawerRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const tabRefs = useRef<Record<SimulationObjective, HTMLButtonElement | null>>({
    steady: null,
    price: null,
    fast: null,
  });
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const view = useMemo(
    () => buildSimulation(route, objective, { locale, t }),
    [route, objective, locale, t],
  );

  // Focus enters on the close button, stays trapped in the dialog while Tab is pressed,
  // Escape closes, and the previously focused trigger gets focus back on close. The
  // effect only depends on `open`, so parent re-renders (e.g. snapshot refresh) do not
  // bounce focus.
  useEffect(() => {
    if (!open) return undefined;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const root = drawerRef.current;
      if (!root) return;
      const focusable = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !(active instanceof Node) || !root.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !(active instanceof Node) || !root.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.body.style.overflow = previousOverflow;
      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus();
        return;
      }
      // Fall back to the shell's "what-if" trigger when the original element vanished.
      document
        .querySelector<HTMLElement>('[data-testid="routing-open-simulation"]')
        ?.focus();
    };
  }, [open]);

  if (!open) return null;

  const handleBackdropClick = () => {
    onCloseRef.current();
  };

  const handleObjectiveKey = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    let next = index;
    if (event.key === 'ArrowLeft') next = (index - 1 + SIM_OBJECTIVE_IDS.length) % SIM_OBJECTIVE_IDS.length;
    else if (event.key === 'ArrowRight') next = (index + 1) % SIM_OBJECTIVE_IDS.length;
    else if (event.key === 'Home') next = 0;
    else next = SIM_OBJECTIVE_IDS.length - 1;
    const nextId = SIM_OBJECTIVE_IDS[next];
    onObjectiveChange(nextId);
    tabRefs.current[nextId]?.focus();
  };

  const layer = (
    <div className="mh-tower-sim-root" data-testid="tower-sim-root">
      <div
        className="mh-tower-sim-backdrop"
        aria-hidden="true"
        data-testid="tower-sim-backdrop"
        onClick={handleBackdropClick}
      />
      <section
        ref={drawerRef}
        className="mh-tower-sim-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mh-tower-sim-title"
        data-testid="tower-sim-drawer"
        data-objective={objective}
      >
        <header className="mh-tower-sim-top">
          <button
            ref={closeRef}
            type="button"
            className="mh-tower-sim-close"
            aria-label={t('routingTower:sim.close')}
            data-testid="tower-sim-close"
            onClick={handleBackdropClick}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
          <div className="mh-tower-sim-kicker">{t('routingTower:sim.kicker')}</div>
          <h2 id="mh-tower-sim-title" className="mh-tower-sim-title">
            {t('routingTower:sim.titleWithRoute', { name: route.name })}
          </h2>
          <p className="mh-tower-sim-sub">{t('routingTower:sim.intro')}</p>
        </header>

        <div className="mh-tower-sim-body">
          <div className="mh-tower-sim-label">
            <span>{t('routingTower:sim.objectiveLabel')}</span>
            <span>{t('routingTower:sim.objectiveMeta')}</span>
          </div>
          <div
            className="mh-tower-sim-objectives"
            role="tablist"
            aria-label={t('routingTower:sim.objectivesAria')}
          >
            {SIM_OBJECTIVE_IDS.map((id, index) => {
              const active = id === objective;
              return (
                <button
                  key={id}
                  ref={(node) => {
                    tabRefs.current[id] = node;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  className={`mh-tower-sim-objective${active ? ' mh-tower-is-active' : ''}`}
                  data-testid={`tower-sim-objective-${id}`}
                  onClick={() => onObjectiveChange(id)}
                  onKeyDown={(event) => handleObjectiveKey(event, index)}
                >
                  <strong>{objectiveLabel(t, id)}</strong>
                  <small>{objectiveHint(t, id)}</small>
                </button>
              );
            })}
          </div>

          <div className="mh-tower-sim-rule" data-testid="tower-sim-rule">
            <b>{route.name}</b> · <b>{view.ruleBox}</b>
            <b>{view.ruleLead}</b>
            {view.ruleBody}
          </div>

          {view.empty ? (
            <div className="mh-tower-sim-empty" data-testid="tower-sim-empty">
              <p>{view.empty.title}</p>
              <p>{view.empty.hint}</p>
            </div>
          ) : (
            <>
              <div className="mh-tower-sim-label mh-tower-sim-label-sequence">
                <span>{t('routingTower:sim.sequenceLabel')}</span>
                <span>
                  {t('routingTower:sim.sequenceMeta', {
                    count: formatNumber(view.ranked.length, locale),
                  })}
                </span>
              </div>
              <div className="mh-tower-sim-list" role="list">
                {view.rows.map((row) => (
                  <div
                    key={row.lane.channelId}
                    className={`mh-tower-sim-rank mh-tower-is-${row.role}`}
                    role="listitem"
                    data-channel-id={row.lane.channelId}
                    data-testid="tower-sim-row"
                  >
                    <span className="mh-tower-sim-pos" aria-hidden="true">
                      {row.position}
                    </span>
                    <div className="mh-tower-sim-who">
                      <strong title={row.lane.tokenName}>
                        {row.lane.tokenName}
                        <span>{formatMultiplier(row.lane.rate)}</span>
                      </strong>
                      <small title={`${row.lane.site} / ${row.lane.account} · ${row.actualText}`}>
                        {row.lane.site} / {row.lane.account} · {row.actualText}
                      </small>
                    </div>
                    <span className="mh-tower-sim-tier" title={row.tierTitle}>
                      {row.roleLabel}
                    </span>
                  </div>
                ))}
              </div>
              {view.callout ? (
                <div
                  className={`mh-tower-sim-callout mh-tower-is-${view.callout.tone}`}
                  role="status"
                  data-testid="tower-sim-callout"
                  data-tone={view.callout.tone}
                >
                  <b>{view.callout.title}</b>
                  {view.callout.body}
                </div>
              ) : null}
            </>
          )}
        </div>

        <footer className="mh-tower-sim-foot">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 3 4 6v6c0 5 3.5 7.5 8 9 4.5-1.5 8-4 8-9V6Z" />
            <path d="m9 12 2 2 4-4" />
          </svg>
          <span>{t('routingTower:sim.foot')}</span>
        </footer>
      </section>
    </div>
  );

  return createPortal(layer, document.body);
}

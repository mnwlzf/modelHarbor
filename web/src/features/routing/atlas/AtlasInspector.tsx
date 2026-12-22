// FR-UI-034: inspector card for the Pool Atlas. One component per evidence type
// (model route, upstream key, real-traffic lane, upstream site, aggregated supply
// line). Every value comes from the read-only snapshot; unknown values render as
// "—" (dash) marks unknown values; real zeros stay zero. Costs are never inferred from multipliers.
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { RoutingSnapshot, RoutingSnapshotAccount, RoutingSnapshotLane, RoutingSnapshotRoute } from '@/api/types';
import {
  DASH,
  ROUTE_NEUTRAL_COLOR,
  countDisabledKeyLanes,
  findDemandEdge,
  findSupplyEdge,
  formatCompletionPct,
  formatCount,
  formatMultiplier,
  formatSeconds,
  formatSharePct,
  formatUsdAmount,
  formatZoneDateTime,
  hasConfiguredPrice,
  laneEvidenceList,
  laneSupplyState,
  routeColor,
  routeFunnel,
  routeObservations,
  routeSiteGroups,
  shortenName,
  siteAccounts,
  siteColor,
  siteInsight,
  siteLaneGroups,
  siteTokens,
  tokenFlows,
  type AtlasDemandModel,
  type AtlasFocus,
  type AtlasLayer,
  type AtlasSupplyModel,
  type DemandEdge,
  type RouteObservation,
  type SiteInsight,
  type SupplyEdge,
} from './atlas-model';
import type { LaneSupplyState } from '../model-pool-routing';

export interface AtlasInspectorProps {
  snapshot: RoutingSnapshot;
  layer: AtlasLayer;
  focus: AtlasFocus | null;
  demand: AtlasDemandModel;
  supply: AtlasSupplyModel;
  timeZone: string;
  onSelect: (focus: AtlasFocus) => void;
  onSwitchLayer: (layer: AtlasLayer) => void;
}

type Tone = 'good' | 'warn' | 'bad';

function strategyLabel(t: TFunction, code: string): string {
  switch (code) {
    case 'priority':
      return t('routing:domain.strategy.priority');
    case 'stable_first':
      return t('routing:domain.strategy.stable_first');
    case 'round_robin':
      return t('routing:domain.strategy.round_robin');
    case 'fair_share':
      return t('routing:domain.strategy.fair_share');
    case 'cost_first':
      return t('routing:domain.strategy.cost_first');
    case 'balanced':
      return t('routing:domain.strategy.balanced');
    default:
      return code || DASH;
  }
}

function laneStateLabel(t: TFunction, state: LaneSupplyState): string {
  switch (state) {
    case 'ready':
      return t('routing:domain.laneState.ready');
    case 'partial':
      return t('routing:domain.laneState.partial');
    case 'disabled':
      return t('routing:domain.laneState.disabled');
    case 'stopped':
    default:
      return t('routing:domain.laneState.stopped');
  }
}

function probeStatusLabel(t: TFunction, status: string): string {
  switch (status) {
    case 'passed':
      return t('routing:domain.probeStatus.passed');
    case 'failed':
      return t('routing:domain.probeStatus.failed');
    case 'retry':
      return t('routing:domain.probeStatus.retry');
    case 'pending':
      return t('routing:domain.probeStatus.pending');
    default:
      return status;
  }
}

function Eye({ label, tag }: { label: string; tag?: string }) {
  return (
    <div className="mh-atlas-ins-eye">
      <span>{label}</span>
      {tag ? <span className="mh-atlas-ins-tag">{tag}</span> : null}
    </div>
  );
}

function Chip({ children, tone }: { children: ReactNode; tone?: Tone }) {
  return <span className={`mh-atlas-chip${tone ? ` is-${tone}` : ''}`}>{children}</span>;
}

function Metric({ label, value, tone, unit }: { label: string; value: string; tone?: Tone; unit?: string }) {
  return (
    <div className="mh-atlas-metric">
      <small>{label}</small>
      <b className={tone ? `is-${tone}` : undefined}>
        {value}
        {unit ? <em>{unit}</em> : null}
      </b>
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="mh-atlas-sec">
      <div className="mh-atlas-sec-head">
        <b>{title}</b>
        {hint ? <span title={hint}>{hint}</span> : null}
      </div>
      {children}
    </section>
  );
}

function Note({ tone, title, children }: { tone?: 'warm' | 'mint' | 'plain'; title?: string; children: ReactNode }) {
  return (
    <div className={`mh-atlas-note${tone ? ` is-${tone}` : ''}`}>
      {title ? (
        <>
          <strong>{title}</strong> {children}
        </>
      ) : (
        children
      )}
    </div>
  );
}

function ActionButton({ children, onClick, testId }: { children: ReactNode; onClick: () => void; testId: string }) {
  return (
    <button type="button" className="mh-atlas-action" onClick={onClick} data-testid={testId}>
      {children}
    </button>
  );
}

function Dot({ color, square = false }: { color: string; square?: boolean }) {
  return <span className={`mh-atlas-dot${square ? ' is-square' : ''}`} style={{ background: color }} aria-hidden="true" />;
}

// ── Account snapshot block (shared by key & site inspectors) ──────────────────

function AccountSnapshot({ account, timeZone, t }: { account: RoutingSnapshotAccount; timeZone: string; t: TFunction }) {
  const { i18n } = useTranslation('routingAtlas');
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const num = (value: number | null | undefined) => formatCount(value, locale);
  return (
    <div className="mh-atlas-acct" data-testid={`atlas-account-${account.id}`}>
      <div className="mh-atlas-acct-head">
        <b title={account.name}>{account.name}</b>
        <span>{t('account.synced', { time: formatZoneDateTime(account.syncedAt, timeZone, false) })}</span>
      </div>
      <div className="mh-atlas-acct-grid">
        <div className="mh-atlas-acct-cell">
          <small>{t('account.balance')}</small>
          <b className="is-good">{formatUsdAmount(account.balance, locale)}</b>
        </div>
        <div className="mh-atlas-acct-cell">
          <small>{t('account.frozen')}</small>
          <b>{formatUsdAmount(account.frozenBalance, locale)}</b>
        </div>
        <div className="mh-atlas-acct-cell">
          <small>{t('account.concurrency')}</small>
          <b>{num(account.concurrency)}</b>
        </div>
        <div className="mh-atlas-acct-cell">
          <small>{t('account.todayActual')}</small>
          <b className="is-warn">{formatUsdAmount(account.todayActualCost, locale)}</b>
        </div>
        <div className="mh-atlas-acct-cell">
          <small>{t('account.todayOriginal')}</small>
          <b>{formatUsdAmount(account.todayOriginalCost, locale)}</b>
        </div>
        <div className="mh-atlas-acct-cell">
          <small>{t('account.todayRequests')}</small>
          <b>
            {num(account.todayRequests)}
            {account.todayRequests !== null && account.todayRequests !== undefined ? <em>{t('units.times')}</em> : null}
          </b>
        </div>
        <div className="mh-atlas-acct-cell">
          <small>{t('account.todayTokens')}</small>
          <b>{num(account.todayTokens)}</b>
        </div>
      </div>
    </div>
  );
}

// ── Route / model inspector ───────────────────────────────────────────────────

const STATE_ORDER: LaneSupplyState[] = ['ready', 'partial', 'disabled', 'stopped'];

function RouteNote({ observation, layer, t }: { observation: RouteObservation; layer: AtlasLayer; t: TFunction }) {
  const { i18n } = useTranslation('routingAtlas');
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const num = (value: number | null | undefined) => formatCount(value, locale);
  switch (observation.kind) {
    case 'zeroTraffic':
      return (
        <Note title={t('route.noteZeroTitle')}>
          {t(layer === 'supply' ? 'route.noteZeroBodySupply' : 'route.noteZeroBodyDemand', {
            lanes: num(observation.lanes),
            ready: num(observation.ready),
          })}
        </Note>
      );
    case 'zeroTrafficEmpty':
      return <Note title={t('route.noteZeroEmptyTitle')}>{t('route.noteZeroEmptyBody')}</Note>;
    case 'singleWaterway':
      return (
        <Note tone="warm" title={t('route.noteSingleTitle')}>
          {t('route.noteSingleBody', {
            lanes: num(observation.lanes),
            eligible: num(observation.eligible),
            site: observation.site,
            account: observation.account,
            rate: formatMultiplier(observation.rate),
            channelId: observation.channelId,
            otherLanes: num(observation.otherLanes),
          })}
        </Note>
      );
    case 'lowestCompletion':
      return (
        <Note tone="warm" title={t('route.noteLowestTitle')}>
          {t('route.noteLowestBody', {
            lanes: num(observation.lanes),
            eligible: num(observation.eligible),
            chosen: num(observation.chosen),
            completion: formatCompletionPct(observation.completionPct),
            activeRoutes: num(observation.activeRoutes),
          })}
        </Note>
      );
    case 'concentrated':
      return (
        <Note tone="warm" title={t('route.noteConcentratedTitle', { eligible: num(observation.eligible), chosen: num(observation.chosen) })}>
          {t('route.noteConcentratedBody', { site: observation.site, token: observation.token })}
        </Note>
      );
    case 'partialSupply':
      return (
        <Note tone="warm" title={t('route.notePartialTitle')}>
          {t('route.notePartialBody', {
            supplySites: num(observation.supplySites),
            activeSites: num(observation.activeSites),
            activeNames: observation.activeNames,
            idleNames: observation.idleNames,
          })}
        </Note>
      );
    case 'lossNormal':
    default:
      return (
        <Note tone="mint" title={t('route.noteLossTitle')}>
          {t(layer === 'supply' ? 'route.noteLossBodySupply' : 'route.noteLossBodyDemand', {
            lanes: num(observation.lanes),
            eligible: num(observation.eligible),
            chosen: num(observation.chosen),
            succeededLanes: num(observation.succeededLanes),
          })}
        </Note>
      );
  }
}

function RouteInspector({
  snapshot,
  route,
  layer,
  locale,
  t,
  onSwitchLayer,
}: {
  snapshot: RoutingSnapshot;
  route: RoutingSnapshotRoute;
  layer: AtlasLayer;
  locale: string;
  t: TFunction;
  onSwitchLayer: (layer: AtlasLayer) => void;
}) {
  const num = (value: number | null | undefined) => formatCount(value, locale);
  const lanes = route.lanes ?? [];
  const demand = route.demand;
  const live = demand.total > 0;
  const funnel = routeFunnel(route);
  const groups = routeSiteGroups(route);
  const observations = routeObservations(snapshot, route, layer);
  const protocols = (demand.protocols ?? []).length > 0 ? demand.protocols.join(' / ') : t('edge.protocolsUnknown');
  const completionTone: Tone | undefined =
    demand.completionPct !== null && demand.completionPct !== undefined && Number.isFinite(demand.completionPct) && demand.completionPct < 90
      ? 'warn'
      : undefined;

  const funnelStep = (value: string, label: string, hot: boolean, key: string) => (
    <div key={key} className={`mh-atlas-fn${hot ? ' is-hot' : ''}`}>
      <b>{value}</b>
      <small>{label}</small>
    </div>
  );

  return (
    <div className="mh-atlas-ins-panel" data-inspector-kind="route" data-route-id={route.id}>
      <div className="mh-atlas-ins-head">
        <Eye
          label={t(layer === 'supply' ? 'route.eyeSupply' : 'route.eyeDemand')}
          tag={live ? t('route.tagLive') : t('route.tagZero')}
        />
        <h2 className="mh-atlas-ins-title is-mono" title={route.name}>
          {route.name}
        </h2>
        <div className="mh-atlas-ins-meta">
          <Chip>{t('route.chipId', { id: String(route.id).padStart(2, '0') })}</Chip>
          <Chip>{strategyLabel(t, route.strategy)}</Chip>
          <Chip tone={live ? 'good' : undefined}>{live ? t('route.statusLive') : t('route.statusZero')}</Chip>
          <Chip>{t('route.chipLanes', { count: num(lanes.length) })}</Chip>
        </div>
      </div>
      <div className="mh-atlas-ins-body" data-testid="atlas-inspector-body">
        <div className="mh-atlas-metrics">
          <Metric label={t('route.metricRequests')} value={num(demand.total)} tone={live ? 'good' : undefined} unit={t('units.times')} />
          <Metric label={t('route.metricCompletion')} value={formatCompletionPct(demand.completionPct)} tone={completionTone} />
          <Metric label={t('route.metricP50')} value={formatSeconds(demand.p50DurationMs)} />
          <Metric label={t('route.metricTtft')} value={formatSeconds(demand.p50TtftMs)} />
        </div>

        <Section title={t('route.funnelTitle')} hint={live ? t('route.funnelHintLive') : t('route.funnelHintZero')}>
          <div className="mh-atlas-funnel">
            {funnelStep(num(funnel.inPool), t('route.funnelInPool'), false, 'in-pool')}
            <span className="mh-atlas-fn-arrow" aria-hidden="true">→</span>
            {funnelStep(funnel.eligible === null ? DASH : num(funnel.eligible), t('route.funnelEligible'), live && funnel.eligible !== null && funnel.eligible > 0, 'eligible')}
            <span className="mh-atlas-fn-arrow" aria-hidden="true">→</span>
            {funnelStep(num(funnel.chosen), t('route.funnelChosen'), funnel.chosen > 0, 'chosen')}
            <span className="mh-atlas-fn-arrow" aria-hidden="true">→</span>
            {funnelStep(num(funnel.succeededLanes), t('route.funnelSucceeded'), funnel.succeededLanes > 0, 'succeeded')}
          </div>
          {live ? (
            <div className="mh-atlas-src-sub">
              <span>
                {t('route.outcomeLine', {
                  succeeded: num(demand.succeeded),
                  cancelled: num(demand.cancelled),
                  unknown: num(demand.outcomeUnknown),
                  failed: num(demand.failed),
                  running: num(demand.running),
                })}
              </span>
              <span className="mh-atlas-mono">{protocols}</span>
            </div>
          ) : null}
        </Section>

        <Section title={t('route.sitesTitle')} hint={t('route.sitesHint', { sites: num(groups.length), lanes: num(lanes.length) })}>
          {groups.length === 0 ? (
            <div className="mh-atlas-empty-line">{t('route.sitesEmpty')}</div>
          ) : (
            groups.map((group) => {
              const parts: string[] = [t('route.siteLanesPart', { count: num(group.lanes.length) })];
              parts.push(group.rates.length > 0 ? group.rates.map((rate) => formatMultiplier(rate)).join(' / ') : t('route.ratesUnknown'));
              if (group.states.stopped > 0) parts.push(t('route.siteStopped', { count: num(group.states.stopped) }));
              if (group.states.disabled > 0) parts.push(t('route.siteDisabled', { count: num(group.states.disabled) }));
              if (group.states.partial > 0) parts.push(t('route.sitePartial', { count: num(group.states.partial) }));
              const small = parts.join(' · ');
              const accounts = group.accounts.join(' / ');
              const attemptsLabel = group.attempts > 0 ? t('route.siteAttempts', { attempts: num(group.attempts) }) : t('route.siteZeroAttempts');
              return (
                <div className="mh-atlas-src-row" key={`site-group-${group.siteId}`}>
                  <Dot color={siteColor(snapshot, group.siteId)} />
                  <div className="mh-atlas-src-main">
                    <strong title={accounts ? `${group.siteName} / ${accounts}` : group.siteName}>
                      {group.siteName} {accounts ? <span className="mh-atlas-src-acct">/ {accounts}</span> : null}
                    </strong>
                    <small title={small}>{small}</small>
                  </div>
                  <div className="mh-atlas-src-side">
                    <b className={group.attempts > 0 ? 'is-hot' : undefined}>{attemptsLabel}</b>
                    <small>{group.attempts > 0 ? t('route.siteServed') : t('route.siteUnserved')}</small>
                  </div>
                </div>
              );
            })
          )}
        </Section>

        {observations.map((observation, index) => (
          <RouteNote key={`${observation.kind}-${index}`} observation={observation} layer={layer} t={t} />
        ))}

        {layer === 'demand' ? (
          <div className="mh-atlas-actions">
            <ActionButton testId="atlas-action-supply" onClick={() => onSwitchLayer('supply')}>
              {t('actions.viewSupply')}
            </ActionButton>
          </div>
        ) : live ? (
          <div className="mh-atlas-actions">
            <ActionButton testId="atlas-action-demand" onClick={() => onSwitchLayer('demand')}>
              {t('actions.viewDemand')}
            </ActionButton>
          </div>
        ) : null}

        <Note tone="plain" title={t('route.noteCaliberTitle')}>
          {t('route.noteCaliberBody')}
        </Note>
      </div>
    </div>
  );
}

// ── Upstream key inspector ────────────────────────────────────────────────────

function TokenInspector({
  snapshot,
  token,
  layer,
  demand,
  timeZone,
  t,
  onSelect,
}: {
  snapshot: RoutingSnapshot;
  token: RoutingSnapshot['tokens'][number];
  layer: AtlasLayer;
  demand: AtlasDemandModel;
  timeZone: string;
  t: TFunction;
  onSelect: (focus: AtlasFocus) => void;
}) {
  const { i18n } = useTranslation('routingAtlas');
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const num = (value: number | null | undefined) => formatCount(value, locale);
  const flows = tokenFlows(snapshot, token);
  const probes = token.probes ?? { total: 0, passed: 0, failed: 0, retry: 0, pending: 0 };
  const account = snapshot.accounts.find((item) => item.id === token.accountId);
  const site = snapshot.sites.find((item) => item.id === token.siteId);
  const attempts = token.attempts;
  const totalProbes = probes.total;
  const segments: Array<{ key: string; count: number }> = [
    { key: 'passed', count: probes.passed },
    { key: 'failed', count: probes.failed },
    { key: 'retry', count: probes.retry },
    { key: 'pending', count: probes.pending },
  ];

  return (
    <div className="mh-atlas-ins-panel" data-inspector-kind="token" data-token-id={token.id}>
      <div className="mh-atlas-ins-head">
        <Eye label={t('token.eye')} tag={token.enabled ? t('token.tagEnabled') : t('token.tagDisabled')} />
        <h2 className="mh-atlas-ins-title" title={token.name}>
          {token.name}
        </h2>
        <div className="mh-atlas-ins-meta">
          <Dot color={siteColor(snapshot, token.siteId)} square />
          <span>
            {token.site} / {token.account}
          </span>
          <Chip>{t('token.chipId', { id: token.id })}</Chip>
          <Chip tone={token.effectiveRate === null ? undefined : 'good'}>{t('token.chipRate', { rate: formatMultiplier(token.effectiveRate) })}</Chip>
          {token.enabled ? null : <Chip tone="bad">{t('token.chipDisabled')}</Chip>}
        </div>
      </div>
      <div className="mh-atlas-ins-body" data-testid="atlas-inspector-body">
        {layer === 'supply' && site ? (
          <div className="mh-atlas-actions is-top">
            <ActionButton testId="atlas-action-back-site" onClick={() => onSelect({ type: 'site', siteId: site.id })}>
              {t('actions.backToSite')}
            </ActionButton>
          </div>
        ) : null}
        <div className="mh-atlas-metrics">
          <Metric label={t('token.metricAttempts')} value={num(attempts)} tone={attempts > 0 ? 'good' : undefined} unit={t('units.times')} />
          <Metric label={t('token.metricLanes')} value={num(token.lanes)} unit={t('units.lanes')} />
          <Metric label={t('token.metricProbes')} value={`${num(probes.passed)}/${num(probes.total)}`} tone={probes.passed > 0 ? 'good' : undefined} />
          <Metric label={t('token.metricCatalog')} value={num(token.discovered)} unit={t('units.models')} />
        </div>

        <Section title={t('token.flowsTitle')} hint={t('token.flowsHint', { count: num(flows.length) })}>
          {flows.length === 0 ? (
            <Note title={t('token.noFlowsTitle')}>
              {t('token.noFlowsBody', { lanes: num(token.lanes) })}
            </Note>
          ) : (
            flows.map((flow) => {
              const actual = flow.lane.actual;
              const color = routeColor(snapshot, flow.route.id);
              const shareWidth = Math.max(flow.shareValue, 2);
              return (
                <div className="mh-atlas-model-link" key={`flow-${flow.route.id}-${flow.lane.channelId}`}>
                  <Dot color={color} />
                  <div className="mh-atlas-model-main">
                    <strong title={flow.route.name}>{flow.route.name}</strong>
                    <small>
                      {formatMultiplier(flow.lane.rate)}
                      {' · '}
                      {t('token.flowCompletion', {
                        succeeded: num(actual.succeeded),
                        attempts: num(flow.attempts),
                        pct: formatCompletionPct(actual.completionPct),
                      })}
                      {actual.outcomeUnknown > 0 ? (
                        <>
                          {' · '}
                          {t('token.flowUnknown', { count: num(actual.outcomeUnknown) })}
                        </>
                      ) : null}
                      {actual.failed > 0 ? (
                        <>
                          {' · '}
                          {t('token.flowFailed', { count: num(actual.failed) })}
                        </>
                      ) : null}
                      {actual.cancelled > 0 ? (
                        <>
                          {' · '}
                          {t('token.flowCancelled', { count: num(actual.cancelled) })}
                        </>
                      ) : null}
                    </small>
                    <div className="mh-atlas-flow-bar">
                      <i style={{ width: `${shareWidth}%`, background: color }} />
                    </div>
                  </div>
                  <span className="mh-atlas-cnt">
                    {t('token.flowAttempts', { attempts: num(flow.attempts) })}
                    <em>{t('token.flowShare', { share: formatSharePct(flow.sharePct, locale) })}</em>
                  </span>
                </div>
              );
            })
          )}
        </Section>

        <Section title={t('token.evidenceTitle')} hint={t('token.evidenceHint', { total: num(totalProbes) })}>
          <div className="mh-atlas-state-bars" aria-hidden="true">
            {totalProbes > 0
              ? segments.map((segment) =>
                  segment.count > 0 ? (
                    <i key={segment.key} className={`is-${segment.key}`} style={{ width: `${(100 * segment.count) / totalProbes}%` }} />
                  ) : null,
                )
              : null}
          </div>
          <div className="mh-atlas-ins-extra">
            <Chip tone={probes.passed > 0 ? 'good' : undefined}>{t('token.chipPassed', { count: num(probes.passed) })}</Chip>
            <Chip tone={probes.failed > 0 ? 'bad' : undefined}>{t('token.chipFailed', { count: num(probes.failed) })}</Chip>
            <Chip tone={probes.retry > 0 ? 'warn' : undefined}>{t('token.chipRetry', { count: num(probes.retry) })}</Chip>
            <Chip>{t('token.chipPending', { count: num(probes.pending) })}</Chip>
            <Chip>{t('token.chipGroup', { rate: formatMultiplier(token.groupRate) })}</Chip>
            <Chip>{t('token.chipSnapshot', { rate: formatMultiplier(token.snapshotRate) })}</Chip>
          </div>
        </Section>

        {account ? (
          <Section title={t('account.title')}>
            <AccountSnapshot account={account} timeZone={timeZone} t={t} />
            <div className="mh-atlas-pair-note">{t('account.noteToken')}</div>
          </Section>
        ) : (
          <Note tone="plain">{t('account.missing')}</Note>
        )}

        {attempts > 0 && attempts <= 2 ? <Note tone="plain">{t('token.sampleNote', { count: num(attempts) })}</Note> : null}
      </div>
    </div>
  );
}

// ── Real-traffic lane inspector ───────────────────────────────────────────────

function EdgeInspector({ edge, snapshot, locale, t }: { edge: DemandEdge; snapshot: RoutingSnapshot; locale: string; t: TFunction }) {
  const num = (value: number | null | undefined) => formatCount(value, locale);
  const { token, route, lane } = edge;
  const actual = lane.actual;
  const attempts = attemptsOf(actual);
  const succeeded = actual?.succeeded ?? 0;
  const cancelled = actual?.cancelled ?? 0;
  const unknown = actual?.outcomeUnknown ?? 0;
  const failed = actual?.failed ?? 0;
  const modelAttempts = (route.lanes ?? []).reduce((sum, item) => sum + attemptsOf(item.actual), 0);
  const modelShare = sharePctLocal(attempts, modelAttempts);
  const keyShare = sharePctLocal(attempts, token.attempts);
  const completion = actual?.completionPct ?? null;
  const completionTone: Tone | undefined = completion === null ? undefined : completion === 100 ? 'good' : completion < 90 ? 'warn' : undefined;
  const protocols = (route.demand.protocols ?? []).length > 0 ? route.demand.protocols.join(' / ') : t('edge.protocolsUnknown');
  const anomaly = cancelled + unknown + failed;
  const priceNote = hasConfiguredPrice(lane) ? t('edge.priceNoteConfigured', { groupRate: formatMultiplier(lane.groupRate) }) : t('edge.priceNoteNone', { groupRate: formatMultiplier(lane.groupRate) });
  const upstream = shortenName(lane.upstreamModel || DASH, 25);
  return (
    <div className="mh-atlas-ins-panel" data-inspector-kind="edge" data-channel-id={lane.channelId}>
      <div className="mh-atlas-ins-head">
        <Eye label={t('edge.eye')} tag={t('edge.tag')} />
        <h2 className="mh-atlas-ins-title is-mono">
          <span title={token.name}>{token.name}</span> <span className="mh-atlas-title-arrow">→</span> <span title={route.name}>{route.name}</span>
        </h2>
        <div className="mh-atlas-ins-meta">
          <Dot color={siteColor(snapshot, token.siteId)} square />
          <span>
            {token.site} / {token.account}
          </span>
          <Chip>{t('edge.chipChannel', { channelId: lane.channelId })}</Chip>
          <Chip tone={lane.rate === null ? undefined : 'good'}>{t('edge.chipRate', { rate: formatMultiplier(lane.rate) })}</Chip>
        </div>
      </div>
      <div className="mh-atlas-ins-body" data-testid="atlas-inspector-body">
        <div className="mh-atlas-metrics">
          <Metric label={t('edge.metricAttempts')} value={num(attempts)} tone={attempts > 0 ? 'good' : undefined} unit={t('units.times')} />
          <Metric label={t('edge.metricModelShare')} value={formatSharePct(modelShare, locale)} />
          <Metric label={t('edge.metricCompletion')} value={formatCompletionPct(completion)} tone={completionTone} />
          <Metric label={t('edge.metricTtft')} value={formatSeconds(actual?.p50TtftMs)} />
        </div>

        <Section title={t('edge.ledgerTitle')} hint={t('edge.ledgerHint', { route: route.name, protocols })}>
          <div className="mh-atlas-ins-extra">
            <Chip tone={succeeded > 0 ? 'good' : undefined}>{t('edge.chipSucceeded', { count: num(succeeded) })}</Chip>
            <Chip tone={cancelled > 0 ? 'warn' : undefined}>{t('edge.chipCancelled', { count: num(cancelled) })}</Chip>
            <Chip tone={unknown > 0 ? 'warn' : undefined}>{t('edge.chipUnknown', { count: num(unknown) })}</Chip>
            <Chip tone={failed > 0 ? 'bad' : undefined}>{t('edge.chipFailed', { count: num(failed) })}</Chip>
            <Chip>{t('edge.chipKeyShare', { share: formatSharePct(keyShare, locale) })}</Chip>
            <Chip>{t('edge.chipP50', { duration: formatSeconds(actual?.p50DurationMs) })}</Chip>
            <Chip>
              <span title={lane.upstreamModel || DASH}>{t('edge.chipUpstream', { model: upstream })}</span>
            </Chip>
          </div>
          <div className="mh-atlas-pair-note">{priceNote}</div>
        </Section>

        {anomaly > 0 ? (
          <Note tone="warm" title={t('edge.noteAnomalyTitle')}>
            {t('edge.noteAnomalyBody', { count: num(anomaly) })}
          </Note>
        ) : succeeded >= attempts ? (
          <Note tone="mint" title={t('edge.noteCleanTitle')}>
            {t('edge.noteCleanBody', { attempts: num(attempts) })}
          </Note>
        ) : (
          <Note tone="warm" title={t('edge.noteOtherTitle')}>
            {t('edge.noteOtherBody', { attempts: num(attempts), succeeded: num(succeeded) })}
          </Note>
        )}
      </div>
    </div>
  );
}

function attemptsOf(actual: { attempts?: number | null } | null | undefined): number {
  const value = actual?.attempts;
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function sharePctLocal(part: number, total: number): number | null {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return null;
  return Math.round((100 * part / total) * 10) / 10;
}

// ── Upstream site inspector ───────────────────────────────────────────────────

function SiteInsightNote({ insight, t, locale }: { insight: SiteInsight; t: TFunction; locale: string }) {
  const num = (value: number | null | undefined) => formatCount(value, locale);
  switch (insight.kind) {
    case 'biggestBalance':
      return (
        <Note tone="warm" title={t('site.insightBiggestTitle')}>
          {t('site.insightBiggestBody', {
            site: insight.siteName,
            tokensEnabled: num(insight.tokensEnabled),
            rate: formatMultiplier(insight.rate),
            attempts: num(insight.attempts),
          })}
        </Note>
      );
    case 'thickestSupply':
      return (
        <Note tone="mint" title={t('site.insightThickestTitle')}>
          {t('site.insightThickestBody', {
            site: insight.siteName,
            tokensEnabled: num(insight.tokensEnabled),
            lanes: num(insight.lanes),
            attempts: num(insight.attempts),
          })}
        </Note>
      );
    case 'rateNameMismatch':
      return (
        <Note tone="warm" title={t('site.insightMismatchTitle', { name: insight.tokenName, rate: formatMultiplier(insight.effectiveRate) })}>
          {t('site.insightMismatchBody', { lanes: num(insight.lanes), passed: num(insight.passed) })}
        </Note>
      );
    case 'hasBalanceNoEntry':
      return (
        <Note tone="warm" title={t('site.insightNoEntryTitle')}>
          {t('site.insightNoEntryBody', {
            account: insight.accountName,
            tokensEnabled: num(insight.tokensEnabled),
            token: insight.tokenName,
            failed: num(insight.failed),
            rate: formatMultiplier(insight.effectiveRate),
          })}
        </Note>
      );
    default:
      return null;
  }
}

function laneEvidenceText(t: TFunction, lane: RoutingSnapshotLane): string {
  const evidence = laneEvidenceList(lane);
  if (evidence.length === 0) return DASH;
  return evidence
    .map((item) => `${item.protocol} ${item.passed ? '✓' : item.status === null ? DASH : probeStatusLabel(t, item.status)}`)
    .join(' / ');
}

function SiteInspector({
  snapshot,
  site,
  t,
  locale,
  timeZone,
  onSelect,
}: {
  snapshot: RoutingSnapshot;
  site: RoutingSnapshot['sites'][number];
  t: TFunction;
  locale: string;
  timeZone: string;
  onSelect: (focus: AtlasFocus) => void;
}) {
  const num = (value: number | null | undefined) => formatCount(value, locale);
  const tokens = siteTokens(snapshot, site.id);
  const accounts = siteAccounts(snapshot, site.id);
  const laneGroups = siteLaneGroups(snapshot, site.id);
  const listedLanes = laneGroups.reduce((sum, group) => sum + group.lanes.length, 0);
  const insight = siteInsight(snapshot, site);
  const disabledKeyLanes = countDisabledKeyLanes(snapshot);
  const platformTag = (site.platform ?? '').trim().toUpperCase();
  const accountText = accounts.length > 0 ? accounts.map((account) => account.name).join(' / ') : t('site.noAccount');

  return (
    <div className="mh-atlas-ins-panel" data-inspector-kind="site" data-site-id={site.id}>
      <div className="mh-atlas-ins-head">
        <Eye label={t('site.eye')} tag={platformTag || undefined} />
        <h2 className="mh-atlas-ins-title" title={site.name}>
          {site.name}
        </h2>
        <div className="mh-atlas-ins-meta">
          <Dot color={siteColor(snapshot, site.id)} square />
          <span title={accountText}>{accountText}</span>
          <Chip tone={site.enabled ? 'good' : 'bad'}>{site.enabled ? t('site.chipEnabled') : t('site.chipDisabled')}</Chip>
          <Chip tone={site.attempts > 0 ? 'good' : undefined}>{site.attempts > 0 ? t('site.statusSupplying') : t('site.statusIdle')}</Chip>
        </div>
      </div>
      <div className="mh-atlas-ins-body" data-testid="atlas-inspector-body">
        <div className="mh-atlas-metrics">
          <Metric label={t('site.metricKeys')} value={`${num(site.tokensEnabled)}/${num(site.tokensTotal)}`} tone={site.tokensEnabled > 0 ? 'good' : undefined} />
          <Metric label={t('site.metricLanes')} value={num(site.lanes)} unit={t('units.lanes')} />
          <Metric label={t('site.metricAttempts')} value={num(site.attempts)} tone={site.attempts > 0 ? 'good' : undefined} unit={t('units.times')} />
          <Metric label={t('site.metricProbes')} value={`${num(site.passed)}/${num(site.probes)}`} />
        </div>

        {accounts.length > 0 ? (
          <Section title={t('account.titleSite')}>
            {accounts.map((account) => (
              <AccountSnapshot key={account.id} account={account} timeZone={timeZone} t={t} />
            ))}
            <div className="mh-atlas-pair-note">{t('account.noteSite')}</div>
          </Section>
        ) : (
          <Note tone="plain">{t('site.noteNoAccount')}</Note>
        )}

        <Section
          title={t('site.tokensTitle')}
          hint={t('site.tokensHint', { count: num(tokens.length), enabled: num(site.tokensEnabled), attempts: num(site.attempts) })}
        >
          {tokens.length === 0 ? (
            <div className="mh-atlas-empty-line">{t('site.noTokens')}</div>
          ) : (
            <div className="mh-atlas-key-list">
              {tokens.map((token) => {
                const probes = token.probes ?? { passed: 0, total: 0 };
                return (
                  <button
                    key={token.id}
                    type="button"
                    className={`mh-atlas-key-row${token.enabled ? '' : ' is-off'}`}
                    onClick={() => onSelect({ type: 'token', tokenId: token.id })}
                    aria-label={t('site.keyAria', { name: token.name })}
                    data-testid={`atlas-key-row-${token.id}`}
                  >
                    <strong className="mh-atlas-key-name" title={token.name}>
                      {token.name}
                    </strong>
                    <span className={`mh-atlas-key-rate${token.effectiveRate === null ? ' is-unknown' : ''}`}>{formatMultiplier(token.effectiveRate)}</span>
                    <span className="mh-atlas-key-chevron" aria-hidden="true">
                      ›
                    </span>
                    <span className="mh-atlas-key-meta">
                      <span className={`mh-atlas-key-state${token.enabled ? ' is-on' : ' is-off'}`}>
                        {token.enabled ? t('site.keyEnabled') : t('site.keyDisabled')}
                      </span>
                      <span>{t('site.keyProbes', { passed: num(probes.passed), total: num(probes.total) })}</span>
                      <span className={token.attempts > 0 ? 'is-hot' : 'is-idle'}>
                        {token.attempts > 0
                          ? t('site.keyAttempts', { attempts: num(token.attempts) })
                          : token.enabled
                            ? t('site.keyIdle')
                            : t('site.keyDisabledIdle')}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </Section>

        {insight ? <SiteInsightNote insight={insight} t={t} locale={locale} /> : null}
        {!insight && site.lanes > 0 && !(site.attempts > 0) ? (
          <Note title={t('site.noteZeroTrafficTitle')}>
            {t('site.noteZeroTrafficBody', { lanes: num(site.lanes) })}
          </Note>
        ) : null}
        {!insight && site.lanes <= 0 && site.tokensTotal > 0 ? (
          <Note title={t('site.noteNoLanesTitle')}>
            {t('site.noteNoLanesBody', { enabled: num(site.tokensEnabled) })}
          </Note>
        ) : null}
        {disabledKeyLanes > 0 && site.lanes > 0 ? (
          <div className="mh-atlas-pair-note">
            {t('panel.footSupplyHint', { disabled: num(disabledKeyLanes) })}
          </div>
        ) : null}

        <Section title={t('site.lanesTitle')} hint={t('site.lanesHint', { lanes: num(listedLanes), routes: num(laneGroups.length) })}>
          {laneGroups.length === 0 ? (
            <div className="mh-atlas-empty-line">{t('site.noLanes')}</div>
          ) : (
            laneGroups.map((group) => {
              const active = group.route.demand.total > 0;
              const totalProtocols = group.lanes.reduce((sum, lane) => sum + laneEvidenceList(lane).length, 0);
              return (
                <div className="mh-atlas-lane-group" key={`lane-group-${group.route.id}`}>
                  <div className="mh-atlas-lane-group-head">
                    <Dot color={active ? routeColor(snapshot, group.route.id) : ROUTE_NEUTRAL_COLOR} />
                    <strong title={group.route.name}>{group.route.name}</strong>
                    <span>
                      {t('site.laneGroupLanes', { lanes: num(group.lanes.length) })} ·{' '}
                      {t('site.laneGroupRequests', { requests: num(group.route.demand.total) })}
                    </span>
                  </div>
                  {group.lanes.map((lane) => {
                    const state = laneSupplyState(lane);
                    const attempts = lane.actual?.attempts ?? 0;
                    const evidenceText = laneEvidenceText(t, lane);
                    const passedProtocols = laneEvidenceList(lane).filter((item) => item.passed).length;
                    return (
                      <div className="mh-atlas-lane-row" key={`site-lane-${lane.channelId}`} data-lane-id={lane.channelId} data-lane-state={state}>
                        <div className="mh-atlas-lane-top">
                          <span className="mh-atlas-lane-token" title={lane.tokenName}>
                            {lane.tokenName}
                          </span>
                          <span className={`mh-atlas-lane-rate${lane.rate === null ? ' is-unknown' : ''}`}>{formatMultiplier(lane.rate)}</span>
                          <span className={`mh-atlas-lane-attempts${attempts > 0 ? ' is-hot' : ''}`}>
                            {attempts > 0 ? t('site.laneAttempts', { attempts: num(attempts) }) : t('site.laneZeroAttempts')}
                          </span>
                        </div>
                        <div className="mh-atlas-lane-sub">
                          <span className={`mh-atlas-lane-state is-${state}`}>{laneStateLabel(t, state)}</span>
                          {totalProtocols > 0 ? (
                            <span className="mh-atlas-lane-evidence" title={evidenceText}>
                              {t('site.laneEvidence', { passed: num(passedProtocols), total: num(totalProtocols) })} · {evidenceText}
                            </span>
                          ) : (
                            <span className="mh-atlas-lane-evidence">{t('site.laneEvidenceNone')}</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })
          )}
        </Section>
      </div>
    </div>
  );
}

// ── Aggregated supply line inspector ──────────────────────────────────────────

function SupplyLineInspector({
  snapshot,
  edge,
  t,
  locale,
  onSwitchLayer,
}: {
  snapshot: RoutingSnapshot;
  edge: SupplyEdge;
  t: TFunction;
  locale: string;
  onSwitchLayer: (layer: AtlasLayer) => void;
}) {
  const num = (value: number | null | undefined) => formatCount(value, locale);
  const { route, site } = edge;
  const active = edge.activeLanes;
  const demand = edge.demand;
  const lanes = edge.lanes
    .slice()
    .sort((a, b) => (b.actual?.attempts ?? 0) - (a.actual?.attempts ?? 0) || a.channelId - b.channelId);
  return (
    <div className="mh-atlas-ins-panel" data-inspector-kind="sr" data-site-id={edge.siteId} data-route-id={edge.routeId}>
      <div className="mh-atlas-ins-head">
        <Eye label={t('sr.eye')} tag={t('sr.tag')} />
        <h2 className="mh-atlas-ins-title">
          <span title={site.name}>{site.name}</span> <span className="mh-atlas-title-arrow">→</span>{' '}
          <span className="is-mono" title={route.name}>
            {route.name}
          </span>
        </h2>
        <div className="mh-atlas-ins-meta">
          <Dot color={siteColor(snapshot, site.id)} square />
          <span>{t('sr.chipAggregate', { count: num(edge.count) })}</span>
          <Chip tone={demand > 0 ? 'good' : undefined}>{demand > 0 ? t('sr.chipLive') : t('sr.chipZero')}</Chip>
        </div>
      </div>
      <div className="mh-atlas-ins-body" data-testid="atlas-inspector-body">
        <div className="mh-atlas-metrics">
          <Metric label={t('sr.metricLanes')} value={num(edge.count)} unit={t('units.lanes')} />
          <Metric label={t('sr.metricActive')} value={num(active)} tone={active > 0 ? 'good' : undefined} unit={t('units.lanes')} />
          <Metric label={t('sr.metricRequests')} value={num(demand)} tone={demand > 0 ? 'good' : undefined} unit={t('units.times')} />
          <Metric label={t('sr.metricRouteLanes')} value={num((route.lanes ?? []).length)} unit={t('units.lanes')} />
        </div>

        <Section title={t('sr.lanesTitle')} hint={t('sr.lanesHint')}>
          {lanes.map((lane) => {
            const attempts = lane.actual?.attempts ?? 0;
            const state = laneSupplyState(lane);
            const evidenceText = laneEvidenceText(t, lane);
            const dotClass = attempts > 0 ? 'is-good' : state === 'stopped' ? 'is-bad' : 'is-idle';
            const small = `ch#${lane.channelId} · ${laneStateLabel(t, state)} · ${evidenceText}`;
            return (
              <div className="mh-atlas-model-link" key={`sr-lane-${lane.channelId}`} data-lane-id={lane.channelId}>
                <span className={`mh-atlas-src-dot ${dotClass}`} aria-hidden="true" />
                <div className="mh-atlas-model-main">
                  <strong className="is-sans" title={`${lane.tokenName} ${formatMultiplier(lane.rate)}`}>
                    {lane.tokenName} <span className="mh-atlas-inline-rate">{formatMultiplier(lane.rate)}</span>
                  </strong>
                  <small title={small}>{small}</small>
                </div>
                <span className="mh-atlas-cnt">
                  {attempts > 0 ? t('sr.laneAttempts', { attempts: num(attempts) }) : t('sr.laneZeroAttempts')}
                  <em>{attempts > 0 ? t('sr.laneServed') : t('sr.laneNotServed')}</em>
                </span>
              </div>
            );
          })}
        </Section>

        {demand === 0 ? (
          <Note title={t('sr.noteZeroTitle')}>{t('sr.noteZeroBody', { count: num(edge.count) })}</Note>
        ) : active === 0 ? (
          <Note tone="warm" title={t('sr.noteUnusedTitle')}>
            {t('sr.noteUnusedBody', { route: route.name, requests: num(demand), site: site.name, count: num(edge.count) })}
          </Note>
        ) : (
          <Note tone="mint" title={t('sr.notePartialTitle')}>
            {t('sr.notePartialBody', { active: num(active), count: num(edge.count) })}
          </Note>
        )}

        {demand > 0 ? (
          <div className="mh-atlas-actions">
            <ActionButton testId="atlas-action-demand" onClick={() => onSwitchLayer('demand')}>
              {t('actions.viewDemand')}
            </ActionButton>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ── Root dispatcher ───────────────────────────────────────────────────────────

export function AtlasInspector({ snapshot, layer, focus, demand, supply, timeZone, onSelect, onSwitchLayer }: AtlasInspectorProps) {
  const { t, i18n } = useTranslation(['routingAtlas', 'routing']);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const fallbackRouteId = snapshot.routes.length > 0
    ? (routesWithTrafficFirst(snapshot)?.id ?? snapshot.routes[0].id)
    : null;
  const fallbackRoute = fallbackRouteId === null ? null : snapshot.routes.find((route) => route.id === fallbackRouteId) ?? null;
  const fallback = fallbackRoute ? (
    <RouteInspector snapshot={snapshot} route={fallbackRoute} layer={layer} locale={locale} t={t} onSwitchLayer={onSwitchLayer} />
  ) : (
    <div className="mh-atlas-ins-panel" data-inspector-kind="empty">
      <div className="mh-atlas-ins-body">
        <div className="mh-atlas-ins-empty">
          <strong>{t('empty.noRoutesTitle')}</strong>
          <p>{t('empty.noRoutesBody')}</p>
        </div>
      </div>
    </div>
  );

  if (!focus) return fallback;

  if (layer === 'demand') {
    if (focus.type === 'token') {
      const token = snapshot.tokens.find((item) => item.id === focus.tokenId);
      if (token) {
        return <TokenInspector snapshot={snapshot} token={token} layer={layer} demand={demand} timeZone={timeZone} t={t} onSelect={onSelect} />;
      }
      return fallback;
    }
    if (focus.type === 'edge') {
      const edge = demand.edges.find((item) => (focus.channelId !== undefined ? item.channelId === focus.channelId : item.tokenId === focus.tokenId && item.routeId === focus.routeId)) ?? findDemandEdge(snapshot, focus);
      if (edge) return <EdgeInspector edge={edge} snapshot={snapshot} locale={locale} t={t} />;
      return fallback;
    }
    if (focus.type === 'route') {
      const route = snapshot.routes.find((item) => item.id === focus.routeId);
      if (route) return <RouteInspector snapshot={snapshot} route={route} layer={layer} locale={locale} t={t} onSwitchLayer={onSwitchLayer} />;
    }
    return fallback;
  }

  // supply layer
  if (focus.type === 'site') {
    const site = snapshot.sites.find((item) => item.id === focus.siteId);
    if (site) return <SiteInspector snapshot={snapshot} site={site} t={t} locale={locale} timeZone={timeZone} onSelect={onSelect} />;
    return fallback;
  }
  if (focus.type === 'token') {
    const token = snapshot.tokens.find((item) => item.id === focus.tokenId);
    if (token) {
      return <TokenInspector snapshot={snapshot} token={token} layer={layer} demand={demand} timeZone={timeZone} t={t} onSelect={onSelect} />;
    }
    return fallback;
  }
  if (focus.type === 'sr') {
    const edge = supply.edges.find((item) => item.siteId === focus.siteId && item.routeId === focus.routeId) ?? findSupplyEdge(snapshot, focus.siteId, focus.routeId);
    if (edge) return <SupplyLineInspector snapshot={snapshot} edge={edge} t={t} locale={locale} onSwitchLayer={onSwitchLayer} />;
    const route = snapshot.routes.find((item) => item.id === focus.routeId);
    if (route) return <RouteInspector snapshot={snapshot} route={route} layer={layer} locale={locale} t={t} onSwitchLayer={onSwitchLayer} />;
    return fallback;
  }
  if (focus.type === 'route') {
    const route = snapshot.routes.find((item) => item.id === focus.routeId);
    if (route) return <RouteInspector snapshot={snapshot} route={route} layer={layer} locale={locale} t={t} onSwitchLayer={onSwitchLayer} />;
  }
  return fallback;
}

function routesWithTrafficFirst(snapshot: RoutingSnapshot): RoutingSnapshotRoute | undefined {
  const active = snapshot.routes.filter((route) => route.demand.total > 0).sort((a, b) => b.demand.total - a.demand.total || a.id - b.id);
  return active[0];
}

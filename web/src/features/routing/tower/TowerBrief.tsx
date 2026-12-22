// FR-UI-034: right-hand panel of the Route Tower. It renders either the dispatch brief
// (candidate evaluation reasons, real landing lanes and the data-driven risk card) or
// the lane file (identity, multiplier, chips, protocol evidence, real outcomes, real
// planning record and price configuration). Every value comes from the snapshot.
import { Fragment } from 'react';
import type {
  RoutingSnapshot,
  RoutingSnapshotLane,
  RoutingSnapshotRoute,
} from '@/api/types';
import { DASH, formatNumber } from '@/lib/format';
import {
  formatMultiplier,
  formatZoneDateTime,
  laneSupplyState,
  reasonColor,
  siteColor,
  siteInitials,
} from '../model-pool-routing';
import {
  allPricesUnset,
  laneEvidenceList,
  laneActualSummary,
  priceItems,
  sortedReasons,
  type RiskCard,
  type TranslateFunction,
} from './tower-model';
import { laneStateLabel, priceFieldLabel, probeStatusLabel, reasonLabel } from './tower-i18n';

export interface DispatchBriefProps {
  route: RoutingSnapshotRoute;
  snapshot: RoutingSnapshot;
  risk: RiskCard;
  locale: string;
  t: TranslateFunction;
}

function chosenLanes(route: RoutingSnapshotRoute): RoutingSnapshotLane[] {
  return route.lanes
    .filter((lane) => lane.actual.attempts > 0)
    .sort((a, b) => b.actual.attempts - a.actual.attempts || a.channelId - b.channelId);
}

function RiskIcon({ tone }: { tone: RiskCard['tone'] }) {
  if (tone === 'warn') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 9v4m0 3h.01M10.3 4.6 3.2 17a2 2 0 0 0 1.7 3h14.2a2 2 0 0 0 1.7-3L13.7 4.6a2 2 0 0 0-3.4 0Z" />
      </svg>
    );
  }
  if (tone === 'info') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 11v5m0-8h.01" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m3 17 6-6 4 4 8-9M15 6h6v6" />
    </svg>
  );
}

export function DispatchBrief({ route, snapshot, risk, locale, t }: DispatchBriefProps) {
  const demand = route.demand;
  const live = demand.total > 0;
  const reasons = sortedReasons(demand.reasons);
  const totalEvaluations = reasons.reduce((sum, [, count]) => sum + count, 0);
  const landed = chosenLanes(route);
  const totalAttempts = landed.reduce((sum, lane) => sum + lane.actual.attempts, 0);

  return (
    <>
      <div className="mh-tower-brief-head">
        <div>
          <div className="mh-tower-brief-eye">{t('routingTower:brief.eye')}</div>
          <h2 className="mh-tower-brief-title">
            {live ? t('routingTower:brief.titleLive') : t('routingTower:brief.titleZero')}
          </h2>
        </div>
        <span className="mh-tower-brief-tag">
          {live ? t('routingTower:brief.tagLive') : t('routingTower:brief.tagZero')}
        </span>
      </div>

      <div className="mh-tower-brief-body">
        {live ? (
          <>
            <section className="mh-tower-brief-section" data-testid="tower-brief-eval">
              <div className="mh-tower-b-sec-title">
                <span className="mh-tower-b-sec-no">01</span>
                <span className="mh-tower-b-sec-name">{t('routingTower:brief.evalTitle')}</span>
                <span className="mh-tower-b-sec-meta">
                  {t('routingTower:brief.evalMeta', {
                    count: formatNumber(totalEvaluations, locale),
                  })}
                </span>
              </div>
              {reasons.length > 0 && totalEvaluations > 0 ? (
                reasons.map(([code, count]) => {
                  const label = reasonLabel(t, code);
                  return (
                    <div className="mh-tower-reason-row" key={code} data-reason={code}>
                      <span className="mh-tower-reason-label" title={label}>
                        {label}
                      </span>
                      <span className="mh-tower-reason-track">
                        <i
                          style={{
                            width: `${Math.max(2, (100 * count) / totalEvaluations)}%`,
                            background: reasonColor(code),
                          }}
                        />
                      </span>
                      <span className="mh-tower-reason-num">{formatNumber(count, locale)}</span>
                    </div>
                  );
                })
              ) : (
                <p className="mh-tower-brief-note">{t('routingTower:brief.noReasons')}</p>
              )}
            </section>

            <section className="mh-tower-brief-section" data-testid="tower-brief-landing">
              <div className="mh-tower-b-sec-title">
                <span className="mh-tower-b-sec-no">02</span>
                <span className="mh-tower-b-sec-name">{t('routingTower:brief.landingTitle')}</span>
                <span className="mh-tower-b-sec-meta">
                  {t('routingTower:brief.landingMeta', {
                    count: formatNumber(totalAttempts, locale),
                  })}
                </span>
              </div>
              {landed.length > 0 && totalAttempts > 0 ? (
                landed.map((lane) => {
                  const color = siteColor(snapshot, lane.siteId);
                  return (
                    <div className="mh-tower-land-row" key={lane.channelId} data-channel-id={lane.channelId}>
                      <span className="mh-tower-land-dot" style={{ background: color }} />
                      <span className="mh-tower-land-name">
                        {lane.tokenName}{' '}
                        <small>
                          {formatMultiplier(lane.rate)} · {lane.site}
                        </small>
                      </span>
                      <span className="mh-tower-land-count">
                        {formatNumber(lane.actual.attempts, locale)}
                        <small> {t('routingTower:brief.attemptUnit')}</small>
                      </span>
                      <span className="mh-tower-land-bar">
                        <i
                          style={{
                            width: `${Math.max(2, (100 * lane.actual.attempts) / totalAttempts)}%`,
                            background: color,
                          }}
                        />
                      </span>
                    </div>
                  );
                })
              ) : (
                <p className="mh-tower-brief-note">{t('routingTower:brief.noLanding')}</p>
              )}
              <p className="mh-tower-land-foot">
                {t('routingTower:brief.landingFoot', {
                  eligible: formatNumber(demand.eligibleLanes, locale),
                  chosen: formatNumber(demand.chosenLanes, locale),
                })}
              </p>
            </section>
          </>
        ) : (
          <p className="mh-tower-brief-empty">{t('routingTower:brief.empty')}</p>
        )}

        <div
          className={`mh-tower-risk mh-tower-is-${risk.tone}`}
          data-tone={risk.tone}
          data-kind={risk.kind}
          data-testid="tower-risk-card"
        >
          <div className="mh-tower-risk-head">
            <RiskIcon tone={risk.tone} />
            <b>{risk.tag}</b>
          </div>
          <div className="mh-tower-risk-title">{risk.title}</div>
          <p className="mh-tower-risk-body">{risk.body}</p>
        </div>
      </div>
    </>
  );
}

export interface LaneDossierProps {
  route: RoutingSnapshotRoute;
  lane: RoutingSnapshotLane;
  snapshot: RoutingSnapshot;
  locale: string;
  timeZone: string;
  t: TranslateFunction;
  onBack: () => void;
}

export function LaneDossier({
  route,
  lane,
  snapshot,
  locale,
  timeZone,
  t,
  onBack,
}: LaneDossierProps) {
  const supply = laneSupplyState(lane);
  const evidence = laneEvidenceList(lane);
  const actual = lane.actual;
  const summary = laneActualSummary(lane);
  const prices = priceItems(lane.prices, locale);
  const pricesUnset = allPricesUnset(prices);
  const planningReasons = sortedReasons(lane.observedReasons);
  const planningText = planningReasons
    .map(([code, count]) => `${reasonLabel(t, code)} ${formatNumber(count, locale)}`)
    .join(t('routingTower:common.enumeration'));
  const siteTint = siteColor(snapshot, lane.siteId);

  return (
    <div className="mh-tower-dossier" data-testid="tower-dossier" data-channel-id={lane.channelId}>
      <div className="mh-tower-brief-head">
        <div>
          <button
            type="button"
            className="mh-tower-back-btn"
            onClick={onBack}
            data-testid="tower-dossier-back"
          >
            {t('routingTower:dossier.back')}
          </button>
          <div className="mh-tower-brief-eye">
            {t('routingTower:dossier.eye', { id: String(lane.channelId) })}
          </div>
        </div>
        <span className="mh-tower-brief-tag">{t('routingTower:dossier.tag')}</span>
      </div>

      <div className="mh-tower-brief-body">
        <div>
          <div className="mh-tower-dossier-token">
            <span
              className="mh-tower-dossier-mark"
              style={{
                background: `color-mix(in srgb, ${siteTint} 12%, transparent)`,
                color: siteTint,
              }}
            >
              {siteInitials(lane.site)}
            </span>
            <div>
              <h3>{lane.tokenName}</h3>
              <p>
                {lane.site} / {lane.account} · Key #{lane.tokenId}
              </p>
            </div>
          </div>

          <div className="mh-tower-dossier-rate">
            <div>
              <small>{t('routingTower:dossier.effectiveLabel')}</small>
              <span className="mh-tower-dossier-rate-big">{formatMultiplier(lane.rate)}</span>
            </div>
            <div className="mh-tower-dossier-rate-side">
              {t('routingTower:dossier.groupRate', { rate: formatMultiplier(lane.groupRate) })}
              <br />
              {t('routingTower:dossier.snapshotRate', { rate: formatMultiplier(lane.snapshotRate) })}
            </div>
          </div>

          <div className="mh-tower-dossier-chips">
            <span className={`mh-tower-d-chip ${lane.tokenEnabled ? 'mh-tower-is-ok' : 'mh-tower-is-bad'}`}>
              {lane.tokenEnabled
                ? t('routingTower:dossier.keyEnabled')
                : t('routingTower:dossier.keyDisabled')}
            </span>
            <span
              className={`mh-tower-d-chip ${
                supply === 'ready' ? 'mh-tower-is-ok' : supply === 'stopped' ? 'mh-tower-is-bad' : 'mh-tower-is-warn'
              }`}
            >
              {laneStateLabel(t, supply)}
            </span>
            <span className="mh-tower-d-chip">
              {t('routingTower:dossier.laneChip', {
                state: lane.enabled
                  ? t('routingTower:dossier.laneEnabled')
                  : t('routingTower:dossier.laneDisabled'),
                priority: formatNumber(lane.priority ?? null, locale),
              })}
            </span>
            <span className="mh-tower-d-chip">
              {t('routingTower:dossier.channelChip', { id: String(lane.channelId) })}
            </span>
          </div>
        </div>

        <div className="mh-tower-dossier-block">
          <div className="mh-tower-dossier-block-label">
            <span>{t('routingTower:dossier.evidenceTitle')}</span>
            <span>{t('routingTower:dossier.evidenceMeta', { count: formatNumber(evidence.length, locale) })}</span>
          </div>
          {evidence.map(([protocol, item]) => (
            <Fragment key={protocol}>
              <div className="mh-tower-proto-line">
                <code>{protocol}</code>
                {item ? (
                  <span className={`mh-tower-proto-status mh-tower-is-${item.status}`}>
                    {probeStatusLabel(t, item.status)}
                  </span>
                ) : (
                  <span className="mh-tower-proto-status mh-tower-is-pending">
                    {t('routingTower:dossier.protoNoRecord')}
                  </span>
                )}
                <small>
                  {item
                    ? t('routingTower:dossier.protoHttpTime', {
                        status: formatNumber(item.http_status ?? null, locale),
                        time: formatZoneDateTime(item.tested_at, timeZone, false),
                      })
                    : DASH}
                </small>
              </div>
              {item && item.error_code ? (
                <div className="mh-tower-dossier-note mh-tower-proto-error">
                  {item.failure_class
                    ? t('routingTower:dossier.errorWithClass', {
                        code: item.error_code,
                        failureClass: item.failure_class,
                      })
                    : t('routingTower:dossier.errorOnly', { code: item.error_code })}
                </div>
              ) : null}
            </Fragment>
          ))}
          {evidence.length === 0 ? (
            <div className="mh-tower-dossier-note">{t('routingTower:dossier.protoNoRecord')}</div>
          ) : null}
          <div className="mh-tower-dossier-note">
            {t('routingTower:dossier.modelMapping')}
            <span className="mh-tower-mono">{lane.upstreamModel}</span>
          </div>
        </div>

        <div className="mh-tower-dossier-block">
          <div className="mh-tower-dossier-block-label">
            <span>{t('routingTower:dossier.resultsTitle')}</span>
            <span>{t('routingTower:dossier.resultsMeta')}</span>
          </div>
          <div className="mh-tower-dossier-grid">
            <div className="mh-tower-dossier-stat">
              <small>{t('routingTower:dossier.attemptsLabel')}</small>
              <b>
                {t('routingTower:dossier.attemptsValue', {
                  count: formatNumber(actual.attempts, locale),
                })}
              </b>
            </div>
            <div className="mh-tower-dossier-stat">
              <small>{t('routingTower:dossier.completedLabel')}</small>
              <b>
                {t('routingTower:dossier.completedValue', {
                  succeeded: formatNumber(actual.succeeded, locale),
                  pct: summary.completion,
                })}
              </b>
            </div>
            <div className="mh-tower-dossier-stat">
              <small>{t('routingTower:dossier.ttftLabel')}</small>
              <b>{summary.ttft ?? DASH}</b>
            </div>
            <div className="mh-tower-dossier-stat">
              <small>{t('routingTower:dossier.durationLabel')}</small>
              <b>{summary.duration ?? DASH}</b>
            </div>
          </div>
          <p className="mh-tower-dossier-note">
            {actual.attempts > 0
              ? t('routingTower:dossier.attemptsNote', {
                  cancelled: formatNumber(actual.cancelled, locale),
                  outcomeUnknown: formatNumber(actual.outcomeUnknown, locale),
                  failed: formatNumber(actual.failed, locale),
                })
              : t('routingTower:dossier.attemptsNoteZero')}
          </p>
        </div>

        <div className="mh-tower-dossier-block">
          <div className="mh-tower-dossier-block-label">
            <span>{t('routingTower:dossier.planningTitle')}</span>
            <span>
              {t('routingTower:dossier.planningMeta', {
                count: formatNumber(route.demand.total, locale),
              })}
            </span>
          </div>
          <div className="mh-tower-dossier-grid">
            <div className="mh-tower-dossier-stat">
              <small>{t('routingTower:dossier.eligibleLabel')}</small>
              <b>
                {t('routingTower:dossier.eligibleValue', {
                  count: formatNumber(lane.observedEligibleIn, locale),
                })}
              </b>
            </div>
            <div className="mh-tower-dossier-stat">
              <small>{t('routingTower:dossier.chosenLabel')}</small>
              <b>
                {t('routingTower:dossier.chosenValue', {
                  count: formatNumber(lane.observedChosenIn, locale),
                })}
              </b>
            </div>
          </div>
          <p className="mh-tower-dossier-note">
            {route.demand.total === 0
              ? t('routingTower:dossier.planningNone')
              : planningReasons.length > 0
                ? t('routingTower:dossier.planningReasons', { reasons: planningText })
                : t('routingTower:dossier.planningNoReasons')}
          </p>
        </div>

        <div className="mh-tower-dossier-block">
          <div className="mh-tower-dossier-block-label">
            <span>{t('routingTower:dossier.pricesTitle')}</span>
            <span>{t('routingTower:dossier.pricesMeta')}</span>
          </div>
          {pricesUnset ? (
            <p className="mh-tower-dossier-note mh-tower-price-note">
              {t('routingTower:dossier.pricesAllUnsetLead')}
              <b>{t('routingTower:dossier.pricesAllUnsetStrong')}</b>
              {t('routingTower:dossier.pricesAllUnsetTail')}
            </p>
          ) : (
            <>
              <div className="mh-tower-price-grid">
                {prices.map((item) => (
                  <div className="mh-tower-price-item" key={item.field}>
                    <small>{priceFieldLabel(t, item.field)}</small>
                    <b>{item.display}</b>
                  </div>
                ))}
              </div>
              <p className="mh-tower-dossier-note">{t('routingTower:dossier.pricesConfiguredNote')}</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

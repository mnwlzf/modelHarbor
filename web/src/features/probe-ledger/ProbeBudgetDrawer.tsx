import { Alert, Drawer, Empty, Tag } from 'antd';
import { useTranslation } from 'react-i18next';
import type { ProbeBudgetAccount, ProbeBudgetBorrower, ProbeBudgetSnapshot } from '@/api/types';
import { DASH, formatDateTime, formatNumber } from '@/lib/format';
import { budgetBorrowers, budgetCount, probeBudgetView } from './probe-budget-model';
import './ProbeBudgetDrawer.css';

// FR-POOL-050/051: compact read-only observation of the account-scoped probe
// budget. It never writes and never derives a number from the browser clock:
// missing snapshot fields render as unknown / dash, never as 0.

type TKey = (key: string, options?: Record<string, unknown>) => string;

export interface ProbeBudgetDrawerProps {
  open: boolean;
  onClose: () => void;
  budget: ProbeBudgetSnapshot | null | undefined;
  locale: string;
  timeZone: string;
}

const WORK_KIND_KEYS: Record<string, string> = {
  renewal: 'probeBudget.workKind.renewal',
  retry: 'probeBudget.workKind.retry',
  conversion: 'probeBudget.workKind.conversion',
  first: 'probeBudget.workKind.first',
  manual: 'probeBudget.workKind.manual',
};

const STATE_KEYS: Record<string, string> = {
  reserved: 'probeBudget.state.reserved',
  sent: 'probeBudget.state.sent',
  refunded: 'probeBudget.state.refunded',
};

function textOrDash(value: unknown): string {
  return typeof value === 'string' && value.trim() !== '' ? value : DASH;
}

function borrowerName(row: ProbeBudgetBorrower): string {
  return textOrDash(row.accountName) !== DASH ? row.accountName : `#${row.accountId}`;
}

export function ProbeBudgetDrawer({ open, onClose, budget, locale, timeZone }: ProbeBudgetDrawerProps) {
  const { t } = useTranslation('probeLedger');
  const tr = t as unknown as TKey;
  const view = probeBudgetView(budget);

  const amount = (minute: unknown, hour: unknown): string => {
    const m = budgetCount(minute);
    const h = budgetCount(hour);
    if (m === null && h === null) return DASH;
    return `${m === null ? DASH : formatNumber(m, locale)} / ${h === null ? DASH : formatNumber(h, locale)}`;
  };
  const countOrDash = (value: unknown): string => {
    const n = budgetCount(value);
    return n === null ? DASH : formatNumber(n, locale);
  };

  const accountNames = new Map<number, string>();
  for (const account of view.accounts) {
    if (typeof account.accountId === 'number' && Number.isFinite(account.accountId)) {
      accountNames.set(account.accountId, textOrDash(account.accountName) === DASH ? `#${account.accountId}` : account.accountName);
    }
  }
  const accountLabel = (id: unknown): string => {
    if (typeof id !== 'number' || !Number.isFinite(id)) return DASH;
    if (accountNames.has(id)) return accountNames.get(id) as string;
    return `#${id}`;
  };
  const workKindLabel = (kind: unknown): string => {
    if (typeof kind !== 'string' || kind === '') return DASH;
    const key = WORK_KIND_KEYS[kind];
    return key ? tr(key) : kind;
  };
  const stateLabel = (state: unknown): string => {
    if (typeof state !== 'string' || state === '') return DASH;
    const key = STATE_KEYS[state];
    return key ? tr(key) : state;
  };

  const accountCard = (account: ProbeBudgetAccount, index: number) => {
    const borrowers = budgetBorrowers(account.borrowers);
    const accountId = typeof account.accountId === 'number' ? account.accountId : null;
    const siteId = typeof account.siteId === 'number' ? account.siteId : null;
    return (
      <li
        key={`${siteId ?? 's'}:${accountId ?? 'a'}:${index}`}
        className="mh-budget-account"
      >
        <div className="mh-budget-account-head">
          <div className="mh-budget-account-id">
            <b>{textOrDash(account.accountName) === DASH ? accountLabel(accountId) : account.accountName}</b>
            <small>
              {textOrDash(account.siteName) === DASH ? accountLabel(siteId) : account.siteName}
              {accountId !== null ? ` · #${accountId}` : ''}
            </small>
          </div>
          <div className="mh-budget-chips">
            <span className="mh-budget-chip">
              <em>{tr('probeBudget.baseLabel')}</em>
              {amount(account.baseMinute, account.baseHour)}
            </span>
            <span className="mh-budget-chip">
              <em>{tr('probeBudget.siteCapLabel')}</em>
              {amount(account.siteCapMinute, account.siteCapHour)}
            </span>
          </div>
        </div>
        <dl className="mh-budget-metrics">
          <div>
            <dt>{tr('probeBudget.metrics.usedOwn')}</dt>
            <dd>{amount(account.usedOwnMinute, account.usedOwnHour)}</dd>
          </div>
          <div>
            <dt>{tr('probeBudget.metrics.selfUsed')}</dt>
            <dd>{amount(account.selfUsedMinute, account.selfUsedHour)}</dd>
          </div>
          <div>
            <dt>{tr('probeBudget.metrics.borrowed')}</dt>
            <dd>{amount(account.borrowedMinute, account.borrowedHour)}</dd>
          </div>
          <div>
            <dt>{tr('probeBudget.metrics.lent')}</dt>
            <dd>{amount(account.lentMinute, account.lentHour)}</dd>
          </div>
          <div>
            <dt>{tr('probeBudget.metrics.reserved')}</dt>
            <dd>{amount(account.reservedMinute, account.reservedHour)}</dd>
          </div>
          <div>
            <dt>{tr('probeBudget.metrics.firstReserved')}</dt>
            <dd>{amount(account.firstReservedMinute, account.firstReservedHour)}</dd>
          </div>
          <div>
            <dt>{tr('probeBudget.metrics.lendable')}</dt>
            <dd>{amount(account.lendableMinute, account.lendableHour)}</dd>
          </div>
          <div>
            <dt>{tr('probeBudget.metrics.firstPending')}</dt>
            <dd>{countOrDash(account.firstPending)}</dd>
          </div>
        </dl>
        <div className="mh-budget-borrowers">
          <span className="mh-budget-borrowers-label">{tr('probeBudget.borrowersLabel')}</span>
          {borrowers.length > 0 ? (
            <ul aria-label={tr('probeBudget.borrowersLabel')}>
              {borrowers.map((borrower, borrowerIndex) => (
                <li key={`${borrower.accountId}:${borrowerIndex}`}>
                  <b>{borrowerName(borrower)}</b>
                  <span>× {countOrDash(borrower.count)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <span className="mh-budget-none">{tr('probeBudget.borrowersNone')}</span>
          )}
        </div>
      </li>
    );
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width="min(760px, 100vw)"
      title={tr('probeBudget.title')}
      rootClassName="mh-budget-drawer"
      destroyOnHidden
    >
      <div className="mh-budget">
        <p className="mh-budget-sub">{tr('probeBudget.subtitle')}</p>
        <p className="mh-budget-meta">
          {view.generatedAt
            ? tr('probeBudget.generatedAt', {
                time: formatDateTime(view.generatedAt, locale, timeZone),
                timeZone,
              })
            : tr('probeBudget.generatedUnknown')}
        </p>

        {!view.known ? (
          <Alert
            type="info"
            showIcon
            message={tr('probeBudget.unknownTitle')}
            description={tr('probeBudget.unknownDesc')}
          />
        ) : (
          <>
            <section className="mh-budget-section" aria-labelledby="mh-budget-accounts-title">
              <div className="mh-budget-section-head">
                <h3 id="mh-budget-accounts-title">{tr('probeBudget.accountsTitle')}</h3>
                {view.accountsKnown ? (
                  <span>{tr('probeBudget.accountsCount', { count: formatNumber(view.accounts.length, locale) })}</span>
                ) : null}
              </div>
              <p className="mh-budget-unit">{tr('probeBudget.perMinutePerHour')}</p>
              {!view.accountsKnown ? (
                <Alert type="warning" showIcon message={tr('probeBudget.accountsUnknown')} />
              ) : view.accounts.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={tr('probeBudget.accountsEmpty')}
                />
              ) : (
                <ul className="mh-budget-accounts">{view.accounts.map(accountCard)}</ul>
              )}
            </section>

            <section className="mh-budget-section" aria-labelledby="mh-budget-suggestions-title">
              <div className="mh-budget-section-head">
                <h3 id="mh-budget-suggestions-title">{tr('probeBudget.suggestionsTitle')}</h3>
                {budget?.suggestions ? (
                  <span>{tr('probeBudget.suggestionsCount', { count: formatNumber(budget.suggestions.length, locale) })}</span>
                ) : null}
              </div>
              {!budget?.suggestions ? (
                <Alert type="warning" showIcon message={tr('probeBudget.suggestionsUnknown')} />
              ) : budget.suggestions.length === 0 ? (
                <p className="mh-budget-none">{tr('probeBudget.suggestionsEmpty')}</p>
              ) : (
                <ul className="mh-budget-suggestions">
                  {budget.suggestions.map((item) => (
                    <li key={item.id}>
                      <b>{item.accountName}</b>
                      <span>
                        {tr(item.kind === 'account_budget_increase' ? 'probeBudget.suggestions.increase' : 'probeBudget.suggestions.decrease', {
                          current: formatNumber(item.currentValue, locale),
                          suggested: formatNumber(item.suggestedValue, locale),
                        })}
                      </span>
                      <em>
                        {tr('probeBudget.suggestions.pressure', {
                          used: formatNumber(item.usedOwnHour, locale),
                          reserved: formatNumber(item.reservedHour, locale),
                          first: formatNumber(item.firstReservedHour, locale),
                          percent: formatNumber(item.pressurePercent, locale),
                        })}
                      </em>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mh-budget-foot">{tr('probeBudget.suggestionsFoot')}</p>
            </section>

            <section className="mh-budget-section" aria-labelledby="mh-budget-entries-title">
              <div className="mh-budget-section-head">
                <h3 id="mh-budget-entries-title">{tr('probeBudget.entriesTitle')}</h3>
                {view.entriesKnown ? (
                  <span>{tr('probeBudget.entriesCount', { count: formatNumber(view.entries.length, locale) })}</span>
                ) : null}
              </div>
              {!view.entriesKnown ? (
                <Alert type="warning" showIcon message={tr('probeBudget.entriesUnknown')} />
              ) : view.entries.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tr('probeBudget.entriesEmpty')} />
              ) : (
                <div className="mh-budget-entries-scroll">
                  <table className="mh-budget-entries" aria-label={tr('probeBudget.entriesTitle')}>
                    <thead>
                      <tr>
                        <th>{tr('probeBudget.entryColumns.at')}</th>
                        <th>{tr('probeBudget.entryColumns.account')}</th>
                        <th>{tr('probeBudget.entryColumns.budgetAccount')}</th>
                        <th>{tr('probeBudget.entryColumns.target')}</th>
                        <th>{tr('probeBudget.entryColumns.workKind')}</th>
                        <th>{tr('probeBudget.entryColumns.state')}</th>
                        <th>{tr('probeBudget.entryColumns.borrowed')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {view.entries.map((entry, index) => {
                        const protocol = textOrDash(entry.protocol);
                        const clientProtocol = textOrDash(entry.clientProtocol);
                        const clientNote =
                          clientProtocol !== DASH && clientProtocol !== protocol
                            ? tr('probeBudget.clientProtocol', { protocol: clientProtocol })
                            : '';
                        return (
                          <tr key={`${typeof entry.id === 'number' ? entry.id : 'entry'}:${index}`}>
                            <td className="is-mono">{formatDateTime(entry.at, locale, timeZone)}</td>
                            <td>{accountLabel(entry.accountId)}</td>
                            <td>{accountLabel(entry.budgetAccountId)}</td>
                            <td>
                              <b>{textOrDash(entry.model)}</b>
                              <small>
                                {protocol}
                                {clientNote ? ` · ${clientNote}` : ''}
                                {' · '}
                                {tr('probeBudget.tokenRef', { id: formatNumber(entry.tokenId, locale) })}
                              </small>
                            </td>
                            <td>{workKindLabel(entry.workKind)}</td>
                            <td>{stateLabel(entry.state)}</td>
                            <td>
                              <Tag color={entry.borrowed === true ? 'blue' : 'default'}>
                                {entry.borrowed === true ? tr('probeBudget.borrowed') : tr('probeBudget.own')}
                              </Tag>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <p className="mh-budget-foot">{tr('probeBudget.footnote')}</p>
          </>
        )}
      </div>
    </Drawer>
  );
}

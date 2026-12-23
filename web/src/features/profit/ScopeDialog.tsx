import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightOutlined, CheckOutlined, CloseOutlined, DatabaseOutlined, InfoCircleOutlined,
  ReloadOutlined, SearchOutlined, TeamOutlined,
} from '@ant-design/icons';
import { Alert, Button, Modal, Skeleton } from 'antd';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type {
  ProfitDirectory, ProfitDirectoryAccount, ProfitDirectoryUser, ProfitKeyAccount,
  ProfitLedgerKey, ProfitMarginReport, ProfitRules,
} from '@/api/types';
import { DASH, formatNumber } from '@/lib/format';
import type { MarginMetrics } from './profit-margin';
import { decAdd, decCmp, formatPercentOf, formatUsd, formatUsdDiv, parseDec, ZERO, type Dec } from './profit-decimal';

interface Props {
  open: boolean;
  onClose: () => void;
  draft: ProfitRules;
  onChange: (next: ProfitRules) => void;
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onReset: () => void;
  report: ProfitMarginReport;
  directory: ProfitDirectory | undefined;
  directoryLoading: boolean;
  directoryError: boolean;
  onRetryDirectory: () => void;
  preview: MarginMetrics | null;
}

function sumRevenue(rows: ProfitMarginReport['revenueRows']): Dec | null {
  let sum: Dec = ZERO;
  for (const row of rows) {
    const amount = parseDec(row.amountUsd);
    if (amount === null) return null;
    sum = decAdd(sum, amount);
  }
  return sum;
}

function idCompare(a: string, b: string): number {
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    try {
      const x = BigInt(a);
      const y = BigInt(b);
      return x === y ? 0 : x > y ? 1 : -1;
    } catch {
      return a.localeCompare(b);
    }
  }
  return a.localeCompare(b);
}

function ruleKey(groupId: string, userId: string): string {
  return `${groupId}:${userId}`;
}

type Relation = 'usage' | 'active' | 'live' | 'allowed' | 'none';

interface Candidate {
  user: ProfitDirectoryUser;
  relation: Relation;
  usage?: { requests: number };
  amount: Dec | null;
  requests: number;
  row?: ProfitMarginReport['revenueRows'][number];
}

// FR-BILL-045 / FR-UI-035: 「统计口径」弹窗是盈亏配置的唯一入口。
// 分组和用户来自 Sub2API 全量可用目录；零流量用户也能预置排除规则。
export function ScopeDialog({
  open, onClose, draft, onChange, dirty, saving, onSave, onReset, report,
  directory, directoryLoading, directoryError, onRetryDirectory, preview,
}: Props) {
  const { t, i18n } = useTranslation(['profit', 'common']);
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const [groupPickerOpen, setGroupPickerOpen] = useState(false);
  const [groupQuery, setGroupQuery] = useState('');
  const [exclGroup, setExclGroup] = useState('');
  const [ruleUserOpen, setRuleUserOpen] = useState(false);
  const [userQuery, setUserQuery] = useState('');
  const [userScope, setUserScope] = useState<'all' | 'related'>('all');
  const [chosenUserId, setChosenUserId] = useState('');
  const [mappingKey, setMappingKey] = useState<string | null>(null);
  const [mappingQuery, setMappingQuery] = useState('');
  const [ruleSearch, setRuleSearch] = useState('');
  const [lookupAccounts, setLookupAccounts] = useState<ProfitDirectoryAccount[]>([]);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupMissing, setLookupMissing] = useState('');
  const [lookupError, setLookupError] = useState('');

  const groups = directory?.groups ?? [];
  const users = directory?.users ?? [];
  const baseAccounts = useMemo(() => directory?.accounts ?? [], [directory]);
  // 已保存映射里的历史账号可能不在最近 120 个账号中，仍用报表返回的标签展示名称。
  const savedAccountLabels = useMemo<ProfitDirectoryAccount[]>(() => report.keys.flatMap((key) => key.accounts.map((account) => ({
    id: account.accountId, name: account.accountName, platform: account.platform,
    type: '', status: account.status, deleted: account.deleted,
  }))), [report.keys]);
  const accounts = useMemo(() => {
    const map = new Map<string, ProfitDirectoryAccount>();
    for (const account of [...baseAccounts, ...savedAccountLabels, ...lookupAccounts]) map.set(account.id, account);
    return [...map.values()];
  }, [baseAccounts, savedAccountLabels, lookupAccounts]);

  const rowByAccount = useMemo(() => {
    const map = new Map<string, string>();
    for (const mapping of draft.keyAccounts) map.set(mapping.accountId, mapping.keyId);
    return map;
  }, [draft.keyAccounts]);
  const savedRowByAccount = useMemo(() => {
    const map = new Map<string, string>();
    for (const mapping of report.scope.keyAccounts) map.set(mapping.accountId, mapping.keyId);
    return map;
  }, [report.scope.keyAccounts]);

  const groupUsage = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of report.revenueRows) map.set(row.groupId, (map.get(row.groupId) ?? 0) + Number(row.requests || 0));
    return map;
  }, [report.revenueRows]);

  const activePairs = useMemo(() => new Set(directory?.activeKeyPairs ?? []), [directory]);
  const livePairs = useMemo(() => new Set(directory?.liveKeyPairs ?? []), [directory]);
  const allowedPairs = useMemo(() => new Set(directory?.allowedPairs ?? []), [directory]);
  const usagePairs = useMemo(() => new Map((directory?.usagePairs ?? []).map((row) => [row.key, row])), [directory]);
  const groupById = useMemo(() => new Map(groups.map((group) => [group.id, group])), [groups]);
  const userById = useMemo(() => new Map(users.map((user) => [user.id, user])), [users]);
  const accountById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts]);

  const includedIds = useMemo(() => new Set(draft.groupIds.filter((id) => !draft.excludedGroupIds.includes(id))), [draft.groupIds, draft.excludedGroupIds]);
  const excludedRuleKeys = useMemo(() => new Set(draft.excludedUsers.map((row) => ruleKey(row.groupId, row.userId))), [draft.excludedUsers]);

  const relationOf = (groupId: string, userId: string): { relation: Relation; usage?: { requests: number } } => {
    const key = `${userId}:${groupId}`;
    const usage = usagePairs.get(key);
    if (usage) return { relation: 'usage', usage };
    if (activePairs.has(key)) return { relation: 'active' };
    if (livePairs.has(key)) return { relation: 'live' };
    if (allowedPairs.has(key)) return { relation: 'allowed' };
    return { relation: 'none' };
  };

  // 默认定位到有本站归因收入的分组，其次第一组；不要求用户有流量即可选。
  useEffect(() => {
    if (!open || groups.length === 0) return;
    if (exclGroup && groupById.has(exclGroup)) return;
    const preferred = groups.find((group) => includedIds.has(group.id) && groupUsage.has(group.id))
      ?? groups.find((group) => includedIds.has(group.id))
      ?? groups[0];
    setExclGroup(preferred.id);
  }, [open, groups, groupById, includedIds, groupUsage, exclGroup]);

  const candidates = useMemo<Candidate[]>(() => {
    if (!exclGroup || !directory) return [];
    return users.map((user) => {
      const rel = relationOf(exclGroup, user.id);
      const rows = report.revenueRows.filter((row) => row.groupId === exclGroup && row.userId === user.id);
      return {
        user, relation: rel.relation, usage: rel.usage, amount: rows.length ? sumRevenue(rows) : ZERO,
        requests: rows.reduce((sum, row) => sum + Number(row.requests || 0), 0), row: rows[0],
      };
    }).sort((a, b) => {
      const rank = (value: Relation) => ({ usage: 0, active: 1, live: 2, allowed: 3, none: 4 }[value]);
      const diff = rank(a.relation) - rank(b.relation);
      if (diff !== 0) return diff;
      if (a.amount !== null && b.amount !== null && decCmp(a.amount, b.amount) !== 0) return decCmp(b.amount, a.amount);
      if ((a.amount === null) !== (b.amount === null)) return a.amount === null ? -1 : 1;
      return idCompare(a.user.id, b.user.id);
    });
    // relationOf 仅依赖下方目录集合与分组；刻意由目录、分组、收入行驱动重算。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exclGroup, directory, users, report.revenueRows, usagePairs, activePairs, livePairs, allowedPairs]);

  const chosen = useMemo(() => {
    return candidates.find((item) => item.user.id === chosenUserId) ?? candidates[0];
  }, [candidates, chosenUserId]);
  const chosenKey = chosen ? ruleKey(exclGroup, chosen.user.id) : '';
  const alreadyExcluded = Boolean(chosenKey && excludedRuleKeys.has(chosenKey));
  const relatedCount = candidates.filter((item) => item.relation !== 'none').length;
  const normalizedQuery = userQuery.trim().toLowerCase();
  const shownUsers = candidates.filter((item) => {
    if (userScope === 'related' && item.relation === 'none') return false;
    if (!normalizedQuery) return true;
    const user = item.user;
    return [user.id, user.username, user.email, user.display].join(' ').toLowerCase().includes(normalizedQuery);
  });

  const directoryGroups = useMemo(() => [...groups].sort((a, b) => {
    const ag = groupUsage.has(a.id) ? 0 : 1;
    const bg = groupUsage.has(b.id) ? 0 : 1;
    return ag - bg || idCompare(a.id, b.id);
  }), [groups, groupUsage]);
  const normalizedGroupQuery = groupQuery.trim().toLowerCase();
  const shownGroups = directoryGroups.filter((group) => !normalizedGroupQuery ||
    `${group.name} #${group.id} ${group.platform}`.toLowerCase().includes(normalizedGroupQuery));

  const setGroupIncluded = (groupId: string, include: boolean) => {
    const groupIds = include
      ? (draft.groupIds.includes(groupId) ? draft.groupIds : [...draft.groupIds, groupId])
      : draft.groupIds.filter((id) => id !== groupId);
    const excludedGroupIds = include
      ? draft.excludedGroupIds.filter((id) => id !== groupId)
      : draft.excludedGroupIds.filter((id) => id !== groupId);
    onChange({ ...draft, groupIds, excludedGroupIds });
  };

  const closeGroupPicker = () => {
    setGroupPickerOpen(false);
    setGroupQuery('');
  };

  const addRule = () => {
    if (!chosen || alreadyExcluded) return;
    const key = ruleKey(exclGroup, chosen.user.id);
    const excludedUsers = [...draft.excludedUsers, { groupId: exclGroup, userId: chosen.user.id }];
    onChange({ ...draft, excludedUsers });
    const blocked = new Set([...excludedRuleKeys, key]);
    const next = candidates.find((item) => !blocked.has(ruleKey(exclGroup, item.user.id)));
    setChosenUserId(next ? next.user.id : chosen.user.id);
  };

  const removeRule = (groupId: string, userId: string) => {
    onChange({ ...draft, excludedUsers: draft.excludedUsers.filter((row) => row.groupId !== groupId || row.userId !== userId) });
  };

  const relationLabel = (item: Pick<Candidate, 'relation' | 'usage'>): string => {
    switch (item.relation) {
      case 'usage': return t('scope.relUsage', { count: formatNumber(item.usage?.requests ?? 0, locale) });
      case 'active': return t('scope.relActive');
      case 'live': return t('scope.relLive');
      case 'allowed': return t('scope.relAllowed');
      default: return t('scope.relNone');
    }
  };
  const relationShort = (relation: Relation): string => {
    switch (relation) {
      case 'usage': return t('scope.relUsageShort');
      case 'active': return t('scope.relActiveShort');
      case 'live': return t('scope.relLiveShort');
      case 'allowed': return t('scope.relAllowedShort');
      default: return t('scope.relNoneShort');
    }
  };

  const rules = useMemo(() => [...draft.excludedUsers].reverse().map((row) => {
    const group = groupById.get(row.groupId);
    const user = userById.get(row.userId);
    const key = ruleKey(row.groupId, row.userId);
    const rel = relationOf(row.groupId, row.userId);
    const rows = report.revenueRows.filter((item) => item.groupId === row.groupId && item.userId === row.userId);
    const amount = rows.length ? sumRevenue(rows) : ZERO;
    const off = !includedIds.has(row.groupId);
    return { row, group, user, key, rel, rows, amount, off, requests: rows.reduce((sum, item) => sum + Number(item.requests || 0), 0) };
    // relationOf 依赖的集合均在依赖列表中。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }).filter((item) => !ruleSearch.trim() || [item.row.userId, item.user?.display ?? '', item.user?.username ?? '', item.user?.email ?? '', item.group?.name ?? '', item.row.groupId]
    .join(' ').toLowerCase().includes(ruleSearch.trim().toLowerCase())), [draft.excludedUsers, groupById, userById, report.revenueRows, includedIds, ruleSearch, usagePairs, activePairs, livePairs, allowedPairs]);

  const mappedAccounts = (keyId: string): ProfitLedgerAccountLike[] => draft.keyAccounts.filter((row) => row.keyId === keyId).map((row) => {
    const account = accountById.get(row.accountId);
    return {
      accountId: row.accountId, name: account?.name ?? '', platform: account?.platform ?? '',
      status: account?.status ?? '', deleted: account?.deleted ?? false,
    };
  });
  const globalAccountOwner = (accountId: string): string | undefined => rowByAccount.get(accountId) ?? savedRowByAccount.get(accountId);

  const lookupAccount = async (id: string) => {
    setLookupLoading(true);
    setLookupMissing('');
    setLookupError('');
    try {
      const account = await api.profitAccount(id);
      if (account) setLookupAccounts((previous) => previous.some((item) => item.id === account.id) ? previous : [...previous, account]);
      else setLookupMissing(id);
    } catch {
      setLookupError(id);
    } finally {
      setLookupLoading(false);
    }
  };

  const keyIds = report.keys.map((key) => key.keyId);
  const mappingPanel = mappingKey ? (() => {
    const key = report.keys.find((item) => item.keyId === mappingKey);
    if (!key) return null;
    const query = mappingQuery.trim().toLowerCase();
    const list = accounts.filter((account) => !query ||
      `${account.id} ${account.name} ${account.platform} ${account.status}`.toLowerCase().includes(query))
      .sort((a, b) => idCompare(b.id, a.id));
    const shown = query ? list.slice(0, 80) : list.slice(0, 30);
    const numericQuery = /^\d{1,19}$/.test(query);
    const listed = accounts.some((account) => account.id === query);
    const addMapping = (account: ProfitDirectoryAccount) => {
      if (rowByAccount.has(account.id) || savedRowByAccount.has(account.id)) return;
      onChange({ ...draft, keyAccounts: [...draft.keyAccounts, { keyId: key.keyId, accountId: account.id }] });
      setMappingKey(null);
      setMappingQuery('');
    };
    return (
      <div className="mh-ml-map-panel">
        <div className="mh-ml-map-search">
          <SearchOutlined />
          <input autoFocus type="search" value={mappingQuery} onChange={(event) => { setMappingQuery(event.target.value); setLookupMissing(''); setLookupError(''); }}
            placeholder={t('scope.mappingSearchPlaceholder')} aria-label={t('scope.mappingSearchLabel')} />
          <button type="button" aria-label={t('scope.close')} onClick={() => { setMappingKey(null); setMappingQuery(''); setLookupMissing(''); setLookupError(''); }}><CloseOutlined /></button>
        </div>
        <div className="mh-ml-map-list" role="listbox" aria-label={t('scope.mappingListLabel', { key: key.name })}>
          {shown.map((account) => {
            const owner = globalAccountOwner(account.id);
            const sameKey = owner === key.keyId;
            const otherKey = owner !== undefined && !sameKey;
            return (
              <button type="button" role="option" aria-selected={sameKey} key={account.id} disabled={sameKey || otherKey}
                className={`mh-ml-map-row ${sameKey ? 'is-mapped' : ''}`} onClick={() => addMapping(account)}>
                <span className="mh-ml-map-account"><b>{account.name || `#${account.id}`}</b>
                  <small>#{account.id} · {account.platform || DASH} · {account.status || DASH}{account.deleted ? ` · ${t('scope.accountDeleted')}` : ''}</small></span>
                {sameKey ? <span className="mh-ml-map-action">{t('scope.accountMappedSame')}</span>
                  : otherKey ? <span className="mh-ml-map-action is-other">{t('scope.accountMappedOther', { key: report.keys.find((item) => item.keyId === owner)?.name ?? `#${owner}` })}</span>
                    : <span className="mh-ml-map-action">{t('scope.accountMapAdd')}</span>}
              </button>
            );
          })}
          {shown.length === 0 ? <div className="mh-ml-map-empty">{t('scope.mappingEmpty')}</div> : null}
          {numericQuery && !listed ? (
            <div className="mh-ml-map-lookup">
              <button type="button" disabled={lookupLoading} onClick={() => void lookupAccount(query)}>
                {lookupLoading ? t('scope.mappingLookingUp', { id: query }) : t('scope.mappingLookup', { id: query })}
              </button>
              {lookupMissing === query ? <span>{t('scope.mappingLookupMissing', { id: query })}</span> : null}
              {lookupError === query ? <span>{t('scope.mappingLookupError', { id: query })}</span> : null}
            </div>
          ) : null}
        </div>
        <div className="mh-ml-map-foot">{query ? t('scope.mappingResultCount', { shown: shown.length, total: list.length }) : t('scope.mappingRecent', { shown: shown.length, total: accounts.length })} · {t('scope.mappingSaveHint')}</div>
      </div>
    );
  })() : null;

  const capturedAt = directory?.capturedAt ? directory.capturedAt.slice(0, 16).replace('T', ' ') : DASH;
  const directoryReady = Boolean(directory);
  const previewAny = preview;

  const footer = (
    <div className="mh-ml-dialog-foot">
      <div className="mh-ml-dialog-hint">
        <b>{dirty ? t('scope.dirtyHint') : t('scope.cleanHint')}</b>
        <span>{directoryReady ? t('scope.footerDirectory', { groups: groups.length, users: users.length, count: draft.keyAccounts.length }) : t('scope.footerNoDirectory')}</span>
      </div>
      <div className="mh-ml-dialog-actions">
        <Button icon={<ReloadOutlined />} onClick={onReset} disabled={!dirty || saving}>{t('scope.reset')}</Button>
        <Button type="primary" icon={<CheckOutlined />} loading={saving} disabled={!dirty} onClick={onSave}>{t('scope.save')}</Button>
      </div>
    </div>
  );

  return (
    <Modal open={open} onCancel={onClose} width={960} centered className="mh-ml-dialog" title={(
      <div className="mh-ml-dialog-title">
        <small>{t('scope.subtitle')}</small>
        <b>{t('scope.title')}</b>
      </div>
    )} footer={footer} styles={{ body: { padding: 0 } }}>
      <div className="mh-ml-dialog-body">
        <div className="mh-ml-dialog-note"><InfoCircleOutlined /><span>{t('scope.topNote')}</span></div>
        {directoryLoading ? <div className="mh-ml-dialog-state"><Skeleton active paragraph={{ rows: 4 }} /></div> : null}
        {!directoryLoading && directoryError ? (
          <Alert type="warning" showIcon message={t('scope.directoryError')} description={t('scope.directoryErrorHelp')}
            action={<Button size="small" onClick={onRetryDirectory}>{t('state.retry')}</Button>} />
        ) : null}
        {directoryReady ? (
          <div className="mh-ml-dialog-captured"><DatabaseOutlined /><span>{t('scope.directoryCaptured', { groups: groups.length, users: users.length, at: capturedAt })}</span></div>
        ) : null}

        <section className="mh-ml-scope-sec">
          <div className="mh-ml-sec-head">
            <h3>{t('scope.groupsTitle')}</h3>
            <small>{t('scope.groupsMeta', { selected: includedIds.size, total: groups.length })}</small>
          </div>
          <p className="mh-ml-sec-note">{t('scope.groupsNote')}</p>
          <div className="mh-ml-selected-groups">
            {includedIds.size === 0 ? <div className="mh-ml-empty-inline">{t('scope.groupsEmpty')}</div> : null}
            {[...includedIds].map((id) => {
              const group = groupById.get(id);
              const hasTraffic = groupUsage.has(id);
              return (
                <div key={id} className={`mh-ml-sel-group ${hasTraffic ? 'has-traffic' : ''}`}>
                  <span className="mh-ml-sel-check"><CheckOutlined /></span>
                  <span className="mh-ml-sel-main">
                    <span className="mh-ml-sel-name">{group?.name ?? `#${id}`}
                      {group?.deleted ? <em className="is-deleted">{t('scope.groupDeleted')}</em> : null}
                      <em>{hasTraffic ? t('scope.groupHasTraffic') : t('scope.groupNoTraffic')}</em></span>
                    <small>#{id} · {group?.platform || DASH} · {t('scope.groupRate', { rate: group?.rateMultiplier || DASH })}</small>
                  </span>
                  <button type="button" aria-label={t('scope.removeGroup', { name: group?.name ?? id })} title={t('scope.removeGroup', { name: group?.name ?? id })}
                    onClick={() => setGroupIncluded(id, false)}><CloseOutlined /></button>
                </div>
              );
            })}
          </div>
          <button type="button" className="mh-ml-group-add" disabled={!directoryReady} onClick={() => setGroupPickerOpen(true)} aria-haspopup="dialog" aria-expanded={groupPickerOpen}>
            <DatabaseOutlined />
            <span><b>{groupPickerOpen ? t('scope.groupPickerClose') : t('scope.groupPickerOpen')}</b><small>{t('scope.groupPickerSub', { count: groups.length })}</small></span>
          </button>
          {groupPickerOpen && directoryReady ? (
            <Modal
              open
              centered
              width={660}
              footer={null}
              onCancel={closeGroupPicker}
              className="mh-ml-group-modal"
              title={(
                <div className="mh-ml-gm-title">
                  <span className="mh-ml-gm-title-icon"><DatabaseOutlined /></span>
                  <span><b>{t('scope.groupPickerOpen')}</b><small>{t('scope.groupsMeta', { selected: includedIds.size, total: groups.length })}</small></span>
                </div>
              )}
            >
              <div className="mh-ml-gm-body">
                <div className="mh-ml-gm-search"><SearchOutlined />
                  <input autoFocus type="search" value={groupQuery} onChange={(event) => setGroupQuery(event.target.value)} placeholder={t('scope.groupSearchPlaceholder')} aria-label={t('scope.groupSearchLabel')} />
                  <span>{shownGroups.length} / {groups.length}</span>
                </div>
                <div className="mh-ml-gm-list" role="listbox" aria-multiselectable="true" aria-label={t('scope.groupListLabel')}>
                  {shownGroups.map((group) => {
                    const included = includedIds.has(group.id);
                    const hasTraffic = groupUsage.has(group.id);
                    return (
                      <button type="button" key={group.id} role="option" aria-selected={included} className={`mh-ml-gm-row ${included ? 'is-in' : ''}`}
                        title={included ? t('scope.removeGroup', { name: group.name }) : t('scope.groupAdd')}
                        onClick={() => setGroupIncluded(group.id, !included)}>
                        <span className="mh-ml-gm-check">{included ? <CheckOutlined /> : null}</span>
                        <span className="mh-ml-group-id">#{group.id}</span>
                        <span className="mh-ml-group-main"><b>{group.name}</b><small>{group.platform || DASH} · {t('scope.groupRate', { rate: group.rateMultiplier || DASH })} {hasTraffic ? `· ${t('scope.groupHasTraffic')}` : ''}{group.deleted ? ` · ${t('scope.groupDeleted')}` : ''}</small></span>
                        <span className={`mh-ml-group-action ${included ? 'is-on' : ''}`}>{included ? <><CheckOutlined /> {t('scope.groupIncluded')}</> : t('scope.groupAdd')}</span>
                      </button>
                    );
                  })}
                  {shownGroups.length === 0 ? <div className="mh-ml-map-empty">{t('scope.groupSearchEmpty')}</div> : null}
                </div>
                <div className="mh-ml-gm-foot">
                  <span>{t('scope.groupFoot', { total: groups.length })}</span>
                  <Button type="primary" onClick={closeGroupPicker}>{t('scope.groupPickerDone')}</Button>
                </div>
              </div>
            </Modal>
          ) : null}
        </section>

        <section className="mh-ml-scope-sec">
          <div className="mh-ml-sec-head">
            <h3>{t('scope.usersTitle')}</h3>
            <small>{t('scope.usersMeta', { rules: draft.excludedUsers.length, total: users.length })}</small>
          </div>
          <p className="mh-ml-sec-note">{t('scope.usersNote', { groups: groups.length, users: users.length })}</p>
          <div className="mh-ml-rule-builder">
            <div className="mh-ml-step"><i>1</i><span><b>{t('scope.ruleStepTitle')}</b><small>{t('scope.ruleStepSub')}</small></span></div>
            <div className="mh-ml-rule-row">
              <label className="mh-ml-field mh-ml-field-group">
                <span>{t('scope.groupLabel')} <small>{t('scope.groupLabelMeta', { count: groups.length })}</small></span>
                <select id="mh-ml-excl-group" aria-label={t('scope.groupSelectLabel')} value={exclGroup} disabled={!directoryReady}
                  onChange={(event) => { setExclGroup(event.target.value); setChosenUserId(''); setRuleUserOpen(false); setUserQuery(''); }}>
                  {groups.map((group) => <option key={group.id} value={group.id}>{group.name} · #{group.id} · {group.platform}{group.deleted ? ` · ${t('scope.groupDeleted')}` : ''}</option>)}
                </select>
              </label>
              <div className="mh-ml-field mh-ml-field-user">
                <span>{t('scope.userLabel')} <small>{t('scope.userLabelMeta', { count: users.length })}</small></span>
                <button type="button" className={`mh-ml-user-trigger ${ruleUserOpen ? 'open' : ''}`} disabled={!directoryReady}
                  aria-expanded={ruleUserOpen} aria-label={t('scope.userPickerLabel')} onClick={() => setRuleUserOpen((value) => !value)}>
                  <span><b>{chosen ? chosen.user.display : t('scope.userPlaceholder')}</b><small>{chosen ? `#${chosen.user.id} · ${relationShort(chosen.relation)}` : DASH}</small></span>
                  <span className="mh-ml-user-arrow">▾</span>
                </button>
              </div>
              <button type="button" className="mh-ml-rule-add" disabled={!chosen || alreadyExcluded} onClick={addRule}>
                {alreadyExcluded ? t('scope.alreadyExcluded') : <><CheckOutlined /> {t('scope.addRule')}</>}
              </button>
            </div>
            {ruleUserOpen && directoryReady ? (
              <div className="mh-ml-user-panel">
                <div className="mh-ml-user-head">
                  <div className="mh-ml-user-search"><SearchOutlined /><input type="search" value={userQuery} onChange={(event) => setUserQuery(event.target.value)} placeholder={t('scope.userSearchPlaceholder')} aria-label={t('scope.userSearchLabel')} /></div>
                  <div className="mh-ml-user-scope">
                    <button type="button" className={userScope === 'all' ? 'on' : ''} onClick={() => setUserScope('all')}>{t('scope.scopeAll', { count: users.length })}</button>
                    <button type="button" className={userScope === 'related' ? 'on' : ''} onClick={() => setUserScope('related')}>{t('scope.scopeRelated', { count: relatedCount })}</button>
                  </div>
                  <button type="button" className="mh-ml-icon-btn" aria-label={t('scope.close')} onClick={() => setRuleUserOpen(false)}><CloseOutlined /></button>
                </div>
                <div className="mh-ml-user-list" role="listbox" aria-label={t('scope.userListLabel')}>
                  {shownUsers.map((item) => (
                    <button type="button" key={item.user.id} role="option" aria-selected={item.user.id === chosen?.user.id}
                      className={`mh-ml-user-row ${item.user.id === chosen?.user.id ? 'on' : ''}`} onClick={() => { setChosenUserId(item.user.id); setRuleUserOpen(false); }}>
                      <span className="mh-ml-user-avatar">{(item.user.display || 'U').slice(0, 1).toUpperCase()}</span>
                      <span className="mh-ml-user-main"><b>{item.user.display}</b><small>#{item.user.id}{item.user.username && item.user.username !== item.user.display ? ` · ${item.user.username}` : ''}</small></span>
                      <span className={`mh-ml-rel rel-${item.relation}`}>{relationLabel(item)}</span>
                      <span className="mh-ml-user-amount">{item.amount === null ? '—' : formatUsd(item.amount, 4)}</span>
                    </button>
                  ))}
                  {shownUsers.length === 0 ? <div className="mh-ml-map-empty">{t('scope.userSearchEmpty')}</div> : null}
                </div>
                <div className="mh-ml-user-foot">{t('scope.userFoot', { shown: shownUsers.length, total: userScope === 'related' ? relatedCount : users.length })}</div>
              </div>
            ) : null}
            {chosen ? (
              <div className="mh-ml-picked">
                <span className="mh-ml-picked-label">{t('scope.willExclude')}</span>
                <b>{groups.find((group) => group.id === exclGroup)?.name ?? `#${exclGroup}`}</b>
                <ArrowRightOutlined /><b>{chosen.user.display}</b><span className="mh-ml-picked-id">#{chosen.user.id}</span>
                <span className="mh-ml-picked-amount">−{formatUsd(chosen.amount, 4)}</span>
                <span className="mh-ml-picked-meta"><em className={`mh-ml-rel rel-${chosen.relation}`}>{relationShort(chosen.relation)}</em>
                  {chosen.row ? ` · ${t('scope.previewRequests', { count: formatNumber(chosen.requests, locale) })} · ${t('scope.previewAvg', { amount: formatUsdDiv(chosen.amount, chosen.requests, 6) })}` : ` · ${t('scope.previewZero')}`}</span>
              </div>
            ) : null}
          </div>

          <div className="mh-ml-rule-book">
            <div className="mh-ml-step"><i>2</i><span><b>{t('scope.ruleListTitle')}</b><small>{draft.excludedUsers.length ? t('scope.ruleListMeta', { count: draft.excludedUsers.length, amount: preview?.excludedByUser ? formatUsd(preview.excludedByUser, 4) : '—' }) : t('scope.ruleListEmptyMeta')}</small></span></div>
            {draft.excludedUsers.length > 6 ? <div className="mh-ml-rule-filter"><SearchOutlined /><input type="search" value={ruleSearch} onChange={(event) => setRuleSearch(event.target.value)} placeholder={t('scope.ruleFilterPlaceholder')} /></div> : null}
            <div className="mh-ml-rule-list">
              {rules.length === 0 && draft.excludedUsers.length === 0 ? <div className="mh-ml-rule-empty"><InfoCircleOutlined /><span><b>{t('scope.ruleEmptyTitle')}</b><br />{t('scope.ruleEmptyBody')}</span></div> : null}
              {draft.excludedUsers.length > 0 && rules.length === 0 ? <div className="mh-ml-rule-empty">{t('scope.ruleFilterEmpty')}</div> : null}
              {rules.map((item) => (
                <div className={`mh-ml-rule-item ${item.off ? 'is-muted' : ''}`} key={item.key}>
                  <span className="mh-ml-rule-mark"><TeamOutlined /></span>
                  <span className="mh-ml-rule-main">
                    <span className="mh-ml-rule-title"><b>{item.user?.display ?? `#${item.row.userId}`}</b><span className="mh-ml-rule-uid">#{item.row.userId}</span><span className="mh-ml-rule-in">∈</span><span className="mh-ml-rule-group">{item.group?.name ?? `#${item.row.groupId}`}</span><span className="mh-ml-rule-gid">#{item.row.groupId}</span></span>
                    <span className="mh-ml-rule-sub">{item.rows.length
                      ? <>{t('scope.ruleUsage', { count: formatNumber(item.requests, locale) })}{item.off ? ` · ${t('scope.ruleGroupOff')}` : ` · ${t('scope.ruleGroupOn')}`}</>
                      : <><em className={`mh-ml-rel rel-${item.rel.relation}`}>{relationLabel(item.rel)}</em> · {item.off ? t('scope.ruleOffMuted') : t('scope.rulePreset')}</>}</span>
                  </span>
                  <span className={`mh-ml-rule-amount ${item.amount === null || item.amount.raw === 0n || item.off ? 'is-zero' : ''}`}>{item.amount === null || item.off ? '−$0.0000' : `−${formatUsd(item.amount, 4)}`}</span>
                  <button type="button" className="mh-ml-rule-remove" aria-label={t('scope.removeRule', { user: item.user?.display ?? item.row.userId, group: item.group?.name ?? item.row.groupId })}
                    title={t('scope.removeRuleTitle')} onClick={() => removeRule(item.row.groupId, item.row.userId)}><CloseOutlined /></button>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="mh-ml-scope-sec">
          <div className="mh-ml-sec-head">
            <h3>{t('scope.mappingTitle')}</h3>
            <small>{t('scope.mappingMeta', { mapped: draft.keyAccounts.length })}</small>
          </div>
          <p className="mh-ml-sec-note">{t('scope.mappingNote')}</p>
          <div className="mh-ml-map-keys">
            {report.keys.map((key: ProfitLedgerKey) => {
              const mapped = mappedAccounts(key.keyId);
              const savedCount = report.scope.keyAccounts.filter((row: ProfitKeyAccount) => row.keyId === key.keyId).length;
              return (
                <div className={`mh-ml-map-key ${mappingKey === key.keyId ? 'open' : ''}`} key={key.keyId}>
                  <div className="mh-ml-map-key-head">
                    <span className="mh-ml-map-key-name"><b>{key.name}</b><small>Key #{key.keyId} · {key.enabled ? t('scope.keyEnabled') : t('scope.keyDisabled')}</small></span>
                    <span className="mh-ml-map-chips">
                      {mapped.length === 0 ? <em>{t('scope.keyUnmapped')}</em> : mapped.map((account) => (
                        <span className="mh-ml-map-chip" key={account.accountId}>
                          <span><b>{account.name || `#${account.accountId}`}</b><small>#{account.accountId}{account.deleted ? ` · ${t('scope.accountDeleted')}` : ''}</small></span>
                          <button type="button" aria-label={t('scope.removeMapping', { key: key.name, account: account.accountId })} title={t('scope.removeMappingTitle')}
                            onClick={() => onChange({ ...draft, keyAccounts: draft.keyAccounts.filter((row) => !(row.keyId === key.keyId && row.accountId === account.accountId)) })}><CloseOutlined /></button>
                        </span>
                      ))}
                      <button type="button" className="mh-ml-map-add-key" onClick={() => { setMappingKey(mappingKey === key.keyId ? null : key.keyId); setMappingQuery(''); }}>
                        {mappingKey === key.keyId ? t('scope.mappingClose') : t('scope.mappingAdd')}
                      </button>
                    </span>
                  </div>
                  {savedCount !== mapped.length ? <div className="mh-ml-map-pending">{t('scope.mappingPending')}</div> : null}
                  {mappingKey === key.keyId ? mappingPanel : null}
                </div>
              );
            })}
            {keyIds.length === 0 ? <div className="mh-ml-empty-inline">{t('scope.mappingNoKeys')}</div> : null}
          </div>
        </section>

        <section className="mh-ml-cfg-preview">
          <div><span>{t('scope.previewIncluded')}</span><b className="is-blue">{previewAny ? formatUsd(previewAny.revenue, 4) : '—'}</b></div>
          <div><span>{t('scope.previewExcluded')}</span><b className="is-coral">{previewAny ? formatUsd(previewAny.excluded, 4) : '—'}</b></div>
          <div><span>{t('scope.previewCost')}</span><b>{previewAny ? formatUsd(previewAny.cost, 4) : '—'}</b></div>
          <div><span>{t('scope.previewMargin')}</span><b className={previewAny?.margin?.raw !== undefined && previewAny.margin !== null && previewAny.margin.raw < 0n ? 'is-coral' : 'is-teal'}>{previewAny ? formatUsd(previewAny.margin, 4) : '—'}</b></div>
          <p>{previewAny ? t('scope.previewDetail', {
            group: previewAny.excludedByGroup ? formatUsd(previewAny.excludedByGroup, 4) : '—',
            user: previewAny.excludedByUser ? formatUsd(previewAny.excludedByUser, 4) : '—',
            rules: draft.excludedUsers.length,
            rate: formatPercentOf(previewAny.margin, previewAny.revenue),
          }) : t('scope.previewUnavailable')}</p>
        </section>
      </div>
    </Modal>
  );
}

interface ProfitLedgerAccountLike {
  accountId: string;
  name: string;
  platform: string;
  status: string;
  deleted: boolean;
}

export type { ProfitDirectoryUser };

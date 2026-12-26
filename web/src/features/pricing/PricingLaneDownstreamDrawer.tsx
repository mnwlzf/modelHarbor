import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeftOutlined } from '@ant-design/icons';
import { Button, Drawer, Empty, Input, Pagination, Tag } from 'antd';
import type { PricingDownstreamKey, PricingDownstreamPair, PricingDownstreamReport, PricingUpstream } from '@/api/types';
import { formatNumber, formatRateString } from '@/lib/format';
import { DownstreamDrawerBody } from './PricingDownstream';
import {
  DOWNSTREAM_FILTERS,
  compareDecimalStrings,
  downstreamBillingRateOf,
  filterLaneDownstreamPairs,
  laneDownstreamCounts,
  laneDownstreamEvidence,
  laneDownstreamVerdict,
  paginateItems,
  signedMultiplierX,
  type DownstreamFilter,
} from './pricing-utils';

const PAGE_SIZE = 10;

const FILTER_KEYS: Record<DownstreamFilter, string> = {
  all: 'downstream.filter.all',
  inverted: 'downstream.filter.inverted',
  released: 'downstream.filter.released',
  clear: 'downstream.filter.clear',
  unverified: 'downstream.filter.unverified',
};

type LaneVerdict = ReturnType<typeof laneDownstreamVerdict>;
type ButtonElement = HTMLButtonElement | HTMLAnchorElement;

const VERDICT_KEYS: Record<LaneVerdict, string> = {
  inverted: 'downstream.verdictTag.inverted',
  released: 'downstream.verdictTag.released',
  clear: 'downstream.verdictTag.clear',
  unverified: 'downstream.verdictTag.unverified',
};

const VERDICT_COLORS: Record<LaneVerdict, string> = {
  inverted: 'red',
  released: 'default',
  clear: 'green',
  unverified: 'default',
};

export interface PricingLaneDownstreamDrawerProps {
  open: boolean;
  upstream: PricingUpstream | null;
  pairs: readonly PricingDownstreamPair[];
  data?: PricingDownstreamReport;
  onClose: () => void;
  onOpenMappings: (query: string) => void;
  locale: string;
}

// FR-UI-033：台账行内只留固定高度的下游汇总；所有下游 Key 名称、筛选、分页与逐 Key
// 核对都收进这个按「上游 Key × 本行模型」限定的抽屉。抽屉只读页面已加载的窗口数据，
// 不新增接口，也不改变窗口汇总口径。
export default function PricingLaneDownstreamDrawer({
  open,
  upstream,
  pairs,
  data,
  onClose,
  onOpenMappings,
  locale,
}: PricingLaneDownstreamDrawerProps) {
  const { t } = useTranslation(['pricing', 'common']);
  const [filter, setFilter] = useState<DownstreamFilter>('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [detailPairId, setDetailPairId] = useState<string | null>(null);
  const backRef = useRef<ButtonElement | null>(null);
  const detailButtonRefs = useRef(new Map<string, ButtonElement | null>());
  const lastDetailPairRef = useRef<string | null>(null);

  const model = upstream?.model ?? '';
  const counts = useMemo(() => laneDownstreamCounts(pairs, model), [pairs, model]);
  const filtered = useMemo(
    () => filterLaneDownstreamPairs(pairs, model, filter, query),
    [pairs, model, filter, query],
  );
  const pageState = paginateItems(filtered, page, PAGE_SIZE);
  const detailPair = detailPairId ? pairs.find((pair) => pair.id === detailPairId) ?? null : null;
  const keyById = useMemo(() => {
    const map = new Map<number, PricingDownstreamKey>();
    for (const key of data?.keys ?? []) map.set(key.id, key);
    return map;
  }, [data]);

  // FR-FE-007：进入明细时焦点落到「返回」；返回列表时回到刚才触发的「查看核对」。
  useEffect(() => {
    if (detailPairId) {
      backRef.current?.focus();
      return;
    }
    const last = lastDetailPairRef.current;
    if (last) {
      lastDetailPairRef.current = null;
      detailButtonRefs.current.get(last)?.focus();
    }
  }, [detailPairId]);

  const goToMappings = () => {
    if (!upstream) return;
    onClose();
    onOpenMappings(`${upstream.tokenId} ${upstream.model}`);
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={detailPair ? 'min(840px, 96vw)' : 'min(640px, 96vw)'}
      rootClassName="mh-px-drawer"
      title={
        upstream ? (
          detailPair && data ? (
            <div className="mh-px-drawer-title">
              <h3>
                {t('downstream.drawer.title', {
                  site: detailPair.upstream.siteName,
                  token: detailPair.upstream.tokenName,
                  downstream: detailPair.downstream.name,
                })}
              </h3>
              <p>
                {t('downstream.drawer.subtitle', {
                  tokenId: detailPair.upstreamTokenId,
                  keyId: detailPair.downstreamKeyId,
                  start: data.window.start,
                  end: data.window.end,
                })}
              </p>
            </div>
          ) : (
            <div className="mh-px-drawer-title">
              <h3>{t('laneDownstream.drawer.title')}</h3>
              <p>
                {t('laneDownstream.drawer.subtitle', {
                  site: upstream.siteName,
                  account: upstream.accountName,
                  token: upstream.tokenName,
                  model: upstream.model,
                })}
              </p>
            </div>
          )
        ) : null
      }
    >
      {!upstream ? null : detailPair && data ? (
        <>
          <div className="mh-px-ld-detailbar">
            <Button
              ref={backRef}
              type="link"
              size="small"
              icon={<ArrowLeftOutlined />}
              className="mh-px-ld-back"
              onClick={() => setDetailPairId(null)}
            >
              {t('laneDownstream.drawer.back')}
            </Button>
          </div>
          <DownstreamDrawerBody
            pair={detailPair}
            keyInfo={keyById.get(detailPair.downstreamKeyId) ?? null}
            data={data}
            locale={locale}
          />
        </>
      ) : (
        <div className="mh-px-ld-body">
          <p className="mh-px-ld-intro">
            {t('laneDownstream.drawer.summary', { total: formatNumber(pairs.length, locale) })}
          </p>
          <div className="mh-px-ld-tools">
            <div className="mh-px-chips" role="group" aria-label={t('laneDownstream.drawer.filterLabel')}>
              {DOWNSTREAM_FILTERS.map((key) => (
                <button
                  key={key}
                  type="button"
                  className={`mh-px-chip${filter === key ? ' is-active' : ''}`}
                  aria-pressed={filter === key}
                  onClick={() => {
                    setFilter(key);
                    setPage(1);
                  }}
                >
                  <span>{t(FILTER_KEYS[key])}</span>
                  <span className="mh-px-chip-count">{formatNumber(counts[key], locale)}</span>
                </button>
              ))}
            </div>
            <Input
              size="small"
              allowClear
              type="search"
              className="mh-px-ld-search"
              value={query}
              placeholder={t('laneDownstream.drawer.searchPlaceholder')}
              aria-label={t('laneDownstream.drawer.searchAria')}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(1);
              }}
            />
          </div>

          {pageState.items.length === 0 ? (
            <Empty
              className="mh-px-ld-empty"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t(pairs.length > 0 ? 'laneDownstream.drawer.empty' : 'laneDownstream.drawer.emptyNone')}
            />
          ) : (
            <ul className="mh-px-ld-list">
              {pageState.items.map((pair) => {
                const verdict = laneDownstreamVerdict(pair, model);
                const evidence = laneDownstreamEvidence(pair, model);
                const billingRate = downstreamBillingRateOf(pair);
                const negativeHeadroom = evidence.headroom !== null && compareDecimalStrings(evidence.headroom, '0') < 0;
                // FR-BILL-050：已释放/观察中是中性提示，不沿用倒挂的危险色。
                const danger = verdict === 'inverted';
                const hasCap = pair.downstream.maxRate !== null && pair.downstream.maxRate !== undefined;
                return (
                  <li key={pair.id} className={`mh-px-ld-item${verdict === 'inverted' ? ' is-danger' : ''}`}>
                    <div className="mh-px-ld-itemhead">
                      <div className="mh-px-ld-name">
                        <strong title={pair.downstream.name}>{pair.downstream.name}</strong>
                        <span>
                          {hasCap
                            ? t('laneDownstream.drawer.cap', { rate: formatRateString(pair.downstream.maxRate, locale) })
                            : t('laneDownstream.drawer.noCap')}
                          {' · '}
                          {t('laneDownstream.drawer.billing', { rate: formatRateString(billingRate, locale) })}
                        </span>
                      </div>
                      <Tag className="mh-px-tag" color={VERDICT_COLORS[verdict]}>
                        {t(VERDICT_KEYS[verdict])}
                      </Tag>
                      {(pair.blockedModels ?? []).includes(model) ? (
                        <Tag className="mh-px-tag" color="warning">{t('downstream.blockedTag')}</Tag>
                      ) : null}
                    </div>
                    <div className="mh-px-ld-itemfoot">
                      <span className="mh-px-ld-evidence">
                        {evidence.comparableClasses > 0
                          ? t('laneDownstream.drawer.evidence', {
                              count: formatNumber(evidence.comparableClasses, locale),
                            })
                          : t('laneDownstream.drawer.noEvidence')}
                      </span>
                      {evidence.headroom !== null ? (
                        <span className={`mh-px-ld-headroom${negativeHeadroom && danger ? ' is-danger' : ''}`}>
                          {t('laneDownstream.drawer.headroom', {
                            value: signedMultiplierX(evidence.headroom, locale),
                          })}
                        </span>
                      ) : null}
                      <Button
                        type="link"
                        size="small"
                        className="mh-px-ld-detail-btn"
                        aria-label={t('laneDownstream.drawer.viewDetailAria', { name: pair.downstream.name })}
                        ref={(node) => {
                          detailButtonRefs.current.set(pair.id, node);
                        }}
                        onClick={() => {
                          lastDetailPairRef.current = pair.id;
                          setDetailPairId(pair.id);
                        }}
                      >
                        {t('laneDownstream.drawer.viewDetail')}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {filtered.length > 0 ? (
            <div className="mh-px-pager mh-px-ld-pager">
              <span>
                {t('laneDownstream.drawer.pageSummary', {
                  start: formatNumber(pageState.start, locale),
                  end: formatNumber(pageState.end, locale),
                  total: formatNumber(filtered.length, locale),
                })}
              </span>
              {pageState.pageCount > 1 ? (
                <nav aria-label={t('laneDownstream.drawer.pageAria')}>
                  <Pagination
                    size="small"
                    current={pageState.page}
                    pageSize={PAGE_SIZE}
                    total={filtered.length}
                    showSizeChanger={false}
                    onChange={setPage}
                  />
                </nav>
              ) : null}
            </div>
          ) : null}

          <div className="mh-px-ld-foot">
            <Button type="link" size="small" className="mh-px-ld-mapping-link" onClick={goToMappings}>
              {t('laneDownstream.drawer.viewMappings')}
            </Button>
          </div>
        </div>
      )}
    </Drawer>
  );
}

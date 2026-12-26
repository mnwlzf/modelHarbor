import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Alert, App, Button, Empty, Select, Spin } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { api } from '@/api/endpoints';
import { useRuntime } from '@/app/runtime';
import { buildCanvasModel } from '@/features/probe-canvas/canvas-model';
import type { CanvasModel } from '@/features/probe-canvas/canvas-contract';
import { ModelPipelineCanvas } from '@/features/probe-canvas/ModelPipelineCanvas';
import { MultiFlowCanvas } from '@/features/probe-canvas/MultiFlowCanvas';
import { errorText } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { ProbeParamsDrawer } from './ProbeParamsDrawer';
import { ProcessTabs } from './ProcessTabs';
import './ProbeCanvasPage.css';

// FR-UI-042 / FR-UI-044: "模型探测 · 流程画布" and "模型全流程" are views of the
// same read-only snapshot as the causal ledger (FR-UI-030). The page reads
// GET /admin/probe-flow/ledger plus key-sources with the ledger's query keys, derives the
// canvas view model through `buildCanvasModel`, and filters only the visible flows before
// handing them to MultiFlowCanvas (account canvas) or ModelPipelineCanvas (real-time
// model pipeline). The page owns tabs, the site/account filter bar, parameter drawer,
// header, snapshot and the loading / error / empty states; it never writes to production.

/** FR-UI-044: the model pipeline needs fresher snapshots than the 30s canvas view. */
export const MODEL_PIPELINE_POLL_MS = 5_000;

export interface ProbeCanvasPageProps {
  /** 'account' = site/account canvas (FR-UI-042); 'model' = real-time model pipeline (FR-UI-044). */
  view?: 'account' | 'model';
}

export default function ProbeCanvasPage({ view = 'account' }: ProbeCanvasPageProps) {
  const { t, i18n: translator } = useTranslation('probeWorkspace');
  const isModelView = view === 'model';
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { timeZone } = useRuntime();
  const rawLocale = translator.resolvedLanguage ?? translator.language ?? 'zh-CN';
  const locale = rawLocale === 'pseudo' ? 'zh-CN' : rawLocale;
  const [refreshing, setRefreshing] = useState(false);
  const [siteFilter, setSiteFilter] = useState<string[]>([]);
  const [accountFilter, setAccountFilter] = useState<string[]>([]);
  const [paramsOpen, setParamsOpen] = useState(false);

  // Same query keys as the ledger so both tabs share one cached snapshot.
  const ledgerQuery = useQuery({
    queryKey: ['probe-flow-ledger'],
    queryFn: api.probeFlowLedger,
    refetchInterval: isModelView ? MODEL_PIPELINE_POLL_MS : 30_000,
  });
  const keySourcesQuery = useQuery({
    queryKey: ['key-sources'],
    queryFn: api.keySources,
  });

  const model = useMemo<CanvasModel | null>(() => {
    if (!ledgerQuery.data || !keySourcesQuery.data) return null;
    // The snapshot instant and business time zone drive every due/expired judgment and
    // the item `when` labels; the page clock never substitutes for the data time.
    return buildCanvasModel(ledgerQuery.data, keySourcesQuery.data, { timeZone, locale });
  }, [ledgerQuery.data, keySourcesQuery.data, timeZone, locale]);
  const allFlows = useMemo(() => model?.flows ?? [], [model]);
  const allModelFlows = useMemo(
    () => allFlows.flatMap((flow) => flow.modelFlows ?? []),
    [allFlows],
  );
  const siteOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const flow of allFlows) seen.set(String(flow.siteId), flow.siteName);
    return [...seen.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [allFlows]);
  const accountOptions = useMemo(
    () =>
      allFlows
        .filter((flow) => siteFilter.length === 0 || siteFilter.includes(String(flow.siteId)))
        .map((flow) => ({
          value: flow.id,
          label: `${flow.siteName} / ${flow.accountName}`,
        }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [allFlows, siteFilter],
  );
  const visibleAccountFlows = useMemo(
    () =>
      allFlows.filter(
        (flow) =>
          (siteFilter.length === 0 || siteFilter.includes(String(flow.siteId))) &&
          (accountFilter.length === 0 || accountFilter.includes(flow.id)),
      ),
    [allFlows, siteFilter, accountFilter],
  );
  const visibleModelFlows = useMemo(
    () =>
      allModelFlows.filter(
        (flow) =>
          (siteFilter.length === 0 || siteFilter.includes(String(flow.siteId))) &&
          (accountFilter.length === 0 || accountFilter.includes(`${flow.siteId}:${flow.accountId}`)),
      ),
    [allModelFlows, siteFilter, accountFilter],
  );
  const visibleFlows = visibleAccountFlows;
  const filteredModel = useMemo<CanvasModel | null>(
    () => (model ? { ...model, flows: visibleFlows } : null),
    [model, visibleFlows],
  );
  const changeSites = (values: string[]) => {
    setSiteFilter(values);
    const allowed = new Set(
      allFlows
        .filter((flow) => values.length === 0 || values.includes(String(flow.siteId)))
        .map((flow) => flow.id),
    );
    setAccountFilter((current) => current.filter((id) => allowed.has(id)));
  };
  const clearFilters = () => {
    setSiteFilter([]);
    setAccountFilter([]);
  };
  const snapshotText = ledgerQuery.data
    ? formatDateTime(ledgerQuery.data.generatedAt, locale, timeZone)
    : '';

  const loading = ledgerQuery.isLoading || keySourcesQuery.isLoading;
  const fatalError = !model
    ? ledgerQuery.isError
      ? ledgerQuery.error
      : keySourcesQuery.isError
        ? keySourcesQuery.error
        : null
    : null;
  const datasetEmpty =
    model !== null &&
    (model.total === 0 ||
      model.nodes.length === 0 ||
      (isModelView && allModelFlows.length === 0));

  const retry = async () => {
    await Promise.all([ledgerQuery.refetch(), keySourcesQuery.refetch()]);
  };

  const refresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['probe-flow-ledger'] }, { throwOnError: true }),
        queryClient.invalidateQueries({ queryKey: ['key-sources'] }, { throwOnError: true }),
      ]);
      message.success(t('canvas.refreshed'));
    } catch (error) {
      message.error(t('canvas.refreshFailed', { message: errorText(error) }));
    } finally {
      setRefreshing(false);
    }
  };

  const header = (
    <header className="mh-probe-canvas-head">
      <div className="mh-probe-canvas-head-main">
        <div className="mh-probe-canvas-title-row">
          <h1 className="mh-probe-canvas-title">
            {isModelView ? t('canvas.models.title') : t('canvas.title')}
          </h1>
          <span className="mh-probe-canvas-tag">
            {isModelView ? t('canvas.models.tag') : t('canvas.tag')}
          </span>
        </div>
        <p className="mh-probe-canvas-sub">
          {isModelView ? t('canvas.models.subtitle') : t('canvas.subtitle')}
        </p>
      </div>
      <div className="mh-probe-canvas-head-actions">
        {ledgerQuery.data ? (
          <span
            className="mh-probe-canvas-snapshot"
            title={t('canvas.snapshotTitle', { generatedAt: ledgerQuery.data.generatedAt })}
          >
            {t('canvas.snapshot', {
              time: formatDateTime(ledgerQuery.data.generatedAt, locale, timeZone),
              timeZone,
            })}
          </span>
        ) : null}
        <Button size="small" onClick={() => setParamsOpen(true)}>
          {t('params.button')}
        </Button>
        <Button
          size="small"
          icon={<ReloadOutlined />}
          loading={refreshing}
          className="mh-probe-canvas-refresh"
          onClick={() => void refresh()}
        >
          {refreshing ? t('canvas.refreshing') : t('canvas.refresh')}
        </Button>
      </div>
    </header>
  );

  return (
    <div className="mh-probe-canvas-page">
      <ProcessTabs active={isModelView ? 'models' : 'canvas'} />
      {header}

      {loading ? (
        <div className="mh-probe-canvas-state" aria-busy="true">
          <Spin size="large" />
          <p role="status">{t('canvas.loading')}</p>
        </div>
      ) : !model ? (
        <div className="mh-probe-canvas-state">
          <Alert
            type="error"
            showIcon
            message={t('canvas.errorTitle')}
            description={fatalError ? errorText(fatalError) : undefined}
            action={
              <Button size="small" onClick={() => void retry()}>
                {t('canvas.retry')}
              </Button>
            }
          />
        </div>
      ) : datasetEmpty ? (
        <div className="mh-probe-canvas-state">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <div className="mh-probe-canvas-empty-copy">
                <strong>{t('canvas.emptyTitle')}</strong>
                <p>{t('canvas.emptyDescription')}</p>
              </div>
            }
          >
            <Button size="small" onClick={() => void retry()}>
              {t('canvas.emptyAction')}
            </Button>
          </Empty>
        </div>
      ) : (
        <>
          <div
            className="mh-probe-canvas-filters"
            role="group"
            aria-label={t('canvas.filters.aria')}
          >
            <span className="mh-probe-canvas-filter-title">{t('canvas.filters.title')}</span>
            <label className="mh-probe-canvas-filter-field">
              <span>{t('canvas.filters.siteLabel')}</span>
              <Select
                mode="multiple"
                allowClear
                showSearch
                size="small"
                optionFilterProp="label"
                maxTagCount="responsive"
                placeholder={t('canvas.filters.sitePlaceholder')}
                value={siteFilter}
                options={siteOptions}
                onChange={(values) => changeSites(values as string[])}
                popupMatchSelectWidth={false}
                aria-label={t('canvas.filters.siteLabel')}
              />
            </label>
            <label className="mh-probe-canvas-filter-field is-account">
              <span>{t('canvas.filters.accountLabel')}</span>
              <Select
                mode="multiple"
                allowClear
                showSearch
                size="small"
                optionFilterProp="label"
                maxTagCount="responsive"
                placeholder={t('canvas.filters.accountPlaceholder')}
                value={accountFilter}
                options={accountOptions}
                onChange={(values) => setAccountFilter(values as string[])}
                popupMatchSelectWidth={false}
                aria-label={t('canvas.filters.accountLabel')}
              />
            </label>
            <Button
              size="small"
              onClick={clearFilters}
              disabled={siteFilter.length === 0 && accountFilter.length === 0}
            >
              {t('canvas.filters.clear')}
            </Button>
            <span className="mh-probe-canvas-filter-summary">
              {isModelView
                ? t('canvas.filters.summaryModels', {
                    visible: visibleModelFlows.length,
                    total: allModelFlows.length,
                    accounts: visibleAccountFlows.length,
                  })
                : t('canvas.filters.summary', {
                    visible: visibleAccountFlows.length,
                    total: allFlows.length,
                  })}
            </span>
          </div>
          <div className="mh-probe-canvas-stage">
            {filteredModel ? (
              isModelView ? (
                <ModelPipelineCanvas model={filteredModel} />
              ) : (
                <MultiFlowCanvas model={filteredModel} />
              )
            ) : null}
          </div>
        </>
      )}
      {ledgerQuery.data ? (
        <ProbeParamsDrawer
          open={paramsOpen}
          onClose={() => setParamsOpen(false)}
          ledger={ledgerQuery.data}
          model={model ?? { generatedAt: '', total: 0, nodes: [], itemsFor: {} }}
          snapshotText={snapshotText}
        />
      ) : null}
    </div>
  );
}

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Alert, App, Button, Empty, Spin } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { api } from '@/api/endpoints';
import { useRuntime } from '@/app/runtime';
import { buildCanvasModel } from '@/features/probe-canvas/canvas-model';
import type { CanvasModel } from '@/features/probe-canvas/canvas-contract';
import { ProcessCanvas } from '@/features/probe-canvas/ProcessCanvas';
import { errorText } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { ProcessTabs } from './ProcessTabs';
import './ProbeCanvasPage.css';

// FR-UI-042: "模型探测 · 流程画布" is the flow view of the same read-only snapshot as the
// causal ledger (FR-UI-030). It reads GET /admin/probe-flow/ledger plus key-sources with
// the ledger's query keys, derives the canvas view model through `buildCanvasModel`, and
// hands it to the pure ProcessCanvas. The page owns tabs, header, snapshot and the
// loading / error / empty states; it never writes to production.

export default function ProbeCanvasPage() {
  const { t, i18n: translator } = useTranslation('probeWorkspace');
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { timeZone } = useRuntime();
  const rawLocale = translator.resolvedLanguage ?? translator.language ?? 'zh-CN';
  const locale = rawLocale === 'pseudo' ? 'zh-CN' : rawLocale;
  const [refreshing, setRefreshing] = useState(false);

  // Same query keys as the ledger so both tabs share one cached snapshot.
  const ledgerQuery = useQuery({
    queryKey: ['probe-flow-ledger'],
    queryFn: api.probeFlowLedger,
    refetchInterval: 30_000,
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

  const loading = ledgerQuery.isLoading || keySourcesQuery.isLoading;
  const fatalError = !model
    ? ledgerQuery.isError
      ? ledgerQuery.error
      : keySourcesQuery.isError
        ? keySourcesQuery.error
        : null
    : null;
  const datasetEmpty = model !== null && (model.total === 0 || model.nodes.length === 0);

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
          <h1 className="mh-probe-canvas-title">{t('canvas.title')}</h1>
          <span className="mh-probe-canvas-tag">{t('canvas.tag')}</span>
        </div>
        <p className="mh-probe-canvas-sub">{t('canvas.subtitle')}</p>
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
      <ProcessTabs active="canvas" />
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
        <div className="mh-probe-canvas-stage">
          <ProcessCanvas model={model} />
        </div>
      )}
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { App, Button } from 'antd';
import { ReloadOutlined, SwapOutlined } from '@ant-design/icons';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { KeyModelRow, KeyScopeKey } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { errorText } from '@/lib/errors';
import { KeyRail } from './KeyRail';
import { KeyScopePanel, KeyScopeStandby } from './KeyScopePanel';
import { MappingDrawer, type MappingDrawerIntent } from './MappingDrawer';
import {
  KEY_MODEL_MAPPINGS_QUERY_KEY,
  KEY_RAIL_PAGE_SIZE,
  KEY_SEARCH_DEBOUNCE_MS,
  MODEL_ROWS_PAGE_SIZE,
  ROW_SEARCH_DEBOUNCE_MS,
  displayLocale,
  keyModelMappingInvalidationKeys,
  keyModelRowsQueryKey,
  keyRailQueryKey,
  pageAfterDelete,
  parsePageValue,
} from './model';
import { useDebouncedValue } from './useDebouncedValue';
import './KeyModelMappingsPage.css';

/**
 * FR-POOL-040 / FR-UI-009 / FR-UI-004: per-key model mappings (KeyScope).
 *
 * The page is functional from the first pixel: a compact title + rule strip, then a
 * two-column workspace. The left key rail, the selected key's model rows and the drawer's
 * target directory are all server-paginated and server-searched; none of them slices a
 * fetched page client-side. Selection, both searches and both pages live in the URL so a
 * refresh or a shared link lands on the same key and filters.
 *
 * Every mutation (create / edit / delete) writes immediately through the admin API and
 * invalidates the shared key-model-mapping root plus the downstream key list, so the key
 * rail counts, the rows, the summary and the target preflight refetch together.
 */
export default function KeyModelMappingsPage() {
  const { t, i18n } = useTranslation(['keyModelMappings', 'common']);
  const locale = displayLocale(i18n.language);
  const { timeZone } = useRuntime();
  const { message } = App.useApp();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  // URL state: key selection, key-rail search/page, selected-key row search/page.
  const keyParam = parsePageValue(searchParams.get('key'), 0) || null;
  const keyQ = (searchParams.get('keyQ') ?? '').trim();
  const keyPage = parsePageValue(searchParams.get('keyPage'), 1);
  const rowQ = (searchParams.get('q') ?? '').trim();
  const rowPage = parsePageValue(searchParams.get('page'), 1);

  // Drafts are local so typing stays responsive; they commit to the URL after the debounce
  // (or immediately on Enter / clear). Refs record the last value this page committed so an
  // external URL change (back/forward, clear action) can re-sync the inputs without loops.
  const [keySearchDraft, setKeySearchDraft] = useState(keyQ);
  const [rowSearchDraft, setRowSearchDraft] = useState(rowQ);
  const debouncedKeySearch = useDebouncedValue(keySearchDraft, KEY_SEARCH_DEBOUNCE_MS);
  const debouncedRowSearch = useDebouncedValue(rowSearchDraft, ROW_SEARCH_DEBOUNCE_MS);
  const committedKeyQRef = useRef(keyQ);
  const committedRowQRef = useRef(rowQ);

  const updateParams = useCallback(
    (updates: Record<string, string | number | null | undefined>) => {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          for (const [name, value] of Object.entries(updates)) {
            if (value === null || value === undefined || value === '' || value === 0) {
              next.delete(name);
            } else {
              next.set(name, String(value));
            }
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // ── server state ───────────────────────────────────────────────────────────────────────
  const keysQuery = useQuery({
    queryKey: keyRailQueryKey(keyQ, keyPage),
    queryFn: () =>
      api.keyModelMappingKeys({
        page: keyPage,
        pageSize: KEY_RAIL_PAGE_SIZE,
        q: keyQ || undefined,
      }),
    placeholderData: keepPreviousData,
  });

  const railKeys = keysQuery.data?.items ?? [];
  const railPage = keysQuery.data?.page ?? keyPage;
  const firstKeyId = railKeys[0]?.id ?? null;
  // An explicit ?key= wins (deep links may point at a key on another rail page); otherwise
  // the first card of the current rail page is the selected key.
  const selectedKeyId = keyParam ?? firstKeyId;
  const railSelectedKey = railKeys.find((key) => key.id === selectedKeyId) ?? null;

  const rowsQuery = useQuery({
    queryKey: keyModelRowsQueryKey(selectedKeyId ?? 0, rowQ, rowPage),
    queryFn: () =>
      api.keyModelMappings({
        keyId: selectedKeyId as number,
        page: rowPage,
        pageSize: MODEL_ROWS_PAGE_SIZE,
        q: rowQ || undefined,
      }),
    enabled: selectedKeyId !== null,
    placeholderData: keepPreviousData,
  });

  // A placeholder from the previously selected key must never leak into the new key's
  // context or table; rows are shown only once they belong to the selected key.
  const rowsData =
    rowsQuery.data && selectedKeyId !== null && rowsQuery.data.key.id === selectedKeyId
      ? rowsQuery.data
      : undefined;
  const activeKey: KeyScopeKey | null = rowsData?.key ?? railSelectedKey;
  const rowsLoading =
    selectedKeyId !== null && rowsData === undefined && !rowsQuery.isError;
  const hasKeys = (keysQuery.data?.total ?? 0) > 0;
  const refreshing = keysQuery.isFetching || rowsQuery.isFetching;

  const invalidateMappings = useCallback(
    () =>
      Promise.all(
        keyModelMappingInvalidationKeys().map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      ),
    [queryClient],
  );

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: KEY_MODEL_MAPPINGS_QUERY_KEY });
  };

  // ── mutations ──────────────────────────────────────────────────────────────────────────
  const deleteMutation = useMutation<{ deleted: true; id: number }, unknown, KeyModelRow>({
    mutationFn: (row) => {
      const mappingId = row.mappingId;
      if (mappingId === null) return Promise.reject(new Error('mapping id missing'));
      return api.deleteKeyModelMapping(mappingId);
    },
    onSuccess: (_result, row) => {
      void message.success(t('message.deleted', { source: row.sourceModel }));
      if (rowsData) {
        // Deleting the only row on the last page steps back to the previous page; the
        // server clamps too, but moving the URL keeps the pager and URL in agreement.
        const nextPage = pageAfterDelete(rowsData.page, rowsData.pageSize, rowsData.total);
        if (nextPage !== rowsData.page) {
          updateParams({ page: nextPage > 1 ? nextPage : null });
        }
      }
      void invalidateMappings();
    },
    onError: (deleteError) => {
      void message.error(errorText(deleteError));
    },
  });
  const deletePending = deleteMutation.isPending;
  const deletingId = deletePending ? deleteMutation.variables?.mappingId ?? null : null;

  // ── search / paging handlers (all server-side) ─────────────────────────────────────────
  const resetRowView = () => {
    committedRowQRef.current = '';
    setRowSearchDraft('');
  };

  const selectKey = (key: KeyScopeKey) => {
    if (key.id === selectedKeyId) return;
    resetRowView();
    updateParams({ key: key.id, q: null, page: null });
  };

  const changeKeyPage = (next: number) => {
    // A new rail page selects its first key, so clear the explicit selection and row view.
    resetRowView();
    updateParams({
      keyPage: next > 1 ? next : null,
      key: null,
      q: null,
      page: null,
    });
  };

  const submitKeySearch = () => {
    const next = keySearchDraft.trim();
    if (next === committedKeyQRef.current) return;
    committedKeyQRef.current = next;
    resetRowView();
    updateParams({ keyQ: next || null, keyPage: null, key: null, q: null, page: null });
  };

  const clearKeySearch = () => {
    committedKeyQRef.current = '';
    resetRowView();
    setKeySearchDraft('');
    updateParams({ keyQ: null, keyPage: null, key: null, q: null, page: null });
  };

  const submitRowSearch = () => {
    const next = rowSearchDraft.trim();
    if (next === committedRowQRef.current) return;
    committedRowQRef.current = next;
    updateParams({ q: next || null, page: null });
  };

  const clearRowSearch = () => {
    committedRowQRef.current = '';
    setRowSearchDraft('');
    updateParams({ q: null, page: null });
  };

  const changeRowPage = (next: number) => {
    updateParams({ page: next > 1 ? next : null });
  };

  const selectFirstKey = () => {
    resetRowView();
    updateParams({ key: null, q: null, page: null });
  };

  // Keep local drafts in sync when the URL changes from outside this page's own commits
  // (browser back/forward, clear action). Own commits already match the refs and are skipped.
  useEffect(() => {
    if (committedKeyQRef.current === keyQ) return;
    committedKeyQRef.current = keyQ;
    setKeySearchDraft(keyQ);
  }, [keyQ]);

  useEffect(() => {
    if (committedRowQRef.current === rowQ) return;
    committedRowQRef.current = rowQ;
    setRowSearchDraft(rowQ);
  }, [rowQ]);

  // Debounced search commits. A key-rail search resets the rail to page 1 and selects the
  // first matching key; a row search resets the row page to 1 and keeps the selected key.
  useEffect(() => {
    const next = debouncedKeySearch.trim();
    if (next === committedKeyQRef.current) return;
    committedKeyQRef.current = next;
    resetRowView();
    updateParams({ keyQ: next || null, keyPage: null, key: null, q: null, page: null });
  }, [debouncedKeySearch, updateParams]);

  useEffect(() => {
    const next = debouncedRowSearch.trim();
    if (next === committedRowQRef.current) return;
    committedRowQRef.current = next;
    updateParams({ q: next || null, page: null });
  }, [debouncedRowSearch, updateParams]);

  // ── drawer intent ──────────────────────────────────────────────────────────────────────
  const [drawer, setDrawer] = useState<MappingDrawerIntent | null>(null);
  const drawerTokenRef = useRef(0);

  const openCreate = (initialSource = '') => {
    drawerTokenRef.current += 1;
    setDrawer({ kind: 'create', initialSource, token: drawerTokenRef.current });
  };

  const openEdit = (row: KeyModelRow) => {
    if (row.mappingId === null) return;
    drawerTokenRef.current += 1;
    setDrawer({ kind: 'edit', row, token: drawerTokenRef.current });
  };

  const closeDrawer = () => setDrawer(null);

  const handleSaved = (kind: 'create' | 'edit') => {
    setDrawer(null);
    if (kind === 'create') {
      // Show the new row on the first unfiltered page instead of leaving the operator on a
      // search/page that may not contain it; edits keep the current view.
      resetRowView();
      updateParams({ q: null, page: null });
    }
    void invalidateMappings();
  };

  // ── render ─────────────────────────────────────────────────────────────────────────────
  let main: ReactNode;
  if (selectedKeyId === null) {
    if (keysQuery.isError && !keysQuery.data) {
      main = (
        <KeyScopeStandby
          view="error"
          error={keysQuery.error}
          retrying={keysQuery.isFetching}
          onRetry={() => void keysQuery.refetch()}
        />
      );
    } else if (!keysQuery.data) {
      main = <KeyScopeStandby view="loading" />;
    } else if (keysQuery.data.total === 0 && !keyQ) {
      main = <KeyScopeStandby view="noKeys" onGoKeys={() => navigate('/keys')} />;
    } else if (keyQ) {
      main = <KeyScopeStandby view="noMatch" onClearSearch={clearKeySearch} />;
    } else {
      main = <KeyScopeStandby view="loading" />;
    }
  } else {
    main = (
      <KeyScopePanel
        activeKey={activeKey}
        rows={rowsData}
        loading={rowsLoading}
        fetching={rowsQuery.isFetching}
        error={rowsQuery.isError ? rowsQuery.error : null}
        hasKeys={hasKeys}
        locale={locale}
        timeZone={timeZone}
        searchDraft={rowSearchDraft}
        committedSearch={rowQ}
        deletingId={deletingId}
        deletePending={deletePending}
        onSearchChange={setRowSearchDraft}
        onSearchSubmit={submitRowSearch}
        onClearSearch={clearRowSearch}
        onPageChange={changeRowPage}
        onRetry={() => void rowsQuery.refetch()}
        onSelectFirst={selectFirstKey}
        onAdd={() => openCreate('')}
        onEdit={openEdit}
        onRewrite={(row) => openCreate(row.sourceModel)}
        onDelete={(row) => deleteMutation.mutate(row)}
      />
    );
  }

  return (
    <div className="mh-dp-page mh-kmm-page">
      <section className="mh-dp-filters mh-kmm-top">
        <div className="mh-kmm-top-lead">
          <span className="mh-kmm-top-icon" aria-hidden="true">
            <SwapOutlined />
          </span>
          <h1 className="mh-kmm-top-title">{t('common:nav.keyModelMappings')}</h1>
          <span className="mh-kmm-top-hint">{t('page.hint')}</span>
        </div>
        <Button
          size="small"
          className="mh-kmm-refresh"
          icon={<ReloadOutlined aria-hidden="true" />}
          loading={refreshing}
          onClick={refreshAll}
          aria-label={t('page.refreshAria')}
        >
          {t('page.refresh')}
        </Button>
      </section>

      <div className="mh-kmm-layout">
        <KeyRail
          data={keysQuery.data}
          loading={keysQuery.isPending}
          fetching={keysQuery.isFetching}
          error={keysQuery.isError ? keysQuery.error : null}
          locale={locale}
          query={keyQ}
          searchDraft={keySearchDraft}
          onSearchChange={setKeySearchDraft}
          onSearchSubmit={submitKeySearch}
          onClearSearch={clearKeySearch}
          selectedKeyId={selectedKeyId}
          onSelect={selectKey}
          page={railPage}
          onPageChange={changeKeyPage}
          onRetry={() => void keysQuery.refetch()}
          onGoKeys={() => navigate('/keys')}
        />
        {main}
      </div>

      {drawer && activeKey ? (
        <MappingDrawer
          key={drawer.token}
          intent={drawer}
          keyInfo={activeKey}
          onClose={closeDrawer}
          onSaved={handleSaved}
        />
      ) : null}
    </div>
  );
}

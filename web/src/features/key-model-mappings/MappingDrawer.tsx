import { useEffect, useState } from 'react';
import {
  Alert,
  App,
  Button,
  Drawer,
  Empty,
  Flex,
  Form,
  Input,
  Radio,
  Skeleton,
  Spin,
  Tag,
} from 'antd';
import {
  ArrowRightOutlined,
  CheckCircleFilled,
  InfoCircleOutlined,
  KeyOutlined,
  LeftOutlined,
  RightOutlined,
  SearchOutlined,
  SwapOutlined,
  WarningFilled,
} from '@ant-design/icons';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type {
  KeyModelMapping,
  KeyModelRow,
  KeyModelTargetOption,
  KeyScopeKey,
} from '@/api/types';
import { errorText, requestIdOf } from '@/lib/errors';
import { formatNumber } from '@/lib/format';
import { useDebouncedValue } from './useDebouncedValue';
import {
  MAX_MODEL_NAME_RUNES,
  TARGET_OPTIONS_PAGE_SIZE,
  TARGET_SEARCH_DEBOUNCE_MS,
  canAttemptSave,
  displayLocale,
  isSelfMapping,
  isTargetPicked,
  keyStateOf,
  modelMappingPayload,
  normalizeModelName,
  selectedTargetFromOption,
  selectedTargetFromRow,
  sourceNameIssue,
  targetOptionsQueryKey,
  targetSelectable,
  type ModelMappingPayload,
  type SelectedTarget,
} from './model';
import { KeyStateText, TargetFacts, TargetReason, targetReasonLabel } from './parts';

export type MappingDrawerIntent =
  | { kind: 'create'; initialSource: string; token: number }
  | { kind: 'edit'; row: KeyModelRow; token: number };

interface MappingDrawerProps {
  intent: MappingDrawerIntent;
  /** The key selected in the workspace; the drawer never edits another key's rules. */
  keyInfo: KeyScopeKey;
  onClose: () => void;
  onSaved: (kind: 'create' | 'edit') => void;
}

interface SourceFormValues {
  sourceModel: string;
}

/**
 * FR-POOL-040: create/edit one mapping for the selected key.
 *
 * - Source: exact request name; the helper explains trim/lowercase, no wildcard/regex.
 * - Target: server-paginated `/targets` directory with its own search + pager. Ineligible
 *   routes stay visible but disabled with the localized reason from `reasonCode`.
 * - The chosen target is pinned even when it is not on the visible page/search.
 * - Save is disabled until the source has text and an eligible target is selected; shape
 *   errors surface through the Form, server errors (duplicate, denied source, unavailable
 *   target) are shown inline in the footer and never close the drawer.
 */
export function MappingDrawer({ intent, keyInfo, onClose, onSaved }: MappingDrawerProps) {
  const { t, i18n } = useTranslation(['keyModelMappings', 'common']);
  const locale = displayLocale(i18n.language);
  const { message } = App.useApp();
  const navigate = useNavigate();
  const editing = intent.kind === 'edit';
  const editRow = intent.kind === 'edit' ? intent.row : null;
  const initialSource = intent.kind === 'edit' ? intent.row.sourceModel : intent.initialSource;
  const keyId = keyInfo.id;

  const [form] = Form.useForm<SourceFormValues>();
  const sourceDraft = Form.useWatch('sourceModel', form) ?? '';
  const [selectedTarget, setSelectedTarget] = useState<SelectedTarget | null>(() =>
    editRow ? selectedTargetFromRow(editRow) : null,
  );
  const [targetQuery, setTargetQuery] = useState('');
  const [targetPage, setTargetPage] = useState(1);
  const debouncedTargetQuery = useDebouncedValue(targetQuery.trim(), TARGET_SEARCH_DEBOUNCE_MS);

  const saveMutation = useMutation<KeyModelMapping, unknown, ModelMappingPayload>({
    mutationFn: (payload) => {
      if (editing) {
        const mappingId = editRow?.mappingId ?? null;
        if (mappingId === null) return Promise.reject(new Error('mapping id missing'));
        return api.updateKeyModelMapping(mappingId, payload);
      }
      return api.createKeyModelMapping({ keyId, ...payload });
    },
    onSuccess: () => {
      void message.success(editing ? t('drawer.updateSuccess') : t('drawer.createSuccess'));
      onSaved(editing ? 'edit' : 'create');
    },
  });
  const saving = saveMutation.isPending;

  // The target picker is server-paginated. Query edits reset the pager immediately (and the
  // settled query/key change below is a second guard), so page 2 of the old search is never
  // requested for a new search.
  useEffect(() => {
    setTargetPage(1);
  }, [debouncedTargetQuery, keyId]);

  const targetsQuery = useQuery({
    queryKey: targetOptionsQueryKey(keyId, debouncedTargetQuery, targetPage),
    queryFn: () =>
      api.keyModelMappingTargets({
        keyId,
        page: targetPage,
        pageSize: TARGET_OPTIONS_PAGE_SIZE,
        q: debouncedTargetQuery || undefined,
      }),
    placeholderData: keepPreviousData,
  });
  const targetsData = targetsQuery.data;
  const options = targetsData?.items ?? [];
  const targetsPage = targetsData?.page ?? targetPage;
  const targetsPages = targetsData?.totalPages ?? 1;
  const targetsFetching = targetsQuery.isFetching;

  const normalizedSource = normalizeModelName(sourceDraft);
  const selfMapping = isSelfMapping(sourceDraft, selectedTarget?.name);
  const canAttempt = canAttemptSave(sourceDraft, selectedTarget, saving);
  const selectedVisible =
    selectedTarget !== null && options.some((option) => isTargetPicked(selectedTarget, option));
  const showPinnedHint =
    selectedTarget?.eligible === true &&
    targetsData !== undefined &&
    !targetsFetching &&
    !selectedVisible;
  const keyDisabled = keyStateOf(keyInfo) !== 'enabled';

  const handleClose = () => {
    if (saving) return;
    onClose();
  };

  const validateSource = async (_rule: unknown, value: string | undefined) => {
    const issue = sourceNameIssue(value);
    if (issue === 'blank') throw new Error(t('drawer.sourceRequired'));
    if (issue === 'tooLong') throw new Error(t('drawer.sourceTooLong', { max: MAX_MODEL_NAME_RUNES }));
    if (issue === 'wildcard') throw new Error(t('drawer.sourceWildcard'));
    if (issue === 'control') throw new Error(t('drawer.sourceControl'));
    if (isSelfMapping(value, selectedTarget?.name)) throw new Error(t('drawer.sourceSelf'));
  };

  const handleFinish = (values: SourceFormValues) => {
    if (!selectedTarget || saving) return;
    saveMutation.mutate(modelMappingPayload(values.sourceModel ?? '', selectedTarget.name));
  };

  const selectTarget = (option: KeyModelTargetOption) => {
    if (!targetSelectable(option) || saving) return;
    setSelectedTarget(selectedTargetFromOption(option));
    saveMutation.reset();
  };

  const changeTargetQuery = (value: string) => {
    setTargetQuery(value);
    setTargetPage(1);
    saveMutation.reset();
  };

  const clearTargetQuery = () => {
    setTargetQuery('');
    setTargetPage(1);
  };

  const saveError = saveMutation.isError ? saveMutation.error : null;
  const requestId = saveError ? requestIdOf(saveError) : null;

  const renderTargets = () => {
    if (!targetsData) {
      if (targetsQuery.isError) {
        return (
          <Alert
            type="error"
            showIcon
            message={t('drawer.targetErrorTitle')}
            description={errorText(targetsQuery.error)}
            action={
              <Button
                size="small"
                loading={targetsFetching}
                onClick={() => void targetsQuery.refetch()}
              >
                {t('common:action.retry')}
              </Button>
            }
          />
        );
      }
      return (
        <div
          className="mh-kmm-target-loading"
          role="status"
          aria-label={t('drawer.targetLoading')}
          aria-busy="true"
        >
          <span className="mh-kmm-target-loading-text">
            <Spin size="small" />
            {t('drawer.targetLoading')}
          </span>
          <Skeleton active title={false} paragraph={{ rows: 5 }} />
        </div>
      );
    }

    if (targetsData.items.length === 0) {
      if (debouncedTargetQuery) {
        return (
          <Empty
            className="mh-kmm-target-empty"
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <span className="mh-kmm-empty-text">
                <b>{t('drawer.targetNoMatchTitle')}</b>
                <span>{t('drawer.targetNoMatchDescription')}</span>
              </span>
            }
          >
            <Button size="small" onClick={clearTargetQuery}>
              {t('common:action.clearFilters')}
            </Button>
          </Empty>
        );
      }
      return (
        <Empty
          className="mh-kmm-target-empty"
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <span className="mh-kmm-empty-text">
              <b>{t('drawer.targetEmptyTitle')}</b>
              <span>{t('drawer.targetEmptyDescription')}</span>
            </span>
          }
        >
          <Button
            size="small"
            onClick={() => {
              onClose();
              navigate('/runtime/probe');
            }}
          >
            {t('drawer.targetEmptyAction')}
          </Button>
        </Empty>
      );
    }

    return (
      <>
        {targetsQuery.isError ? (
          <Alert
            type="warning"
            showIcon
            message={t('drawer.targetErrorTitle')}
            description={errorText(targetsQuery.error)}
            action={
              <Button
                size="small"
                loading={targetsFetching}
                onClick={() => void targetsQuery.refetch()}
              >
                {t('common:action.retry')}
              </Button>
            }
          />
        ) : null}
        <Radio.Group
          className={`mh-kmm-target-list${targetsFetching ? ' is-fetching' : ''}`}
          value={selectedTarget?.routeId ?? undefined}
          onChange={(event) => {
            const option = options.find((item) => item.routeId === event.target.value);
            if (option) selectTarget(option);
          }}
          disabled={saving}
          aria-label={t('drawer.targetLabel')}
          aria-busy={targetsFetching}
        >
          {targetsData.items.map((option) => (
            <Radio
              key={option.routeId}
              value={option.routeId}
              disabled={!targetSelectable(option)}
              className={`mh-kmm-target-option${option.eligible ? '' : ' is-ineligible'}`}
            >
              <span className="mh-kmm-target-body">
                <span className="mh-kmm-target-head">
                  <span className="mh-kmm-target-name" title={option.name}>
                    {option.name}
                  </span>
                  <span className="mh-kmm-route-id">#{option.routeId}</span>
                  <Tag
                    bordered={false}
                    className={`mh-kmm-target-tag${option.eligible ? ' is-ok' : ' is-off'}`}
                  >
                    {option.eligible ? t('target.selectable') : t('target.unavailable')}
                  </Tag>
                </span>
                {option.eligible ? null : (
                  <span className="mh-kmm-target-reason">
                    <WarningFilled aria-hidden="true" />
                    <TargetReason code={option.reasonCode} />
                  </span>
                )}
                <TargetFacts info={option} locale={locale} showReason={false} />
              </span>
            </Radio>
          ))}
        </Radio.Group>
        <div className="mh-kmm-target-pager">
          <span className="mh-kmm-pager-info">
            {t('drawer.targetCount', { total: formatNumber(targetsData.total, locale) })}
            {' · '}
            {t('drawer.targetPage', {
              page: formatNumber(targetsPage, locale),
              pages: formatNumber(targetsPages, locale),
            })}
          </span>
          <div className="mh-kmm-pager-actions">
            <Button
              size="small"
              icon={<LeftOutlined aria-hidden="true" />}
              aria-label={t('pager.prev')}
              disabled={saving || targetsFetching || targetsPage <= 1}
              onClick={() => setTargetPage(Math.max(1, targetsPage - 1))}
            >
              {t('pager.prev')}
            </Button>
            <Button
              size="small"
              aria-label={t('pager.next')}
              disabled={saving || targetsFetching || targetsPage >= targetsPages}
              onClick={() => setTargetPage(targetsPage + 1)}
            >
              {t('pager.next')}
              <RightOutlined aria-hidden="true" />
            </Button>
          </div>
        </div>
      </>
    );
  };

  const targetUnavailableReason = selectedTarget
    ? targetReasonLabel(selectedTarget.reasonCode, t('target.fallback'))
    : '';

  return (
    <Drawer
      open
      onClose={handleClose}
      width="min(560px, 100vw)"
      title={editing ? t('drawer.editTitle') : t('drawer.createTitle')}
      rootClassName="mh-kmm-drawer"
      classNames={{ body: 'mh-kmm-drawer-body', footer: 'mh-kmm-drawer-footer' }}
      closable={!saving}
      maskClosable={!saving}
      keyboard={!saving}
      footer={
        <div className="mh-kmm-drawer-foot">
          {saveError ? (
            <Alert
              className="mh-kmm-save-error"
              type="error"
              showIcon
              message={t('drawer.saveFailed')}
              description={
                <span className="mh-kmm-save-error-text">
                  <span>{errorText(saveError)}</span>
                  {requestId ? (
                    <span className="mh-kmm-request-id">
                      {t('common:api.requestId')}: {requestId}
                    </span>
                  ) : null}
                </span>
              }
            />
          ) : null}
          <Flex justify="end" gap="small" wrap>
            <Button onClick={handleClose} disabled={saving}>
              {t('common:action.cancel')}
            </Button>
            <Button
              type="primary"
              loading={saving}
              disabled={!canAttempt}
              onClick={() => form.submit()}
            >
              {t('drawer.save')}
            </Button>
          </Flex>
        </div>
      }
    >
      <Form<SourceFormValues>
        form={form}
        layout="vertical"
        className="mh-kmm-drawer-form"
        initialValues={{ sourceModel: initialSource }}
        onFinish={handleFinish}
        onValuesChange={() => saveMutation.reset()}
        scrollToFirstError={{ focus: true }}
        disabled={saving}
      >
        <div className="mh-kmm-drawer-key mh-kmm-key-context">
          <span className="mh-kmm-context-icon" aria-hidden="true">
            <KeyOutlined />
          </span>
          <div className="mh-kmm-drawer-key-text">
            <div className="mh-kmm-drawer-key-title">
              <strong title={keyInfo.name}>{keyInfo.name}</strong>
              <Tag bordered={false} className="mh-kmm-only-tag">
                {t('drawer.contextLabel')}
              </Tag>
            </div>
            <div className="mh-kmm-drawer-key-meta">
              {keyInfo.prefix ? (
                <code className="mh-kmm-prefix" title={keyInfo.prefix}>
                  {`${keyInfo.prefix}…`}
                </code>
              ) : null}
              <span>#{keyInfo.id}</span>
              <KeyStateText keyInfo={keyInfo} />
            </div>
          </div>
        </div>

        {keyDisabled ? (
          <Alert
            className="mh-kmm-drawer-alert"
            type="warning"
            showIcon
            message={t('drawer.keyDisabledHint')}
          />
        ) : null}

        <Form.Item
          className="mh-kmm-source-item"
          label={t('drawer.sourceLabel')}
          name="sourceModel"
          required
          validateFirst
          rules={[{ validator: validateSource }]}
          extra={
            <span className="mh-kmm-field-extra">
              <span>{t('drawer.sourceHelp')}</span>
              {editing ? <span>{t('drawer.sourceRenameHelp')}</span> : null}
              {normalizedSource && normalizedSource !== sourceDraft ? (
                <span className="mh-kmm-normalized">
                  {t('drawer.sourceNormalized', { name: normalizedSource })}
                </span>
              ) : null}
            </span>
          }
        >
          <Input
            autoComplete="off"
            spellCheck={false}
            placeholder={t('drawer.sourcePlaceholder')}
            disabled={saving}
          />
        </Form.Item>

        {selfMapping ? (
          <div className="mh-kmm-inline-error" role="alert">
            <WarningFilled aria-hidden="true" />
            {t('drawer.sourceSelf')}
          </div>
        ) : null}

        <div className="mh-kmm-field">
          <label className="mh-kmm-field-label" htmlFor="mh-kmm-target-search">
            {t('drawer.targetLabel')}
          </label>
          <p className="mh-kmm-field-help">{t('drawer.targetHelp')}</p>
          <Input
            id="mh-kmm-target-search"
            className="mh-kmm-target-search"
            prefix={<SearchOutlined aria-hidden="true" />}
            allowClear
            value={targetQuery}
            onChange={(event) => changeTargetQuery(event.target.value)}
            placeholder={t('drawer.targetSearchPlaceholder')}
            aria-label={t('drawer.targetSearchAria')}
            autoComplete="off"
            spellCheck={false}
            disabled={saving}
          />

          {selectedTarget ? (
            <div
              className={`mh-kmm-selected${selectedTarget.eligible ? '' : ' is-invalid'}`}
              aria-live="polite"
            >
              <div className="mh-kmm-selected-head">
                {selectedTarget.eligible ? (
                  <CheckCircleFilled className="mh-kmm-ok" aria-hidden="true" />
                ) : (
                  <WarningFilled className="mh-kmm-warn" aria-hidden="true" />
                )}
                <span className="mh-kmm-selected-name">
                  {t('drawer.targetSelected', { name: selectedTarget.name })}
                </span>
                {selectedTarget.routeId !== null ? (
                  <span className="mh-kmm-route-id">#{selectedTarget.routeId}</span>
                ) : null}
                <Tag
                  bordered={false}
                  className={`mh-kmm-target-tag${selectedTarget.eligible ? ' is-ok' : ' is-off'}`}
                >
                  {selectedTarget.eligible ? t('target.selectable') : t('target.unavailable')}
                </Tag>
              </div>
              <TargetFacts info={selectedTarget} locale={locale} showReason={false} />
              {selectedTarget.eligible ? null : (
                <span className="mh-kmm-inline-error" role="alert">
                  <WarningFilled aria-hidden="true" />
                  {t('drawer.targetUnavailableSelected', { reason: targetUnavailableReason })}
                </span>
              )}
              {showPinnedHint ? (
                <span className="mh-kmm-pinned-hint">{t('drawer.pinnedHint')}</span>
              ) : null}
            </div>
          ) : (
            <div className="mh-kmm-target-required">{t('drawer.targetRequired')}</div>
          )}

          {renderTargets()}
        </div>

        <div className="mh-kmm-preview">
          <div className="mh-kmm-preview-title">
            <SwapOutlined aria-hidden="true" />
            {t('drawer.previewTitle')}
          </div>
          <div className="mh-kmm-preview-chain">
            <code className={`mh-kmm-preview-source${normalizedSource ? '' : ' is-empty'}`}>
              {normalizedSource || '—'}
            </code>
            <ArrowRightOutlined aria-hidden="true" />
            <span className="mh-kmm-preview-key">{t('drawer.contextLabel')}</span>
            <ArrowRightOutlined aria-hidden="true" />
            <code className={`mh-kmm-preview-target${selectedTarget ? '' : ' is-empty'}`}>
              {selectedTarget ? normalizeModelName(selectedTarget.name) : t('drawer.previewNoTarget')}
            </code>
          </div>
          <div className="mh-kmm-preview-hint">
            <InfoCircleOutlined aria-hidden="true" />
            {t('drawer.previewHint')}
          </div>
        </div>
      </Form>
    </Drawer>
  );
}

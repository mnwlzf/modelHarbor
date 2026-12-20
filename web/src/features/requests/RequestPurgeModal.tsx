import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  App,
  Button,
  DatePicker,
  Input,
  Modal,
  Segmented,
  Skeleton,
} from 'antd';
import { DeleteOutlined, InfoCircleOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { api } from '@/api/endpoints';
import type { RequestPurgeResult } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { errorText } from '@/lib/errors';
import { DASH, formatNumber } from '@/lib/format';
import {
  DEFAULT_PURGE_CUTOFF_PRESET,
  PURGE_CONFIRM_PHRASE,
  isPurgeConfirmPhrase,
  resolvePurgeBefore,
  type PurgeCutoffPreset,
} from './purge-cutoff';

// FR-UI-028 / FR-UX-005: request-log cleanup is irreversible, so the modal shows a
// read-only preview, explicit retained categories, and requires the exact phrase.
// Billing and reconciliation rows are never deleted by this operation.

interface RequestPurgeModalProps {
  open: boolean;
  onClose: () => void;
  onPurged: (result: RequestPurgeResult) => void;
}

export default function RequestPurgeModal({ open, onClose, onPurged }: RequestPurgeModalProps) {
  const { t, i18n } = useTranslation(['traffic', 'common']);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const { timeZone } = useRuntime();
  const { message } = App.useApp();
  const queryClient = useQueryClient();

  const [preset, setPreset] = useState<PurgeCutoffPreset>(DEFAULT_PURGE_CUTOFF_PRESET);
  const [anchor, setAnchor] = useState(() => Date.now());
  const [customDate, setCustomDate] = useState<Dayjs | null>(null);
  const [confirmText, setConfirmText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPreset(DEFAULT_PURGE_CUTOFF_PRESET);
    setAnchor(Date.now());
    setCustomDate(null);
    setConfirmText('');
    setSubmitting(false);
    setSubmitError(null);
  }, [open]);

  const customKey = customDate ? customDate.format('YYYY-MM-DD') : undefined;
  const resolved = useMemo(
    () => resolvePurgeBefore(preset, anchor, timeZone, customKey),
    [preset, anchor, timeZone, customKey],
  );
  const before = resolved.valid ? resolved.before : undefined;
  const previewKey = resolved.valid ? (before ?? 'all') : 'invalid';
  const input = useMemo(() => (before ? { before } : {}), [before]);

  const previewQuery = useQuery({
    queryKey: ['requests', 'purge-preview', previewKey],
    queryFn: () => api.requestPurgePreview(input),
    enabled: open && resolved.valid,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const preview = previewQuery.data;
  const eligible = preview?.eligibleRequests ?? 0;
  const phraseMatches = isPurgeConfirmPhrase(confirmText);
  const canExecute = Boolean(
    open &&
      resolved.valid &&
      preview &&
      eligible > 0 &&
      phraseMatches &&
      !submitting &&
      !previewQuery.isFetching,
  );

  const scopeOptions: Array<{ value: PurgeCutoffPreset; label: string }> = [
    { value: '1h', label: t('requests.purge.scope.1h') },
    { value: '24h', label: t('requests.purge.scope.24h') },
    { value: '7d', label: t('requests.purge.scope.7d') },
    { value: 'all', label: t('requests.purge.scope.all') },
    { value: 'custom', label: t('requests.purge.scope.custom') },
  ];

  const changePreset = (value: PurgeCutoffPreset) => {
    setPreset(value);
    setAnchor(Date.now());
    if (value === 'custom' && !customDate) setCustomDate(dayjs().subtract(1, 'day'));
    setConfirmText('');
    setSubmitError(null);
  };

  const changeCustomDate = (value: Dayjs | null) => {
    setCustomDate(value);
    setAnchor(Date.now());
    setConfirmText('');
    setSubmitError(null);
  };

  const execute = async () => {
    if (!canExecute || !resolved.valid || !preview || eligible === 0) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await api.purgeRequests({
        ...(before ? { before } : {}),
        confirm: PURGE_CONFIRM_PHRASE,
      });
      await queryClient.invalidateQueries({ queryKey: ['requests'] });
      message.success(
        t('requests.purge.success', {
          requests: formatNumber(result.deletedRequests, locale),
          attempts: formatNumber(result.deletedAttempts, locale),
        }),
      );
      onPurged(result);
      onClose();
    } catch (error) {
      setSubmitError(errorText(error));
    } finally {
      setSubmitting(false);
    }
  };

  const countText = (value: number | undefined) =>
    value === undefined ? DASH : formatNumber(value, locale);
  const retainRows: Array<{ key: string; label: string; value: number | undefined }> = [
    { key: 'running', label: t('requests.purge.retainRunning'), value: preview?.runningRequests },
    { key: 'recent', label: t('requests.purge.retainRecent'), value: preview?.recentRequests },
    { key: 'unseeded', label: t('requests.purge.retainUnseeded'), value: preview?.unseededRequests },
  ];

  return (
    <Modal
      open={open}
      width={620}
      centered
      destroyOnHidden
      maskClosable={false}
      keyboard={!submitting}
      closable={!submitting}
      title={
        <span className="mh-purge-title">
          <DeleteOutlined aria-hidden="true" />
          {t('requests.purge.title')}
        </span>
      }
      onCancel={onClose}
      footer={[
        <Button key="cancel" onClick={onClose} disabled={submitting}>
          {t('common:action.cancel')}
        </Button>,
        <Button
          key="execute"
          danger
          type="primary"
          icon={<DeleteOutlined />}
          loading={submitting}
          disabled={!canExecute}
          onClick={() => void execute()}
        >
          {t('requests.purge.confirmButton')}
        </Button>,
      ]}
    >
      <div className="mh-purge-body">
        <Alert
          type="warning"
          showIcon
          message={t('requests.purge.irreversible')}
          description={t('requests.purge.description')}
        />

        <div className="mh-purge-scope">
          <span className="mh-purge-scope-label">{t('requests.purge.scopeLabel')}</span>
          <Segmented<PurgeCutoffPreset>
            size="small"
            value={preset}
            options={scopeOptions}
            onChange={(value) => changePreset(value)}
          />
        </div>

        {preset === 'all' && <div className="mh-purge-hint">{t('requests.purge.allHint')}</div>}

        {preset === 'custom' && (
          <div className="mh-purge-custom">
            <label className="mh-purge-scope-label" htmlFor="mh-log-purge-date">
              {t('requests.purge.customLabel', { timeZone })}
            </label>
            <DatePicker
              id="mh-log-purge-date"
              size="small"
              value={customDate}
              format="YYYY-MM-DD"
              placeholder={t('requests.purge.customPlaceholder')}
              allowClear={false}
              disabledDate={(current) => Boolean(current && current.isAfter(dayjs(), 'day'))}
              onChange={(value) => changeCustomDate(value)}
            />
            <div className="mh-purge-hint">
              {t('requests.purge.customHint', { timeZone })}
            </div>
          </div>
        )}

        {!resolved.valid ? (
          <Alert type="warning" showIcon message={t('requests.purge.customMissing')} />
        ) : previewQuery.isPending ? (
          <div className="mh-purge-preview" aria-busy="true">
            <div className="mh-purge-hint">{t('requests.purge.previewLoading')}</div>
            <Skeleton active paragraph={{ rows: 4 }} title={false} />
          </div>
        ) : previewQuery.isError ? (
          <Alert
            type="error"
            showIcon
            message={t('requests.purge.previewError')}
            description={errorText(previewQuery.error)}
            action={
              <Button
                size="small"
                loading={previewQuery.isFetching}
                onClick={() => void previewQuery.refetch()}
              >
                {t('common:action.retry')}
              </Button>
            }
          />
        ) : preview ? (
          <div className="mh-purge-preview">
            <div className="mh-purge-summary">
              <div className={`mh-purge-card is-delete${eligible === 0 ? ' is-empty' : ''}`}>
                <div className="mh-purge-card-label">{t('requests.purge.deleteTitle')}</div>
                <div className="mh-purge-delete-count">
                  <span className="mh-purge-big">{countText(preview.eligibleRequests)}</span>
                  <span className="mh-purge-sub">
                    {t('requests.purge.deleteRequestsUnit')}
                  </span>
                </div>
                <div className="mh-purge-sub">
                  {t('requests.purge.deleteAttempts', {
                    count: countText(preview.eligibleAttempts),
                  })}
                </div>
              </div>
              <div className="mh-purge-card">
                <div className="mh-purge-card-label">{t('requests.purge.retainTitle')}</div>
                <div className="mh-purge-retain-list">
                  {retainRows.map((row) => (
                    <div
                      key={row.key}
                      className={`mh-purge-retain-row${row.value === 0 ? ' is-zero' : ''}`}
                    >
                      <span>{row.label}</span>
                      <b>{countText(row.value)}</b>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="mh-purge-total">
              <span>{t('requests.purge.checkedTotal', { count: countText(preview.totalRequests) })}</span>
              <span>{t('requests.purge.previewReadonly')}</span>
            </div>

            {eligible === 0 && <Alert type="info" showIcon message={t('requests.purge.none')} />}

            <div className="mh-purge-notes">
              {preview.retainedBillingRequests > 0 && (
                <div className="mh-purge-note">
                  <SafetyCertificateOutlined aria-hidden="true" />
                  <span>
                    {t('requests.purge.billingNote', {
                      count: countText(preview.retainedBillingRequests),
                    })}
                  </span>
                </div>
              )}
              {preview.carriedCommitmentRequests > 0 && (
                <div className="mh-purge-note">
                  <InfoCircleOutlined aria-hidden="true" />
                  <span>
                    {t('requests.purge.commitNote', {
                      count: countText(preview.carriedCommitmentRequests),
                      micro: countText(preview.carriedCommitmentMicro),
                    })}
                  </span>
                </div>
              )}
              <div className="mh-purge-note is-neutral">
                <InfoCircleOutlined aria-hidden="true" />
                <span>{t('requests.purge.statsNote')}</span>
              </div>
            </div>
          </div>
        ) : null}

        <div className="mh-purge-confirm">
          <label className="mh-purge-confirm-label" htmlFor="mh-log-purge-confirm">
            {t('requests.purge.confirmLabel')}
          </label>
          <div className="mh-purge-confirm-hint">
            {t('requests.purge.confirmHint', { phrase: PURGE_CONFIRM_PHRASE })}
          </div>
          <Input
            id="mh-log-purge-confirm"
            value={confirmText}
            autoComplete="off"
            spellCheck={false}
            placeholder={t('requests.purge.confirmPlaceholder')}
            onChange={(event) => {
              setConfirmText(event.target.value);
              setSubmitError(null);
            }}
            onPressEnter={() => {
              if (canExecute) void execute();
            }}
          />
        </div>

        {submitError && (
          <Alert
            type="error"
            showIcon
            message={t('requests.purge.failed')}
            description={submitError}
          />
        )}

      </div>
    </Modal>
  );
}

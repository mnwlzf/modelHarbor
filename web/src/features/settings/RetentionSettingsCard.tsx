import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Empty, Flex, Form, InputNumber, Skeleton } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { RetentionSettings } from '@/api/types';
import { errorText } from '@/lib/errors';
import { SettingsErrorAlert } from './SettingsErrorAlert';
import {
  SettingsField,
  SettingsSaveDock,
  SettingsSection,
  useSettingsDirty,
  useSettingsDirtyReporter,
} from './SettingsUi';

const RETENTION_QUERY_KEY = ['settings', 'retention'] as const;

interface RetentionDraft {
  requestLogRetentionDays: number | null;
}

function normalizeRetentionDraft(values: Partial<RetentionDraft>): RetentionDraft {
  return {
    requestLogRetentionDays:
      typeof values.requestLogRetentionDays === 'number' ? values.requestLogRetentionDays : null,
  };
}

// NFR-REL-009 / FR-UI-028: default 30 days, editable without restart. Only the
// detailed request/attempt rows are pruned; billing facts are never part of this.
export function RetentionSettingsPanel() {
  const { t } = useTranslation(['settings', 'common']);
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<RetentionDraft>();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [draft, setDraft] = useState<RetentionDraft | undefined>(undefined);
  const lastSavedRef = useRef<string | null>(null);

  const retentionQuery = useQuery({
    queryKey: RETENTION_QUERY_KEY,
    queryFn: api.retentionSettings,
  });

  const saved = useMemo(
    () => (retentionQuery.data ? normalizeRetentionDraft(retentionQuery.data) : undefined),
    [retentionQuery.data],
  );

  // Reset only when the saved baseline really changes; a same-value background refetch
  // keeps the operator's unsaved draft intact.
  useEffect(() => {
    if (!saved) return;
    const signature = JSON.stringify(saved);
    if (lastSavedRef.current === signature) return;
    lastSavedRef.current = signature;
    form.setFieldsValue(saved);
    setDraft(saved);
  }, [form, saved]);

  const dirty = useSettingsDirty(saved, draft);
  useSettingsDirtyReporter('retention', dirty);

  const save = useMutation<RetentionSettings, unknown, RetentionSettings>({
    mutationFn: (input) => api.updateRetentionSettings(input),
    onSuccess: (data) => {
      const next = normalizeRetentionDraft(data);
      setSaveError(null);
      lastSavedRef.current = JSON.stringify(next);
      form.setFieldsValue(next);
      setDraft(next);
      queryClient.setQueryData(RETENTION_QUERY_KEY, data);
      void message.success(t('retention.saveSuccess'));
      void queryClient.invalidateQueries({ queryKey: RETENTION_QUERY_KEY });
    },
    onError: (error) => {
      setSaveError(errorText(error));
    },
  });

  const pending = save.isPending;

  const submit = (values: RetentionDraft) => {
    if (values.requestLogRetentionDays === null) return;
    setSaveError(null);
    save.mutate({ requestLogRetentionDays: values.requestLogRetentionDays });
  };

  const resetDraft = () => {
    if (!saved) return;
    setSaveError(null);
    form.setFieldsValue(saved);
    setDraft(saved);
  };

  const title = t('retention.title');
  const description = t('retention.description');

  if (retentionQuery.isLoading) {
    return (
      <SettingsSection title={title} description={description}>
        <Skeleton active paragraph={{ rows: 3 }} />
      </SettingsSection>
    );
  }

  if (retentionQuery.isError && !retentionQuery.data) {
    return (
      <SettingsSection title={title} description={description}>
        <SettingsErrorAlert
          error={retentionQuery.error}
          onRetry={() => void retentionQuery.refetch()}
          retrying={retentionQuery.isFetching}
        />
      </SettingsSection>
    );
  }

  if (!retentionQuery.data || !saved) {
    return (
      <SettingsSection title={title} description={description}>
        <Empty description={t('common:state.emptyTitle')} />
      </SettingsSection>
    );
  }

  return (
    <Form<RetentionDraft>
      form={form}
      layout="vertical"
      initialValues={saved}
      disabled={pending}
      onFinish={submit}
      onValuesChange={() => setDraft(normalizeRetentionDraft(form.getFieldsValue(true)))}
      scrollToFirstError
      style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
    >
      <SettingsSection title={title} description={description}>
        <Flex vertical gap="small">
          <div className="mh-st-field-grid is-cols-1">
            <SettingsField
              id="retention.requestLogRetentionDays"
              label={t('retention.requestLogRetentionDays')}
              name="requestLogRetentionDays"
              help={t('retention.help')}
              rules={[
                { required: true, message: t('common:validation.required') },
                {
                  type: 'integer',
                  min: 1,
                  max: 3650,
                  message: t('common:validation.range', { min: 1, max: 3650 }),
                },
              ]}
            >
              <InputNumber
                min={1}
                max={3650}
                precision={0}
                step={1}
                addonAfter={t('common:unit.days')}
              />
            </SettingsField>
          </div>
          <Alert type="warning" showIcon message={t('retention.irreversible')} />
          <div className="mh-st-note">
            <span>
              <strong>{t('retention.scopeTitle')}</strong> {t('retention.scope')}
            </span>
          </div>
          {saveError ? (
            <Alert
              type="error"
              showIcon
              message={t('retention.saveFailed')}
              description={saveError}
            />
          ) : null}
        </Flex>
      </SettingsSection>
      <SettingsSaveDock scope="retention" dirty={dirty} pending={pending} onReset={resetDraft} />
    </Form>
  );
}

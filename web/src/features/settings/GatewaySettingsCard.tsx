import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Empty, Flex, Form, InputNumber, Select, Skeleton } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { GatewaySettings } from '@/api/types';
import { errorText } from '@/lib/errors';
import { SettingsErrorAlert } from './SettingsErrorAlert';
import {
  SettingsField,
  SettingsSaveDock,
  SettingsSection,
  useSettingsDirty,
  useSettingsDirtyReporter,
} from './SettingsUi';

const GATEWAY_QUERY_KEY = ['settings', 'gateway'] as const;

interface GatewayDraft {
  gatePolicy: string;
  capabilitySoftTtl: number | null;
}

/**
 * Normalize both the saved baseline and the draft to the same fixed key order so the
 * dirty comparison never depends on form registration order or `undefined` vs `null`.
 */
function normalizeGatewayDraft(values: Partial<GatewayDraft>): GatewayDraft {
  return {
    gatePolicy: values.gatePolicy ?? '',
    capabilitySoftTtl: typeof values.capabilitySoftTtl === 'number' ? values.capabilitySoftTtl : null,
  };
}

// FR-UI-020/043: M0 exposes exactly two writable gateway fields; retention env values are not returned.
export function GatewaySettingsPanel() {
  const { t } = useTranslation(['settings', 'common']);
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<GatewayDraft>();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [draft, setDraft] = useState<GatewayDraft | undefined>(undefined);
  const lastSavedRef = useRef<string | null>(null);

  const gatewayQuery = useQuery({
    queryKey: GATEWAY_QUERY_KEY,
    queryFn: api.gatewaySettings,
  });

  const saved = useMemo(
    () => (gatewayQuery.data ? normalizeGatewayDraft(gatewayQuery.data) : undefined),
    [gatewayQuery.data],
  );

  // Reset the form only when the saved baseline really changes; a background refetch
  // returning the same settings must not wipe an unsaved draft.
  useEffect(() => {
    if (!saved) return;
    const signature = JSON.stringify(saved);
    if (lastSavedRef.current === signature) return;
    lastSavedRef.current = signature;
    form.setFieldsValue(saved);
    setDraft(saved);
  }, [form, saved]);

  const dirty = useSettingsDirty(saved, draft);
  useSettingsDirtyReporter('gateway', dirty);

  const save = useMutation<GatewaySettings, unknown, GatewaySettings>({
    mutationFn: (input) => api.updateGatewaySettings(input),
    onSuccess: (data) => {
      const next = normalizeGatewayDraft(data);
      setSaveError(null);
      lastSavedRef.current = JSON.stringify(next);
      form.setFieldsValue(next);
      setDraft(next);
      queryClient.setQueryData(GATEWAY_QUERY_KEY, data);
      void message.success(t('gateway.saveSuccess'));
      void queryClient.invalidateQueries({ queryKey: GATEWAY_QUERY_KEY });
    },
    onError: (error) => {
      // FR-I18N-006: 409/4xx responses are mapped through errorText(), never raw server prose.
      setSaveError(errorText(error));
    },
  });

  const pending = save.isPending;

  const submit = (values: GatewayDraft) => {
    const capabilitySoftTtl = values.capabilitySoftTtl;
    if (capabilitySoftTtl === null) return;
    setSaveError(null);
    save.mutate({ gatePolicy: values.gatePolicy, capabilitySoftTtl });
  };

  const resetDraft = () => {
    if (!saved) return;
    setSaveError(null);
    form.setFieldsValue(saved);
    setDraft(saved);
  };

  const title = t('gateway.title');
  const description = t('gateway.description');

  if (gatewayQuery.isLoading) {
    return (
      <SettingsSection title={title} description={description}>
        <Skeleton active paragraph={{ rows: 4 }} />
      </SettingsSection>
    );
  }

  if (gatewayQuery.isError && !gatewayQuery.data) {
    return (
      <SettingsSection title={title} description={description}>
        <SettingsErrorAlert
          error={gatewayQuery.error}
          onRetry={() => void gatewayQuery.refetch()}
          retrying={gatewayQuery.isFetching}
        />
      </SettingsSection>
    );
  }

  if (!gatewayQuery.data || !saved) {
    return (
      <SettingsSection title={title} description={description}>
        <Empty description={t('common:state.emptyTitle')} />
      </SettingsSection>
    );
  }

  return (
    <Form<GatewayDraft>
      form={form}
      layout="vertical"
      initialValues={saved}
      disabled={pending}
      onFinish={submit}
      onValuesChange={() => setDraft(normalizeGatewayDraft(form.getFieldsValue(true)))}
      scrollToFirstError
      style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
    >
      <SettingsSection title={title} description={description}>
        <Flex vertical gap="small">
          <div className="mh-st-field-grid is-cols-2">
            <SettingsField
              id="gateway.gatePolicy"
              label={t('gateway.gatePolicy')}
              name="gatePolicy"
              rules={[{ required: true, message: t('common:validation.required') }]}
            >
              <Select
                options={[
                  { value: 'balanced', label: t('gateway.gatePolicyBalanced') },
                  { value: 'strict', label: t('gateway.gatePolicyStrict') },
                ]}
              />
            </SettingsField>
            <SettingsField
              id="gateway.capabilitySoftTtl"
              label={t('gateway.capabilitySoftTtl')}
              name="capabilitySoftTtl"
              help={t('gateway.capabilitySoftTtlHelp')}
              rules={[
                { required: true, message: t('common:validation.required') },
                {
                  type: 'integer',
                  min: 60,
                  max: 86400,
                  message: t('common:validation.range', { min: 60, max: 86400 }),
                },
              ]}
            >
              <InputNumber
                min={60}
                max={86400}
                precision={0}
                step={1}
                addonAfter={t('common:unit.seconds')}
              />
            </SettingsField>
          </div>
          {saveError ? (
            <Alert
              type="error"
              showIcon
              message={t('gateway.saveFailed')}
              description={saveError}
            />
          ) : null}
        </Flex>
      </SettingsSection>
      <SettingsSaveDock scope="gateway" dirty={dirty} pending={pending} onReset={resetDraft} />
    </Form>
  );
}

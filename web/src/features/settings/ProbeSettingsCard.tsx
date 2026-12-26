import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  App,
  Button,
  Empty,
  Flex,
  Form,
  InputNumber,
  Skeleton,
  Switch,
} from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { ProbeSettings } from '@/api/types';
import { errorText } from '@/lib/errors';
import { mergeProbeDraft, normalizeProbeSettings } from './probe-simulation';
import { ProbeSimulationPanel } from './ProbeSimulationPanel';
import { SettingsCard } from './SettingsCard';
import { SettingsErrorAlert } from './SettingsErrorAlert';
import './ProbeSettingsCard.css';

export const PROBE_SETTINGS_QUERY_KEY = ['settings', 'probe'] as const;
export const PROBE_LEDGER_QUERY_KEY = ['probe-flow-ledger'] as const;
export const PROBE_KEY_SOURCES_QUERY_KEY = ['key-sources'] as const;

type ProbeFormValues = ProbeSettings;
type NumericProbeField = Exclude<keyof ProbeSettings, 'firstEnabled' | 'activeEnabled'>;

interface NumberFieldSpec {
  name: NumericProbeField;
  label: string;
  help: string;
  unit: string;
  min: number;
  max: number;
}

// FR-POOL-038/039/047 + FR-UI-043: both probe queues are configured here. The
// active queue owns cadence/concurrency/timeout/site rates/validity plus the
// traffic-delay window; the independent first queue keeps its own first* set.
// The right-hand projection is computed from the live ledger snapshot + draft.
export function ProbeSettingsCard() {
  const { t } = useTranslation(['settings', 'common']);
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<ProbeFormValues>();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [draftValues, setDraftValues] = useState<Partial<ProbeSettings>>({});

  const probeQuery = useQuery({
    queryKey: PROBE_SETTINGS_QUERY_KEY,
    queryFn: api.probeSettings,
  });
  // Same cache keys as the canvas / ledger tabs so the projection is based on the
  // one shared read-only snapshot and refreshes on the same cadence.
  const ledgerQuery = useQuery({
    queryKey: PROBE_LEDGER_QUERY_KEY,
    queryFn: api.probeFlowLedger,
    refetchInterval: 30_000,
  });
  const keySourcesQuery = useQuery({
    queryKey: PROBE_KEY_SOURCES_QUERY_KEY,
    queryFn: api.keySources,
  });

  useEffect(() => {
    if (!probeQuery.data) return;
    form.setFieldsValue(probeQuery.data);
    setDraftValues(probeQuery.data);
  }, [form, probeQuery.data]);

  const saved = useMemo(
    () => (probeQuery.data ? normalizeProbeSettings(probeQuery.data) : undefined),
    [probeQuery.data],
  );
  const draft = useMemo(
    () => (saved ? mergeProbeDraft(saved, draftValues) : undefined),
    [saved, draftValues],
  );
  const dirty = Boolean(saved && draft && JSON.stringify(saved) !== JSON.stringify(draft));

  const save = useMutation<ProbeSettings, unknown, ProbeFormValues>({
    mutationFn: (input) => api.updateProbeSettings(input),
    onSuccess: (data) => {
      setSaveError(null);
      form.setFieldsValue(data);
      setDraftValues(data);
      queryClient.setQueryData(PROBE_SETTINGS_QUERY_KEY, data);
      void message.success(t('probe.saveSuccess'));
      void queryClient.invalidateQueries({ queryKey: PROBE_SETTINGS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: PROBE_LEDGER_QUERY_KEY });
    },
    onError: (error) => {
      // FR-I18N-006: 400 invalid_probe_settings is mapped through errorText(), never raw server prose.
      setSaveError(errorText(error));
    },
  });

  const submit = (values: ProbeFormValues) => {
    setSaveError(null);
    save.mutate(values);
  };

  const resetDraft = () => {
    if (!saved) return;
    form.setFieldsValue(saved);
    setDraftValues(saved);
    setSaveError(null);
  };

  const pending = save.isPending;

  const activeFields: NumberFieldSpec[] = [
    {
      name: 'activeIntervalSeconds',
      label: t('probe.fields.activeIntervalSeconds.label'),
      help: t('probe.fields.activeIntervalSeconds.help'),
      unit: t('probe.unit.seconds'),
      min: 1,
      max: 300,
    },
    {
      name: 'activeConcurrency',
      label: t('probe.fields.activeConcurrency.label'),
      help: t('probe.fields.activeConcurrency.help'),
      unit: t('probe.unit.concurrency'),
      min: 1,
      max: 16,
    },
    {
      name: 'activeTimeoutSeconds',
      label: t('probe.fields.activeTimeoutSeconds.label'),
      help: t('probe.fields.activeTimeoutSeconds.help'),
      unit: t('probe.unit.seconds'),
      min: 5,
      max: 120,
    },
    {
      name: 'activeSiteRatePerMinute',
      label: t('probe.fields.activeSiteRatePerMinute.label'),
      help: t('probe.fields.activeSiteRatePerMinute.help'),
      unit: t('probe.unit.times'),
      min: 1,
      max: 60,
    },
    {
      name: 'activeSiteRatePerHour',
      label: t('probe.fields.activeSiteRatePerHour.label'),
      help: t('probe.fields.activeSiteRatePerHour.help'),
      unit: t('probe.unit.times'),
      min: 1,
      max: 1000,
    },
    {
      name: 'activeValidityHours',
      label: t('probe.fields.activeValidityHours.label'),
      help: t('probe.fields.activeValidityHours.help'),
      unit: t('probe.unit.hours'),
      min: 1,
      max: 720,
    },
    {
      name: 'trafficDelayMinutes',
      label: t('probe.fields.trafficDelayMinutes.label'),
      help: t('probe.fields.trafficDelayMinutes.help'),
      unit: t('probe.unit.minutes'),
      min: 0,
      max: 1440,
    },
  ];

  const firstFields: NumberFieldSpec[] = [
    {
      name: 'firstIntervalSeconds',
      label: t('probe.fields.firstIntervalSeconds.label'),
      help: t('probe.fields.firstIntervalSeconds.help'),
      unit: t('probe.unit.seconds'),
      min: 1,
      max: 60,
    },
    {
      name: 'firstConcurrency',
      label: t('probe.fields.firstConcurrency.label'),
      help: t('probe.fields.firstConcurrency.help'),
      unit: t('probe.unit.concurrency'),
      min: 1,
      max: 8,
    },
    {
      name: 'firstTimeoutSeconds',
      label: t('probe.fields.firstTimeoutSeconds.label'),
      help: t('probe.fields.firstTimeoutSeconds.help'),
      unit: t('probe.unit.seconds'),
      min: 5,
      max: 120,
    },
    {
      name: 'firstSiteRatePerMinute',
      label: t('probe.fields.firstSiteRatePerMinute.label'),
      help: t('probe.fields.firstSiteRatePerMinute.help'),
      unit: t('probe.unit.times'),
      min: 1,
      max: 60,
    },
    {
      name: 'firstSiteRatePerHour',
      label: t('probe.fields.firstSiteRatePerHour.label'),
      help: t('probe.fields.firstSiteRatePerHour.help'),
      unit: t('probe.unit.times'),
      min: 1,
      max: 1000,
    },
    {
      name: 'firstKeyDailyLimit',
      label: t('probe.fields.firstKeyDailyLimit.label'),
      help: t('probe.fields.firstKeyDailyLimit.help'),
      unit: t('probe.unit.times'),
      min: 0,
      max: 100000,
    },
    {
      name: 'firstQueueTtlHours',
      label: t('probe.fields.firstQueueTtlHours.label'),
      help: t('probe.fields.firstQueueTtlHours.help'),
      unit: t('probe.unit.hours'),
      min: 1,
      max: 168,
    },
    {
      name: 'firstMaxAttempts',
      label: t('probe.fields.firstMaxAttempts.label'),
      help: t('probe.fields.firstMaxAttempts.help'),
      unit: t('probe.unit.times'),
      min: 1,
      max: 10,
    },
    {
      name: 'firstRetryDelayMinutes',
      label: t('probe.fields.firstRetryDelayMinutes.label'),
      help: t('probe.fields.firstRetryDelayMinutes.help'),
      unit: t('probe.unit.minutes'),
      min: 1,
      max: 1440,
    },
    {
      name: 'firstMaxOutputTokens',
      label: t('probe.fields.firstMaxOutputTokens.label'),
      help: t('probe.fields.firstMaxOutputTokens.help'),
      unit: t('probe.unit.tokens'),
      min: 8,
      max: 256,
    },
    {
      name: 'firstValidityHours',
      label: t('probe.fields.firstValidityHours.label'),
      help: t('probe.fields.firstValidityHours.help'),
      unit: t('probe.unit.hours'),
      min: 1,
      max: 720,
    },
  ];

  const hourlyMinuteOf: Partial<Record<NumericProbeField, NumericProbeField>> = {
    activeSiteRatePerHour: 'activeSiteRatePerMinute',
    firstSiteRatePerHour: 'firstSiteRatePerMinute',
  };

  const renderNumberField = (field: NumberFieldSpec) => {
    const minuteField = hourlyMinuteOf[field.name];
    const hourlyMessage =
      field.name === 'activeSiteRatePerHour'
        ? t('probe.activeHourlyBelowMinute')
        : t('probe.hourlyBelowMinute');
    return (
      <Form.Item
        key={field.name}
        className="mh-probe-field"
        label={field.label}
        name={field.name}
        extra={field.help}
        dependencies={minuteField ? [minuteField] : undefined}
        rules={[
          { required: true, message: t('common:validation.required') },
          {
            type: 'integer',
            min: field.min,
            max: field.max,
            message: t('common:validation.range', { min: field.min, max: field.max }),
          },
          ...(minuteField
            ? [
                {
                  validator: async (_rule: unknown, value: number | undefined) => {
                    const perMinute = form.getFieldValue(minuteField) as number | undefined;
                    if (typeof value !== 'number' || typeof perMinute !== 'number') return;
                    if (value < perMinute) throw new Error(hourlyMessage);
                  },
                },
              ]
            : []),
        ]}
      >
        <InputNumber
          min={field.min}
          max={field.max}
          precision={0}
          step={1}
          addonAfter={field.unit}
        />
      </Form.Item>
    );
  };

  const renderPolicyNumber = (
    name: [string, string],
    label: string,
    help: string,
    unit: string,
    min: number,
    max: number,
  ) => (
    <Form.Item
      key={name.join('.')}
      className="mh-probe-field"
      label={label}
      name={name}
      extra={help}
      rules={[
        { required: true, message: t('common:validation.required') },
        {
          type: 'integer',
          min,
          max,
          message: t('common:validation.range', { min, max }),
        },
      ]}
    >
      <InputNumber min={min} max={max} precision={0} step={1} addonAfter={unit} />
    </Form.Item>
  );

  const retrySimulation = () => {
    void ledgerQuery.refetch();
    void keySourcesQuery.refetch();
  };

  return (
    <Flex vertical gap="small">
      {probeQuery.isLoading ? (
        <SettingsCard title={t('probe.active.title')}>
          <Skeleton active paragraph={{ rows: 6 }} />
        </SettingsCard>
      ) : probeQuery.isError && !probeQuery.data ? (
        <SettingsErrorAlert
          error={probeQuery.error}
          onRetry={() => void probeQuery.refetch()}
          retrying={probeQuery.isFetching}
        />
      ) : probeQuery.data && saved && draft ? (
        <Form<ProbeFormValues>
          form={form}
          layout="vertical"
          disabled={pending}
          onFinish={submit}
          onValuesChange={(_changed, all) => setDraftValues(all as Partial<ProbeSettings>)}
          className="mh-probe-form"
        >
          <div className="mh-probe-layout">
            <div className="mh-probe-form-col">
              <Flex vertical gap="small">
                <SettingsCard
                  title={t('probe.active.title')}
                  description={t('probe.active.description')}
                >
                  <div className="mh-probe-field-grid">
                    <Form.Item
                      className="mh-probe-field mh-probe-field-switch"
                      label={t('probe.fields.activeEnabled.label')}
                      name="activeEnabled"
                      valuePropName="checked"
                      extra={t('probe.fields.activeEnabled.help')}
                    >
                      <Switch />
                    </Form.Item>
                    {activeFields.map(renderNumberField)}
                  </div>
                </SettingsCard>
                <SettingsCard
                  title={t('probe.first.title')}
                  description={t('probe.first.description')}
                >
                  <div className="mh-probe-field-grid">
                    <Form.Item
                      className="mh-probe-field mh-probe-field-switch"
                      label={t('probe.fields.firstEnabled.label')}
                      name="firstEnabled"
                      valuePropName="checked"
                      extra={t('probe.fields.firstEnabled.help')}
                    >
                      <Switch />
                    </Form.Item>
                    {firstFields.map(renderNumberField)}
                  </div>
                </SettingsCard>
                <SettingsCard
                  title={t('probe.imagePolicy.title')}
                  description={t('probe.imagePolicy.description')}
                >
                  <div className="mh-probe-field-grid">
                    <Form.Item
                      className="mh-probe-field mh-probe-field-switch"
                      label={t('probe.fields.imagePolicyEnabled.label')}
                      name={['imagePolicy', 'enabled']}
                      valuePropName="checked"
                      extra={t('probe.fields.imagePolicyEnabled.help')}
                    >
                      <Switch />
                    </Form.Item>
                    {renderPolicyNumber(['imagePolicy', 'validityHours'], t('probe.fields.imagePolicyValidityHours.label'), t('probe.fields.imagePolicyValidityHours.help'), t('probe.unit.hours'), 1, 720)}
                    {renderPolicyNumber(['imagePolicy', 'firstValidityHours'], t('probe.fields.imagePolicyFirstValidityHours.label'), t('probe.fields.imagePolicyFirstValidityHours.help'), t('probe.unit.hours'), 1, 720)}
                    {renderPolicyNumber(['imagePolicy', 'trafficDelayMinutes'], t('probe.fields.imagePolicyTrafficDelayMinutes.label'), t('probe.fields.imagePolicyTrafficDelayMinutes.help'), t('probe.unit.minutes'), 0, 1440)}
                    {renderPolicyNumber(['imagePolicy', 'maxRecoveryAttempts'], t('probe.fields.imagePolicyMaxRecoveryAttempts.label'), t('probe.fields.imagePolicyMaxRecoveryAttempts.help'), t('probe.unit.times'), 0, 100)}
                    {renderPolicyNumber(['imagePolicy', 'coverageK'], t('probe.fields.imagePolicyCoverageK.label'), t('probe.fields.imagePolicyCoverageK.help'), t('probe.unit.times'), 0, 100)}
                  </div>
                </SettingsCard>
                <SettingsCard
                  title={t('probe.textHot.title')}
                  description={t('probe.textHot.description')}
                >
                  <div className="mh-probe-field-grid">
                    <Form.Item
                      className="mh-probe-field mh-probe-field-switch"
                      label={t('probe.fields.textHotEnabled.label')}
                      name={['textHot', 'enabled']}
                      valuePropName="checked"
                      extra={t('probe.fields.textHotEnabled.help')}
                    >
                      <Switch />
                    </Form.Item>
                    {renderPolicyNumber(['textHot', 'min24hSuccess'], t('probe.fields.textHotMin24hSuccess.label'), t('probe.fields.textHotMin24hSuccess.help'), t('probe.unit.times'), 1, 10000000)}
                    {renderPolicyNumber(['textHot', 'min7dSuccess'], t('probe.fields.textHotMin7dSuccess.label'), t('probe.fields.textHotMin7dSuccess.help'), t('probe.unit.times'), 1, 100000000)}
                    {renderPolicyNumber(['textHot', 'freshHours'], t('probe.fields.textHotFreshHours.label'), t('probe.fields.textHotFreshHours.help'), t('probe.unit.hours'), 1, 168)}
                  </div>
                </SettingsCard>
                {saveError ? (
                  <Alert
                    type="error"
                    showIcon
                    message={t('probe.saveFailed')}
                    description={saveError}
                  />
                ) : null}
                <div className="mh-probe-savebar">
                  <Button type="primary" htmlType="submit" loading={pending} disabled={pending}>
                    {t('probe.save')}
                  </Button>
                  <Button onClick={resetDraft} disabled={pending || !dirty}>
                    {t('probe.reset')}
                  </Button>
                </div>
              </Flex>
            </div>
            <div className="mh-probe-sim-col">
              <ProbeSimulationPanel
                ledger={ledgerQuery.data}
                keySources={keySourcesQuery.data}
                draft={draft}
                dirty={dirty}
                loading={ledgerQuery.isLoading || keySourcesQuery.isLoading}
                error={ledgerQuery.error ?? keySourcesQuery.error}
                onRetry={retrySimulation}
              />
            </div>
          </div>
        </Form>
      ) : (
        <SettingsCard title={t('probe.first.title')}>
          <Empty description={t('common:state.emptyTitle')} />
        </SettingsCard>
      )}
    </Flex>
  );
}

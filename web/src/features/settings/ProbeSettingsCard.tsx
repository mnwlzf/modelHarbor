import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Alert,
  App,
  Button,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Skeleton,
} from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { ProbeSettings } from '@/api/types';
import { errorText } from '@/lib/errors';
import {
  mergeProbeDraft,
  normalizeProbeSettings,
  validatePriorityTargets,
} from './probe-simulation';
import { ProbeSimulationPanel } from './ProbeSimulationPanel';
import { SettingsErrorAlert } from './SettingsErrorAlert';
import {
  SettingsField,
  SettingsPanel,
  SettingsSaveDock,
  SettingsSection,
  SettingsSwitchField,
  useSettingsDirty,
  useSettingsDirtyReporter,
} from './SettingsUi';
import {
  SETTINGS_TABS,
  SETTINGS_TAB_COUNTS,
  isProbeTab,
  type SettingsProbeTabKey,
  type SettingsTabKey,
} from './SettingsPageModel';
import './ProbeSettingsCard.css';

export const PROBE_SETTINGS_QUERY_KEY = ['settings', 'probe'] as const;
export const PROBE_LEDGER_QUERY_KEY = ['probe-flow-ledger'] as const;
export const PROBE_KEY_SOURCES_QUERY_KEY = ['key-sources'] as const;

type ProbeFormValues = ProbeSettings;
type FieldName = string | (string | number)[];

interface NumberFieldSpec {
  /** Stable search anchor, e.g. `probe.accountBudget.perMinute`. */
  id: string;
  name: FieldName;
  label: string;
  help: string;
  unit: string;
  min: number;
  max: number;
  /** Re-validate this field when one of these sibling values changes. */
  dependencies?: FieldName[];
  /** Extra validation after the integer range check; return the localized error or null. */
  validate?: (value: number | undefined) => string | null;
}

// The five probe panels follow the canonical top-tab order so the tab rail and the
// tab sheet always agree, even if SETTINGS_TABS grows another probe tab later.
const PROBE_PANEL_TABS: readonly SettingsProbeTabKey[] = SETTINGS_TABS.filter(isProbeTab);

// FR-POOL-038/039/047 + FR-POOL-050~056 + FR-UI-043: both probe queues are configured
// here. The five top tabs (first/active/budget/schedule/media) are mounted in one
// Form and share one draft + one PUT /settings/probe; hidden tabs keep their values
// because SettingsPanel only toggles `hidden`. The live projection moved into a
// Drawer opened from each panel header, reading the same ledger/keySources snapshot.
export function ProbeSettingsPanels({ activeTab }: { activeTab: SettingsTabKey }) {
  const { t } = useTranslation(['settings', 'common']);
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<ProbeFormValues>();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [draftValues, setDraftValues] = useState<Partial<ProbeSettings>>({});
  const [simulationOpen, setSimulationOpen] = useState(false);

  const probeQuery = useQuery({
    queryKey: PROBE_SETTINGS_QUERY_KEY,
    queryFn: api.probeSettings,
  });
  // Same cache keys as the canvas / ledger tabs so the projection is based on the
  // one shared read-only snapshot. Polling only runs while the Drawer is open.
  const ledgerQuery = useQuery({
    queryKey: PROBE_LEDGER_QUERY_KEY,
    queryFn: api.probeFlowLedger,
    refetchInterval: 30_000,
    enabled: simulationOpen,
  });
  const keySourcesQuery = useQuery({
    queryKey: PROBE_KEY_SOURCES_QUERY_KEY,
    queryFn: api.keySources,
    enabled: simulationOpen,
  });

  useEffect(() => {
    if (!probeQuery.data) return;
    // Older snapshots may lack accountBudget/scheduling (or imagePolicy/textHot);
    // fill the documented defaults in the form instead of leaving blank inputs.
    const normalized = normalizeProbeSettings(probeQuery.data);
    form.setFieldsValue(normalized);
    setDraftValues(normalized);
  }, [form, probeQuery.data]);

  const saved = useMemo(
    () => (probeQuery.data ? normalizeProbeSettings(probeQuery.data) : undefined),
    [probeQuery.data],
  );
  const draft = useMemo(
    () => (saved ? mergeProbeDraft(saved, draftValues) : undefined),
    [saved, draftValues],
  );
  const dirty = useSettingsDirty(saved, draft);
  useSettingsDirtyReporter('probe', dirty);

  const save = useMutation<ProbeSettings, unknown, ProbeFormValues>({
    mutationFn: (input) => api.updateProbeSettings(input),
    onSuccess: (data) => {
      const normalized = normalizeProbeSettings(data);
      setSaveError(null);
      form.setFieldsValue(normalized);
      setDraftValues(normalized);
      queryClient.setQueryData(PROBE_SETTINGS_QUERY_KEY, normalized);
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

  // ---------------------------------------------------------------------------
  // Field metadata. Every label/help/unit keeps the existing probe.fields.* and
  // probe.unit.* copy so ranges, legacy fallback wording (accountBudget.enabled=false)
  // and the "trafficDelayMinutes only delays failed retries" semantics survive.
  // ---------------------------------------------------------------------------

  // FR-POOL-038: independent first queue (switch, cadence, concurrency, retries,
  // TTL, validity, challenge output) plus the legacy site-rate fallback below.
  const firstRunFields: NumberFieldSpec[] = [
    {
      id: 'probe.firstIntervalSeconds',
      name: 'firstIntervalSeconds',
      label: t('probe.fields.firstIntervalSeconds.label'),
      help: t('probe.fields.firstIntervalSeconds.help'),
      unit: t('probe.unit.seconds'),
      min: 1,
      max: 60,
    },
    {
      id: 'probe.firstConcurrency',
      name: 'firstConcurrency',
      label: t('probe.fields.firstConcurrency.label'),
      help: t('probe.fields.firstConcurrency.help'),
      unit: t('probe.unit.concurrency'),
      min: 1,
      max: 8,
    },
    {
      id: 'probe.firstTimeoutSeconds',
      name: 'firstTimeoutSeconds',
      label: t('probe.fields.firstTimeoutSeconds.label'),
      help: t('probe.fields.firstTimeoutSeconds.help'),
      unit: t('probe.unit.seconds'),
      min: 5,
      max: 120,
    },
    {
      id: 'probe.firstMaxAttempts',
      name: 'firstMaxAttempts',
      label: t('probe.fields.firstMaxAttempts.label'),
      help: t('probe.fields.firstMaxAttempts.help'),
      unit: t('probe.unit.times'),
      min: 1,
      max: 10,
    },
    {
      id: 'probe.firstRetryDelayMinutes',
      name: 'firstRetryDelayMinutes',
      label: t('probe.fields.firstRetryDelayMinutes.label'),
      help: t('probe.fields.firstRetryDelayMinutes.help'),
      unit: t('probe.unit.minutes'),
      min: 1,
      max: 1440,
    },
    {
      id: 'probe.firstQueueTtlHours',
      name: 'firstQueueTtlHours',
      label: t('probe.fields.firstQueueTtlHours.label'),
      help: t('probe.fields.firstQueueTtlHours.help'),
      unit: t('probe.unit.hours'),
      min: 1,
      max: 168,
    },
    {
      id: 'probe.firstValidityHours',
      name: 'firstValidityHours',
      label: t('probe.fields.firstValidityHours.label'),
      help: t('probe.fields.firstValidityHours.help'),
      unit: t('probe.unit.hours'),
      min: 1,
      max: 720,
    },
    {
      id: 'probe.firstMaxOutputTokens',
      name: 'firstMaxOutputTokens',
      label: t('probe.fields.firstMaxOutputTokens.label'),
      help: t('probe.fields.firstMaxOutputTokens.help'),
      unit: t('probe.unit.tokens'),
      min: 8,
      max: 256,
    },
    {
      id: 'probe.firstKeyDailyLimit',
      name: 'firstKeyDailyLimit',
      label: t('probe.fields.firstKeyDailyLimit.label'),
      help: t('probe.fields.firstKeyDailyLimit.help'),
      unit: t('probe.unit.times'),
      min: 0,
      max: 100000,
    },
  ];

  // FR-POOL-056: legacy site rates only participate while accountBudget.enabled=false.
  const firstLegacyFields: NumberFieldSpec[] = [
    {
      id: 'probe.firstSiteRatePerMinute',
      name: 'firstSiteRatePerMinute',
      label: t('probe.fields.firstSiteRatePerMinute.label'),
      help: t('probe.fields.firstSiteRatePerMinute.help'),
      unit: t('probe.unit.times'),
      min: 1,
      max: 60,
    },
    {
      id: 'probe.firstSiteRatePerHour',
      name: 'firstSiteRatePerHour',
      label: t('probe.fields.firstSiteRatePerHour.label'),
      help: t('probe.fields.firstSiteRatePerHour.help'),
      unit: t('probe.unit.times'),
      min: 1,
      max: 1000,
      dependencies: ['firstSiteRatePerMinute'],
      validate: (value) => {
        const perMinute = form.getFieldValue('firstSiteRatePerMinute') as number | undefined;
        if (typeof value !== 'number' || typeof perMinute !== 'number') return null;
        return value < perMinute ? t('probe.hourlyBelowMinute') : null;
      },
    },
  ];

  // FR-POOL-047: active queue cadence/concurrency/timeout; FR-POOL-039/055:
  // trafficDelayMinutes only delays failed-check retries, never due renewals.
  const activeRunFields: NumberFieldSpec[] = [
    {
      id: 'probe.activeIntervalSeconds',
      name: 'activeIntervalSeconds',
      label: t('probe.fields.activeIntervalSeconds.label'),
      help: t('probe.fields.activeIntervalSeconds.help'),
      unit: t('probe.unit.seconds'),
      min: 1,
      max: 300,
    },
    {
      id: 'probe.activeConcurrency',
      name: 'activeConcurrency',
      label: t('probe.fields.activeConcurrency.label'),
      help: t('probe.fields.activeConcurrency.help'),
      unit: t('probe.unit.concurrency'),
      min: 1,
      max: 16,
    },
    {
      id: 'probe.activeTimeoutSeconds',
      name: 'activeTimeoutSeconds',
      label: t('probe.fields.activeTimeoutSeconds.label'),
      help: t('probe.fields.activeTimeoutSeconds.help'),
      unit: t('probe.unit.seconds'),
      min: 5,
      max: 120,
    },
  ];

  const activeEvidenceFields: NumberFieldSpec[] = [
    {
      id: 'probe.activeValidityHours',
      name: 'activeValidityHours',
      label: t('probe.fields.activeValidityHours.label'),
      help: t('probe.fields.activeValidityHours.help'),
      unit: t('probe.unit.hours'),
      min: 1,
      max: 720,
    },
    {
      id: 'probe.trafficDelayMinutes',
      name: 'trafficDelayMinutes',
      label: t('probe.fields.trafficDelayMinutes.label'),
      help: t('probe.fields.trafficDelayMinutes.help'),
      unit: t('probe.unit.minutes'),
      min: 0,
      max: 1440,
    },
  ];

  const activeLegacyFields: NumberFieldSpec[] = [
    {
      id: 'probe.activeSiteRatePerMinute',
      name: 'activeSiteRatePerMinute',
      label: t('probe.fields.activeSiteRatePerMinute.label'),
      help: t('probe.fields.activeSiteRatePerMinute.help'),
      unit: t('probe.unit.times'),
      min: 1,
      max: 60,
    },
    {
      id: 'probe.activeSiteRatePerHour',
      name: 'activeSiteRatePerHour',
      label: t('probe.fields.activeSiteRatePerHour.label'),
      help: t('probe.fields.activeSiteRatePerHour.help'),
      unit: t('probe.unit.times'),
      min: 1,
      max: 1000,
      dependencies: ['activeSiteRatePerMinute'],
      validate: (value) => {
        const perMinute = form.getFieldValue('activeSiteRatePerMinute') as number | undefined;
        if (typeof value !== 'number' || typeof perMinute !== 'number') return null;
        return value < perMinute ? t('probe.activeHourlyBelowMinute') : null;
      },
    },
  ];

  // FR-POOL-050/051: per-account base budget, reservation and same-site lending.
  const budgetBaseFields: NumberFieldSpec[] = [
    {
      id: 'probe.accountBudget.perMinute',
      name: ['accountBudget', 'perMinute'],
      label: t('probe.fields.accountBudgetPerMinute.label'),
      help: t('probe.fields.accountBudgetPerMinute.help'),
      unit: t('probe.unit.times'),
      min: 1,
      max: 60,
    },
    {
      id: 'probe.accountBudget.perHour',
      name: ['accountBudget', 'perHour'],
      label: t('probe.fields.accountBudgetPerHour.label'),
      help: t('probe.fields.accountBudgetPerHour.help'),
      unit: t('probe.unit.times'),
      min: 1,
      max: 1000,
      dependencies: [['accountBudget', 'perMinute']],
      validate: (value) => {
        const perMinute = form.getFieldValue(['accountBudget', 'perMinute']) as number | undefined;
        if (typeof value !== 'number' || typeof perMinute !== 'number') return null;
        return value < perMinute ? t('probe.accountBudgetPerHourBelowMinute') : null;
      },
    },
  ];

  const budgetSiteCapFields: NumberFieldSpec[] = [
    {
      id: 'probe.accountBudget.siteCapPerMinute',
      name: ['accountBudget', 'siteCapPerMinute'],
      label: t('probe.fields.accountBudgetSiteCapPerMinute.label'),
      help: t('probe.fields.accountBudgetSiteCapPerMinute.help'),
      unit: t('probe.unit.times'),
      min: 0,
      max: 600,
    },
    {
      id: 'probe.accountBudget.siteCapPerHour',
      name: ['accountBudget', 'siteCapPerHour'],
      label: t('probe.fields.accountBudgetSiteCapPerHour.label'),
      help: t('probe.fields.accountBudgetSiteCapPerHour.help'),
      unit: t('probe.unit.times'),
      min: 0,
      max: 10000,
      dependencies: [['accountBudget', 'siteCapPerMinute']],
      validate: (value) => {
        const perMinute = form.getFieldValue(['accountBudget', 'siteCapPerMinute']) as number | undefined;
        if (typeof value !== 'number' || typeof perMinute !== 'number') return null;
        if (value <= 0 || perMinute <= 0) return null;
        return value < perMinute ? t('probe.siteCapHourBelowMinute') : null;
      },
    },
  ];

  const budgetLendingFields: NumberFieldSpec[] = [
    {
      id: 'probe.accountBudget.reserveWindowMinutes',
      name: ['accountBudget', 'reserveWindowMinutes'],
      label: t('probe.fields.accountBudgetReserveWindowMinutes.label'),
      help: t('probe.fields.accountBudgetReserveWindowMinutes.help'),
      unit: t('probe.unit.minutes'),
      min: 1,
      max: 1440,
    },
    {
      id: 'probe.accountBudget.firstReservePercent',
      name: ['accountBudget', 'firstReservePercent'],
      label: t('probe.fields.accountBudgetFirstReservePercent.label'),
      help: t('probe.fields.accountBudgetFirstReservePercent.help'),
      unit: t('probe.unit.percent'),
      min: 0,
      max: 100,
    },
  ];

  // FR-POOL-052/053/054: stagger, early review, adaptive retry/pause, transport
  // error isolation and priority targets.
  const scheduleStaggerFields: NumberFieldSpec[] = [
    {
      id: 'probe.scheduling.revisitSafetyMinutes',
      name: ['scheduling', 'revisitSafetyMinutes'],
      label: t('probe.fields.schedulingRevisitSafetyMinutes.label'),
      help: t('probe.fields.schedulingRevisitSafetyMinutes.help'),
      unit: t('probe.unit.minutes'),
      min: 0,
      max: 1440,
    },
    {
      id: 'probe.scheduling.lookaheadHours',
      name: ['scheduling', 'lookaheadHours'],
      label: t('probe.fields.schedulingLookaheadHours.label'),
      help: t('probe.fields.schedulingLookaheadHours.help'),
      unit: t('probe.unit.hours'),
      min: 0,
      max: 72,
    },
  ];

  const scheduleRetryFields: NumberFieldSpec[] = [
    {
      id: 'probe.scheduling.priorityRecentUseDays',
      name: ['scheduling', 'priorityRecentUseDays'],
      label: t('probe.fields.schedulingPriorityRecentUseDays.label'),
      help: t('probe.fields.schedulingPriorityRecentUseDays.help'),
      unit: t('probe.unit.days'),
      min: 0,
      max: 90,
    },
    {
      id: 'probe.scheduling.firstOnboardingBatch',
      name: ['scheduling', 'firstOnboardingBatch'],
      label: t('probe.fields.schedulingFirstOnboardingBatch.label'),
      help: t('probe.fields.schedulingFirstOnboardingBatch.help'),
      unit: t('probe.unit.times'),
      min: 0,
      max: 50,
    },
  ];

  // FR-POOL-048/049: image policy and text-hot statistics keep their own TTL/delay.
  const imagePolicyFields: NumberFieldSpec[] = [
    {
      id: 'probe.imagePolicy.validityHours',
      name: ['imagePolicy', 'validityHours'],
      label: t('probe.fields.imagePolicyValidityHours.label'),
      help: t('probe.fields.imagePolicyValidityHours.help'),
      unit: t('probe.unit.hours'),
      min: 1,
      max: 720,
    },
    {
      id: 'probe.imagePolicy.firstValidityHours',
      name: ['imagePolicy', 'firstValidityHours'],
      label: t('probe.fields.imagePolicyFirstValidityHours.label'),
      help: t('probe.fields.imagePolicyFirstValidityHours.help'),
      unit: t('probe.unit.hours'),
      min: 1,
      max: 720,
    },
    {
      id: 'probe.imagePolicy.trafficDelayMinutes',
      name: ['imagePolicy', 'trafficDelayMinutes'],
      label: t('probe.fields.imagePolicyTrafficDelayMinutes.label'),
      help: t('probe.fields.imagePolicyTrafficDelayMinutes.help'),
      unit: t('probe.unit.minutes'),
      min: 0,
      max: 1440,
    },
    {
      id: 'probe.imagePolicy.maxRecoveryAttempts',
      name: ['imagePolicy', 'maxRecoveryAttempts'],
      label: t('probe.fields.imagePolicyMaxRecoveryAttempts.label'),
      help: t('probe.fields.imagePolicyMaxRecoveryAttempts.help'),
      unit: t('probe.unit.times'),
      min: 0,
      max: 100,
    },
    {
      id: 'probe.imagePolicy.coverageK',
      name: ['imagePolicy', 'coverageK'],
      label: t('probe.fields.imagePolicyCoverageK.label'),
      help: t('probe.fields.imagePolicyCoverageK.help'),
      unit: t('probe.unit.times'),
      min: 0,
      max: 100,
    },
  ];

  const textHotFields: NumberFieldSpec[] = [
    {
      id: 'probe.textHot.min24hSuccess',
      name: ['textHot', 'min24hSuccess'],
      label: t('probe.fields.textHotMin24hSuccess.label'),
      help: t('probe.fields.textHotMin24hSuccess.help'),
      unit: t('probe.unit.times'),
      min: 1,
      max: 10000000,
    },
    {
      id: 'probe.textHot.min7dSuccess',
      name: ['textHot', 'min7dSuccess'],
      label: t('probe.fields.textHotMin7dSuccess.label'),
      help: t('probe.fields.textHotMin7dSuccess.help'),
      unit: t('probe.unit.times'),
      min: 1,
      max: 100000000,
    },
    {
      id: 'probe.textHot.freshHours',
      name: ['textHot', 'freshHours'],
      label: t('probe.fields.textHotFreshHours.label'),
      help: t('probe.fields.textHotFreshHours.help'),
      unit: t('probe.unit.hours'),
      min: 1,
      max: 168,
    },
  ];

  const renderNumberField = (field: NumberFieldSpec) => {
    const validate = field.validate;
    return (
      <SettingsField
        key={field.id}
        id={field.id}
        label={field.label}
        name={field.name}
        help={field.help}
        dependencies={field.dependencies}
        rules={[
          { required: true, message: t('common:validation.required') },
          {
            type: 'integer',
            min: field.min,
            max: field.max,
            message: t('common:validation.range', { min: field.min, max: field.max }),
          },
          ...(validate
            ? [
                {
                  validator: async (_rule: unknown, value: number | undefined) => {
                    const message = validate(value);
                    if (message) throw new Error(message);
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
      </SettingsField>
    );
  };

  const sectionsByTab: Record<SettingsProbeTabKey, ReactNode> = {
    first: (
      <>
        <SettingsSection
          title={t('probe.sections.firstRun')}
          description={t('probe.sections.firstRunDesc')}
        >
          <div className="mh-st-field-grid">
            <SettingsSwitchField
              id="probe.firstEnabled"
              label={t('probe.fields.firstEnabled.label')}
              help={t('probe.fields.firstEnabled.help')}
              name="firstEnabled"
            />
            {firstRunFields.map(renderNumberField)}
          </div>
        </SettingsSection>
        <SettingsSection
          title={t('probe.sections.legacyRate')}
          description={t('probe.sections.legacyRateDesc')}
        >
          <div className="mh-st-field-grid is-cols-2">
            {firstLegacyFields.map(renderNumberField)}
          </div>
        </SettingsSection>
      </>
    ),
    active: (
      <>
        <SettingsSection
          title={t('probe.sections.activeRun')}
          description={t('probe.sections.activeRunDesc')}
        >
          <div className="mh-st-field-grid">
            <SettingsSwitchField
              id="probe.activeEnabled"
              label={t('probe.fields.activeEnabled.label')}
              help={t('probe.fields.activeEnabled.help')}
              name="activeEnabled"
            />
            {activeRunFields.map(renderNumberField)}
          </div>
        </SettingsSection>
        <SettingsSection
          title={t('probe.sections.activeEvidence')}
          description={t('probe.sections.activeEvidenceDesc')}
        >
          <div className="mh-st-field-grid is-cols-2">
            {activeEvidenceFields.map(renderNumberField)}
          </div>
        </SettingsSection>
        <SettingsSection
          title={t('probe.sections.activeLegacy')}
          description={t('probe.sections.activeLegacyDesc')}
        >
          <div className="mh-st-field-grid is-cols-2">
            {activeLegacyFields.map(renderNumberField)}
          </div>
        </SettingsSection>
      </>
    ),
    budget: (
      <>
        <SettingsSection
          title={t('probe.sections.budgetBase')}
          description={t('probe.sections.budgetBaseDesc')}
        >
          <div className="mh-st-field-grid is-cols-2">
            <SettingsSwitchField
              id="probe.accountBudget.enabled"
              label={t('probe.fields.accountBudgetEnabled.label')}
              help={t('probe.fields.accountBudgetEnabled.help')}
              name={['accountBudget', 'enabled']}
            />
            {budgetBaseFields.map(renderNumberField)}
          </div>
        </SettingsSection>
        <SettingsSection
          title={t('probe.sections.budgetSiteCap')}
          description={t('probe.sections.budgetSiteCapDesc')}
        >
          <div className="mh-st-field-grid is-cols-2">
            {budgetSiteCapFields.map(renderNumberField)}
          </div>
        </SettingsSection>
        <SettingsSection
          title={t('probe.sections.budgetLending')}
          description={t('probe.sections.budgetLendingDesc')}
        >
          <div className="mh-st-field-grid is-cols-2">
            <SettingsSwitchField
              id="probe.accountBudget.lendingEnabled"
              label={t('probe.fields.accountBudgetLendingEnabled.label')}
              help={t('probe.fields.accountBudgetLendingEnabled.help')}
              name={['accountBudget', 'lendingEnabled']}
            />
            {budgetLendingFields.map(renderNumberField)}
          </div>
        </SettingsSection>
      </>
    ),
    schedule: (
      <>
        <SettingsSection
          title={t('probe.sections.scheduleStagger')}
          description={t('probe.sections.scheduleStaggerDesc')}
        >
          <div className="mh-st-field-grid is-cols-2">
            <SettingsSwitchField
              id="probe.scheduling.staggerEnabled"
              label={t('probe.fields.schedulingStaggerEnabled.label')}
              help={t('probe.fields.schedulingStaggerEnabled.help')}
              name={['scheduling', 'staggerEnabled']}
            />
            {scheduleStaggerFields.map(renderNumberField)}
          </div>
        </SettingsSection>
        <SettingsSection
          title={t('probe.sections.scheduleRetry')}
          description={t('probe.sections.scheduleRetryDesc')}
        >
          <div className="mh-st-field-grid is-cols-2">
            <SettingsSwitchField
              id="probe.scheduling.adaptiveRetryEnabled"
              label={t('probe.fields.schedulingAdaptiveRetryEnabled.label')}
              help={t('probe.fields.schedulingAdaptiveRetryEnabled.help')}
              name={['scheduling', 'adaptiveRetryEnabled']}
            />
            {scheduleRetryFields.map(renderNumberField)}
            <SettingsField
              id="probe.scheduling.priorityTargets"
              label={t('probe.fields.schedulingPriorityTargets.label')}
              name={['scheduling', 'priorityTargets']}
              help={t('probe.fields.schedulingPriorityTargets.help')}
              full
              className="mh-st-field-full"
              rules={[
                {
                  validator: async (_rule: unknown, value: string | undefined) => {
                    const result = validatePriorityTargets(value);
                    const issue = result.issue;
                    if (result.ok || !issue) return;
                    if (issue.code === 'tooManyLines') {
                      throw new Error(
                        t('probe.priorityTargetsTooManyLines', { count: issue.count ?? result.count }),
                      );
                    }
                    if (issue.code === 'lineTooLong') {
                      throw new Error(t('probe.priorityTargetsLineTooLong', { line: issue.line ?? 0 }));
                    }
                    throw new Error(t('probe.priorityTargetsBadFormat', { line: issue.line ?? 0 }));
                  },
                },
              ]}
            >
              <Input.TextArea
                className="mh-st-mono-input"
                autoSize={{ minRows: 3, maxRows: 8 }}
                placeholder={t('probe.fields.schedulingPriorityTargets.placeholder')}
              />
            </SettingsField>
          </div>
        </SettingsSection>
      </>
    ),
    media: (
      <>
        <SettingsSection
          title={t('probe.sections.mediaImage')}
          description={t('probe.sections.mediaImageDesc')}
        >
          <div className="mh-st-field-grid">
            <SettingsSwitchField
              id="probe.imagePolicy.enabled"
              label={t('probe.fields.imagePolicyEnabled.label')}
              help={t('probe.fields.imagePolicyEnabled.help')}
              name={['imagePolicy', 'enabled']}
            />
            {imagePolicyFields.map(renderNumberField)}
          </div>
        </SettingsSection>
        <SettingsSection
          title={t('probe.sections.mediaText')}
          description={t('probe.sections.mediaTextDesc')}
        >
          <div className="mh-st-field-grid">
            <SettingsSwitchField
              id="probe.textHot.enabled"
              label={t('probe.fields.textHotEnabled.label')}
              help={t('probe.fields.textHotEnabled.help')}
              name={['textHot', 'enabled']}
            />
            {textHotFields.map(renderNumberField)}
          </div>
        </SettingsSection>
      </>
    ),
  };

  const retrySimulation = () => {
    void ledgerQuery.refetch();
    void keySourcesQuery.refetch();
  };

  const renderPanelBody = (tab: SettingsProbeTabKey) => {
    if (probeQuery.isLoading) {
      return (
        <div className="mh-probe-state">
          <Skeleton active paragraph={{ rows: 6 }} />
        </div>
      );
    }
    if (probeQuery.isError && !probeQuery.data) {
      return (
        <div className="mh-probe-state">
          <SettingsErrorAlert
            error={probeQuery.error}
            onRetry={() => void probeQuery.refetch()}
            retrying={probeQuery.isFetching}
          />
        </div>
      );
    }
    if (!saved || !draft) {
      return (
        <div className="mh-probe-state">
          <Empty description={t('common:state.emptyTitle')} />
        </div>
      );
    }
    return (
      <>
        {sectionsByTab[tab]}
        {saveError ? (
          <div className="mh-probe-save-error">
            <Alert type="error" showIcon message={t('probe.saveFailed')} description={saveError} />
          </div>
        ) : null}
        <SettingsSaveDock scope="probe" dirty={dirty} pending={pending} onReset={resetDraft} />
      </>
    );
  };

  return (
    <>
      <Form<ProbeFormValues>
        form={form}
        layout="vertical"
        disabled={pending}
        onFinish={submit}
        onValuesChange={(_changed, all) => setDraftValues(all as Partial<ProbeSettings>)}
        className="mh-probe-form"
      >
        {PROBE_PANEL_TABS.map((tab) => (
          <SettingsPanel
            key={tab}
            tab={tab}
            active={activeTab === tab}
            badges={[{ text: t('layout.badge.sharedProbe'), tone: 'brand' }]}
            meta={t('layout.writable', { count: SETTINGS_TAB_COUNTS[tab] })}
            actions={
              <Button size="small" onClick={() => setSimulationOpen(true)} disabled={!draft}>
                {t('layout.sharedProbe')}
              </Button>
            }
          >
            {renderPanelBody(tab)}
          </SettingsPanel>
        ))}
      </Form>
      <Drawer
        open={simulationOpen}
        onClose={() => setSimulationOpen(false)}
        width={780}
        title={t('probe.simulation.title')}
        rootClassName="mh-probe-sim-drawer"
        destroyOnHidden
      >
        {draft ? (
          <ProbeSimulationPanel
            ledger={ledgerQuery.data}
            keySources={keySourcesQuery.data}
            draft={draft}
            dirty={dirty}
            loading={
              ledgerQuery.isPending ||
              keySourcesQuery.isPending ||
              ledgerQuery.isLoading ||
              keySourcesQuery.isLoading
            }
            error={ledgerQuery.error ?? keySourcesQuery.error}
            onRetry={retrySimulation}
          />
        ) : (
          <Skeleton active paragraph={{ rows: 8 }} />
        )}
      </Drawer>
    </>
  );
}

// FR-LOTTERY-001~008: daily lottery admin configuration. This panel moved out of the
// /lottery page into Global Settings (tab=lottery) and keeps its own save domain.
// Money stays a decimal string end-to-end; secrets are write-only and never echoed.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  App,
  Button,
  Empty,
  Flex,
  Form,
  Input,
  InputNumber,
  Skeleton,
  Switch,
} from 'antd';
import { SendOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { LotterySettingsInput } from '@/api/types';
import { errorText } from '@/lib/errors';
import {
  SettingsField,
  SettingsSaveDock,
  SettingsSection,
  SettingsSwitchField,
  useSettingsDirty,
  useSettingsDirtyReporter,
} from '@/features/settings/SettingsUi';
import {
  buildLotterySettingsInput,
  lotterySettingsDraft,
  type LotteryDraft,
} from './lottery-model';

// A test email never saves the draft; its state is just the last outcome.
type TestState = { kind: 'success' } | { kind: 'failed'; error: string };

/**
 * Fixed key order and normalized value types keep the saved/draft dirty comparison
 * stable: the form store preserves whatever InputNumber produced for smtpPort while the
 * saved baseline is always a decimal string.
 */
function normalizeLotteryDraft(draft: LotteryDraft): LotteryDraft {
  return {
    enabled: draft.enabled === true,
    sub2apiBaseUrl: draft.sub2apiBaseUrl ?? '',
    sub2apiAdminKey: draft.sub2apiAdminKey ?? '',
    clearSub2apiAdminKey: draft.clearSub2apiAdminKey === true,
    minUsageDaily: draft.minUsageDaily ?? '',
    payoutRatioPercent: draft.payoutRatioPercent ?? '',
    multiplierMin: draft.multiplierMin ?? '',
    multiplierMax: draft.multiplierMax ?? '',
    maxReward: draft.maxReward ?? '',
    dailyBudget: draft.dailyBudget ?? '',
    smtpEnabled: draft.smtpEnabled === true,
    smtpHost: draft.smtpHost ?? '',
    smtpPort: String(draft.smtpPort ?? ''),
    smtpUsername: draft.smtpUsername ?? '',
    smtpPassword: draft.smtpPassword ?? '',
    clearSmtpPassword: draft.clearSmtpPassword === true,
    smtpFrom: draft.smtpFrom ?? '',
    smtpFromName: draft.smtpFromName ?? '',
    smtpUseTls: draft.smtpUseTls === true,
  };
}

export function LotterySettingsPanel() {
  const { t } = useTranslation(['lottery', 'common']);
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<LotteryDraft>();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [testState, setTestState] = useState<TestState | null>(null);
  const [draft, setDraft] = useState<LotteryDraft | undefined>(undefined);
  const lastSavedRef = useRef<string | null>(null);

  const settingsQuery = useQuery({
    queryKey: ['lottery', 'settings'],
    queryFn: api.lotterySettings,
    refetchOnWindowFocus: false,
  });
  const settings = settingsQuery.data;
  // Hooks must run on every render before the loading/error early returns below;
  // otherwise the data-arrival render has two more hooks than the first one (white screen).
  const clearSub2apiAdminKey = Form.useWatch('clearSub2apiAdminKey', form) === true;
  const clearSmtpPassword = Form.useWatch('clearSmtpPassword', form) === true;

  const saved = useMemo(
    () => (settings ? normalizeLotteryDraft(lotterySettingsDraft(settings)) : undefined),
    [settings],
  );
  const draftRef = useRef<LotteryDraft | undefined>(undefined);
  draftRef.current = draft;

  // Reset the form only when the saved baseline really changes; a background refetch
  // returning the same settings (or an external change while the user is editing)
  // must not wipe an unsaved draft.
  useEffect(() => {
    if (!saved) return;
    const signature = JSON.stringify(saved);
    if (lastSavedRef.current === signature) return;
    const previous = lastSavedRef.current;
    lastSavedRef.current = signature;
    if (previous !== null && draftRef.current) {
      if (JSON.stringify(normalizeLotteryDraft(draftRef.current)) !== previous) return;
    }
    form.setFieldsValue(saved);
    setDraft(saved);
  }, [form, saved]);

  const dirty = useSettingsDirty(saved, draft ? normalizeLotteryDraft(draft) : undefined);
  useSettingsDirtyReporter('lottery', dirty);

  const save = useMutation({
    mutationFn: (input: LotterySettingsInput) => api.updateLotterySettings(input),
    onSuccess: (data) => {
      const next = lotterySettingsDraft(data);
      setSaveError(null);
      queryClient.setQueryData(['lottery', 'settings'], data);
      lastSavedRef.current = JSON.stringify(normalizeLotteryDraft(next));
      form.setFieldsValue(next);
      setDraft(next);
      void message.success(t('settings.saveSuccess'));
    },
    onError: (error) => {
      // FR-I18N-006: failures are mapped through errorText(); the draft stays editable.
      setSaveError(errorText(error));
    },
  });

  const test = useMutation({
    mutationFn: () => api.testLotterySmtp(),
    onSuccess: () => {
      setTestState({ kind: 'success' });
      void message.success(t('settings.testSuccess'));
    },
    onError: (error) => {
      setTestState({ kind: 'failed', error: errorText(error) });
      void message.error(t('settings.testFailed'));
    },
  });

  if (settingsQuery.isLoading) {
    return <Skeleton active paragraph={{ rows: 8 }} />;
  }
  if (settingsQuery.isError && !settings) {
    return (
      <Alert
        type="error"
        showIcon
        message={t('settings.loadFailed')}
        description={errorText(settingsQuery.error)}
        action={
          <Button size="small" loading={settingsQuery.isFetching} onClick={() => void settingsQuery.refetch()}>
            {t('common:action.retry')}
          </Button>
        }
      />
    );
  }
  if (!settings) {
    return <Empty description={t('common:state.emptyTitle')} />;
  }

  const pending = save.isPending;

  const submit = (values: LotteryDraft) => {
    setSaveError(null);
    save.mutate(buildLotterySettingsInput(values));
  };

  const resetDraft = () => {
    if (!saved) return;
    setSaveError(null);
    // Saved drafts carry blank secrets and cleared clear-flags, so resetting also
    // discards any secret typed into the write-only inputs.
    form.resetFields();
    form.setFieldsValue(saved);
    setDraft(saved);
  };

  return (
    <Form<LotteryDraft>
      form={form}
      layout="vertical"
      style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
      onFinish={submit}
      onValuesChange={() => setDraft(normalizeLotteryDraft(form.getFieldsValue(true)))}
      disabled={pending}
      initialValues={saved}
      scrollToFirstError
    >
      <SettingsSection
        title={t('settings.activityTitle')}
        description={t('settings.activityDescription')}
      >
        <Flex vertical gap="small">
          <div className="mh-st-field-grid">
            <SettingsSwitchField
              id="lottery.enabled"
              label={t('settings.enabled')}
              help={t('settings.enabledHelp')}
              name="enabled"
            />
            <SettingsField
              id="lottery.sub2apiBaseUrl"
              label={t('settings.sub2apiBaseUrl')}
              name="sub2apiBaseUrl"
              help={t('settings.sub2apiBaseUrlHelp')}
              rules={[{ required: true, whitespace: true, message: t('settings.baseUrlRequired') }]}
            >
              <Input placeholder="http://127.0.0.1:3000" autoComplete="off" />
            </SettingsField>
            <SettingsField
              id="lottery.sub2apiAdminKey"
              label={t('settings.sub2apiAdminKey')}
              name="sub2apiAdminKey"
              help={t('settings.secretHelp')}
            >
              <Input.Password
                autoComplete="new-password"
                disabled={clearSub2apiAdminKey}
                placeholder={settings.hasSub2apiAdminKey ? t('settings.savedSecret') : t('settings.newSecret')}
              />
            </SettingsField>
            <SettingsField
              id="lottery.clearSub2apiAdminKey"
              label={`${t('settings.clear')} ${t('settings.sub2apiAdminKey')}`}
              name="clearSub2apiAdminKey"
              valuePropName="checked"
              help={t('settings.secretHelp')}
            >
              <Switch
                checkedChildren={t('settings.clear')}
                unCheckedChildren={t('settings.keep')}
              />
            </SettingsField>
            <SettingsField
              id="lottery.minUsageDaily"
              label={t('settings.minUsageDaily')}
              name="minUsageDaily"
              rules={[{ required: true, message: t('settings.required') }]}
            >
              <Input inputMode="decimal" />
            </SettingsField>
            <SettingsField
              id="lottery.payoutRatioPercent"
              label={t('settings.payoutRatioPercent')}
              name="payoutRatioPercent"
              rules={[{ required: true, message: t('settings.required') }]}
            >
              <Input inputMode="decimal" />
            </SettingsField>
            <SettingsField
              id="lottery.multiplierMin"
              label={t('settings.multiplierMin')}
              name="multiplierMin"
              rules={[{ required: true, message: t('settings.required') }]}
            >
              <Input inputMode="decimal" />
            </SettingsField>
            <SettingsField
              id="lottery.multiplierMax"
              label={t('settings.multiplierMax')}
              name="multiplierMax"
              rules={[{ required: true, message: t('settings.required') }]}
            >
              <Input inputMode="decimal" />
            </SettingsField>
            <SettingsField
              id="lottery.maxReward"
              label={t('settings.maxReward')}
              name="maxReward"
              rules={[{ required: true, message: t('settings.required') }]}
            >
              <Input inputMode="decimal" />
            </SettingsField>
            <SettingsField
              id="lottery.dailyBudget"
              label={t('settings.dailyBudget')}
              name="dailyBudget"
              rules={[{ required: true, message: t('settings.required') }]}
            >
              <Input inputMode="decimal" />
            </SettingsField>
          </div>
          <p className="mh-dp-secondary">{t('settings.moneyHint')}</p>
        </Flex>
      </SettingsSection>

      <SettingsSection
        title={t('settings.smtpTitle')}
        description={t('settings.smtpDescription')}
        actions={
          <Button
            htmlType="button"
            icon={<SendOutlined aria-hidden="true" />}
            loading={test.isPending}
            onClick={() => {
              setTestState(null);
              test.mutate();
            }}
          >
            {t('settings.testSmtp')}
          </Button>
        }
      >
        <Flex vertical gap="small">
          {testState ? (
            <Alert
              type={testState.kind === 'success' ? 'success' : 'error'}
              showIcon
              closable
              onClose={() => setTestState(null)}
              message={testState.kind === 'success' ? t('settings.testSuccess') : t('settings.testFailed')}
              description={testState.kind === 'failed' ? testState.error : undefined}
            />
          ) : null}
          <div className="mh-st-field-grid">
            <SettingsSwitchField
              id="lottery.smtpEnabled"
              label={t('settings.smtpEnabled')}
              name="smtpEnabled"
            />
            <SettingsField
              id="lottery.smtpHost"
              label={t('settings.smtpHost')}
              name="smtpHost"
              rules={[{ required: true, whitespace: true, message: t('settings.required') }]}
            >
              <Input placeholder="smtp.example.com" autoComplete="off" />
            </SettingsField>
            <SettingsField
              id="lottery.smtpPort"
              label={t('settings.smtpPort')}
              name="smtpPort"
              rules={[{ required: true, message: t('settings.required') }]}
            >
              <InputNumber min={1} max={65535} precision={0} className="w-full" />
            </SettingsField>
            <SettingsField
              id="lottery.smtpUsername"
              label={t('settings.smtpUsername')}
              name="smtpUsername"
              help={t('settings.usernameHelp')}
            >
              <Input autoComplete="off" />
            </SettingsField>
            <SettingsField
              id="lottery.smtpPassword"
              label={t('settings.smtpPassword')}
              name="smtpPassword"
              help={t('settings.secretHelp')}
            >
              <Input.Password
                autoComplete="new-password"
                disabled={clearSmtpPassword}
                placeholder={settings.hasSmtpPassword ? t('settings.savedSecret') : t('settings.newSecret')}
              />
            </SettingsField>
            <SettingsField
              id="lottery.clearSmtpPassword"
              label={`${t('settings.clear')} ${t('settings.smtpPassword')}`}
              name="clearSmtpPassword"
              valuePropName="checked"
              help={t('settings.secretHelp')}
            >
              <Switch
                checkedChildren={t('settings.clear')}
                unCheckedChildren={t('settings.keep')}
              />
            </SettingsField>
            <SettingsField
              id="lottery.smtpFrom"
              label={t('settings.smtpFrom')}
              name="smtpFrom"
              rules={[{ required: true, whitespace: true, message: t('settings.required') }]}
            >
              <Input placeholder="noreply@example.com" autoComplete="off" />
            </SettingsField>
            <SettingsField
              id="lottery.smtpFromName"
              label={t('settings.smtpFromName')}
              name="smtpFromName"
            >
              <Input placeholder="ModelHarbor" autoComplete="off" />
            </SettingsField>
            <SettingsSwitchField
              id="lottery.smtpUseTls"
              label={t('settings.smtpUseTls')}
              help={t('settings.tlsHelp')}
              name="smtpUseTls"
            />
          </div>
          <p className="mh-dp-secondary">{t('settings.testHint')}</p>
        </Flex>
      </SettingsSection>

      {saveError ? (
        <div style={{ padding: '0 24px 12px' }}>
          <Alert type="error" showIcon message={t('settings.saveFailed')} description={saveError} />
        </div>
      ) : null}

      <SettingsSaveDock scope="lottery" dirty={dirty} pending={pending} onReset={resetDraft} />
    </Form>
  );
}

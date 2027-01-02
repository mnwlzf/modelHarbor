// FR-QQ-001/002: QQ bot credentials, write-only AppSecret, callback display and verify.
// FR-QQ-009~011: the same save domain carries the LLM passive-reply section; the robot
// tab in Global Settings is the only editable credential surface (FR-UI-020).
// The tab renders plain panel content: SettingsPage wraps it in SettingsPanel.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  App,
  Button,
  Descriptions,
  Empty,
  Flex,
  Form,
  Input,
  Skeleton,
  Tag,
  Typography,
} from 'antd';
import { SafetyCertificateOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { QQBotOverview, QQBotSettingsInput } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { errorText } from '@/lib/errors';
import { DASH, formatDateTime } from '@/lib/format';
import {
  SettingsField,
  SettingsSaveDock,
  SettingsSection,
  SettingsSwitchField,
  useSettingsDirty,
  useSettingsDirtyReporter,
} from '@/features/settings/SettingsUi';
import {
  buildQqbotSettingsInput,
  isHttpsCallbackUrl,
  normalizeQqbotLLMKeySource,
  QQBOT_LLM_HISTORY_DEFAULT,
  qqbotSettingsDraft,
  type QqbotSettingsDraft,
} from './qqbot-model';
import { QqbotLLMSettings } from './QqbotLLMSettings';

type VerifyState =
  | { kind: 'success'; expiresIn: number }
  | { kind: 'rejected' }
  | { kind: 'failed'; error: unknown };

/**
 * The downstream-key selector and the custom key are conditional fields: only one of
 * them is mounted at a time. The old submit handler received mounted-only form values,
 * so the inactive branch must stay absent here too: switching to a custom key sends
 * `llmDownstreamKeyId: 0`, and switching to a downstream key omits the custom key.
 * The same normalization drives the saved/draft dirty comparison.
 */
function normalizeQqbotDraft(draft: QqbotSettingsDraft): QqbotSettingsDraft {
  const keySource = normalizeQqbotLLMKeySource(draft.llmKeySource);
  return {
    enabled: draft.enabled === true,
    appId: draft.appId ?? '',
    appSecret: draft.appSecret ?? '',
    callbackUrl: draft.callbackUrl ?? '',
    llmEnabled: draft.llmEnabled ?? false,
    llmBaseUrl: draft.llmBaseUrl ?? '',
    llmKeySource: keySource,
    llmDownstreamKeyId: keySource === 'downstream' ? draft.llmDownstreamKeyId : undefined,
    llmApiKey: keySource === 'custom' ? draft.llmApiKey ?? '' : undefined,
    llmClearApiKey: keySource === 'custom' ? draft.llmClearApiKey === true : undefined,
    llmDefaultModel: draft.llmDefaultModel ?? '',
    llmHistoryTurns: draft.llmHistoryTurns ?? QQBOT_LLM_HISTORY_DEFAULT,
  };
}

export function QqbotSettingsTab({ overview }: { overview?: QQBotOverview }) {
  const { t, i18n } = useTranslation(['qqbot', 'common']);
  const { message } = App.useApp();
  const { timeZone } = useRuntime();
  const queryClient = useQueryClient();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const [form] = Form.useForm<QqbotSettingsDraft>();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [verifyState, setVerifyState] = useState<VerifyState | null>(null);
  const [draft, setDraft] = useState<QqbotSettingsDraft | undefined>(undefined);
  const lastSavedRef = useRef<string | null>(null);

  const settingsQuery = useQuery({
    queryKey: ['qqbot', 'settings'],
    queryFn: api.qqbotSettings,
    refetchOnWindowFocus: false,
    staleTime: 30_000,
  });
  const settings = settingsQuery.data;
  const saved = useMemo(
    () => (settings ? qqbotSettingsDraft(settings) : undefined),
    [settings],
  );
  const savedDraft = useMemo(() => (saved ? normalizeQqbotDraft(saved) : undefined), [saved]);
  const draftRef = useRef<QqbotSettingsDraft | undefined>(undefined);
  draftRef.current = draft;

  // Reset the form only when the saved baseline really changes; a background refetch
  // that returns the same settings (or an external change while the user is editing)
  // must not wipe an unsaved draft.
  useEffect(() => {
    if (!saved || !savedDraft) return;
    const signature = JSON.stringify(savedDraft);
    if (lastSavedRef.current === signature) return;
    const previous = lastSavedRef.current;
    lastSavedRef.current = signature;
    if (previous !== null && draftRef.current) {
      const current = JSON.stringify(normalizeQqbotDraft(draftRef.current));
      if (current !== previous) return;
    }
    form.setFieldsValue(saved);
    setDraft(saved);
  }, [form, saved, savedDraft]);

  const currentDraft = useMemo(() => (draft ? normalizeQqbotDraft(draft) : undefined), [draft]);
  const dirty = useSettingsDirty(savedDraft, currentDraft);
  useSettingsDirtyReporter('qqbot', dirty);

  const save = useMutation({
    mutationFn: (input: QQBotSettingsInput) => api.updateQqbotSettings(input),
    onSuccess: (data) => {
      const next = qqbotSettingsDraft(data);
      setSaveError(null);
      queryClient.setQueryData(['qqbot', 'settings'], data);
      lastSavedRef.current = JSON.stringify(normalizeQqbotDraft(next));
      form.setFieldsValue(next);
      setDraft(next);
      void message.success(t('settings.saveSuccess'));
      void queryClient.invalidateQueries({ queryKey: ['qqbot', 'settings'] });
      void queryClient.invalidateQueries({ queryKey: ['qqbot', 'overview'] });
    },
    onError: (error) => {
      // FR-I18N-006: failures are mapped through errorText(); the draft stays editable.
      setSaveError(errorText(error));
    },
  });

  const verify = useMutation({
    mutationFn: () => api.verifyQqbot(),
    onSuccess: (data) => {
      setVerifyState(data.ok ? { kind: 'success', expiresIn: data.expiresIn } : { kind: 'rejected' });
    },
    onError: (error) => {
      setVerifyState({ kind: 'failed', error });
    },
  });

  const submit = (values: QqbotSettingsDraft) => {
    setSaveError(null);
    save.mutate(buildQqbotSettingsInput(normalizeQqbotDraft(values)));
  };

  const runVerify = () => {
    setVerifyState(null);
    verify.mutate();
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

  if (settingsQuery.isLoading) {
    return <Skeleton active paragraph={{ rows: 6 }} />;
  }
  if (settingsQuery.isError && !settings) {
    return (
      <Alert
        type="error"
        showIcon
        message={t('settings.loadFailed')}
        description={errorText(settingsQuery.error)}
        action={
          <Button
            size="small"
            loading={settingsQuery.isFetching}
            onClick={() => void settingsQuery.refetch()}
          >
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
  const verifyAlert: ReactNode =
    verifyState === null ? null : verifyState.kind === 'success' ? (
      <Alert
        type="success"
        showIcon
        message={t('settings.verifySuccess', { seconds: verifyState.expiresIn })}
      />
    ) : verifyState.kind === 'rejected' ? (
      <Alert type="error" showIcon message={t('settings.verifyRejected')} />
    ) : (
      <Alert
        type="error"
        showIcon
        message={t('settings.verifyFailed')}
        description={errorText(verifyState.error)}
      />
    );

  const callbackListener = overview
    ? t(
        overview.callbackListenerEnabled
          ? 'settings.callbackListenerEnabled'
          : 'settings.callbackListenerDisabled',
      )
    : DASH;

  return (
    <Form<QqbotSettingsDraft>
      form={form}
      layout="vertical"
      style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
      onFinish={submit}
      onValuesChange={() => setDraft(form.getFieldsValue(true))}
      disabled={pending}
      initialValues={saved}
      scrollToFirstError
    >
      <SettingsSection
        title={t('settings.title')}
        description={t('settings.description')}
        actions={
          <Button
            htmlType="button"
            icon={<SafetyCertificateOutlined aria-hidden="true" />}
            loading={verify.isPending}
            disabled={pending}
            onClick={runVerify}
          >
            {t('settings.verify')}
          </Button>
        }
      >
        <Flex vertical gap="small">
          <div className="mh-st-field-grid">
            <SettingsSwitchField
              id="robot.enabled"
              label={t('settings.enabled')}
              help={t('settings.enabledHelp')}
              name="enabled"
            />
            <SettingsField
              id="robot.appId"
              label={t('settings.appId')}
              name="appId"
              help={t('settings.appIdHelp')}
            >
              <Input placeholder={t('settings.appIdPlaceholder')} autoComplete="off" />
            </SettingsField>
            <SettingsField
              id="robot.appSecret"
              label={t('settings.appSecret')}
              name="appSecret"
              help={t('settings.appSecretHelp')}
            >
              <Input.Password
                placeholder={t(
                  settings.hasAppSecret
                    ? 'settings.appSecretSavedPlaceholder'
                    : 'settings.appSecretPlaceholder',
                )}
                autoComplete="new-password"
              />
            </SettingsField>
            <SettingsField
              id="robot.callbackUrl"
              label={t('settings.callbackUrl')}
              name="callbackUrl"
              help={t('settings.callbackUrlHelp')}
              rules={[
                {
                  validator: (_rule, value: string | undefined) =>
                    isHttpsCallbackUrl(value ?? '')
                      ? Promise.resolve()
                      : Promise.reject(new Error(t('settings.callbackUrlInvalid'))),
                },
              ]}
            >
              <Input placeholder={t('settings.callbackUrlPlaceholder')} autoComplete="off" />
            </SettingsField>
          </div>

          <p className="mh-dp-secondary">{t('settings.verifyHint')}</p>
          {verifyAlert}

          <Descriptions
            size="small"
            column={{ xs: 1, sm: 2, lg: 3 }}
            title={t('settings.statusTitle')}
            items={[
              {
                key: 'hasAppSecret',
                label: t('settings.hasAppSecret'),
                children: (
                  <Tag color={settings.hasAppSecret ? 'success' : 'default'}>
                    {t(settings.hasAppSecret ? 'settings.hasAppSecretYes' : 'settings.hasAppSecretNo')}
                  </Tag>
                ),
              },
              {
                key: 'callbackListener',
                label: t('settings.callbackListener'),
                children: overview?.callbackListenerEnabled ? (
                  <Tag color="success">{callbackListener}</Tag>
                ) : (
                  <Tag color="default">{callbackListener}</Tag>
                ),
              },
              {
                key: 'callbackPath',
                label: t('settings.callbackPath'),
                children: overview?.callbackPath ? (
                  <Typography.Text code>{overview.callbackPath}</Typography.Text>
                ) : (
                  DASH
                ),
              },
              {
                key: 'updatedAt',
                label: t('settings.updatedAt'),
                children: formatDateTime(settings.updatedAt, locale, timeZone),
              },
              {
                key: 'hasLLMApiKey',
                label: t('llm.hasApiKey'),
                children: (
                  <Tag color={settings.hasLLMApiKey ? 'success' : 'default'}>
                    {t(settings.hasLLMApiKey ? 'llm.hasApiKeyYes' : 'llm.hasApiKeyNo')}
                  </Tag>
                ),
              },
            ]}
          />

          <Alert
            type="info"
            showIcon
            message={t('settings.usageTitle')}
            description={
              <Flex vertical gap={4}>
                <span>{t('settings.usagePlatform')}</span>
                <span>{t('settings.usageProxy')}</span>
                <span>{t('settings.usageProactive')}</span>
              </Flex>
            }
          />
        </Flex>
      </SettingsSection>

      <QqbotLLMSettings
        form={form}
        settings={settings}
        onDraftChange={() => setDraft(form.getFieldsValue(true))}
      />

      {saveError ? (
        <div style={{ padding: '0 24px 12px' }}>
          <Alert
            type="error"
            showIcon
            message={t('settings.saveFailed')}
            description={saveError}
          />
        </div>
      ) : null}

      <SettingsSaveDock scope="qqbot" dirty={dirty} pending={pending} onReset={resetDraft} />
    </Form>
  );
}

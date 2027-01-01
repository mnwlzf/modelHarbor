// FR-QQ-001/002: QQ bot credentials, write-only AppSecret, callback display and verify.
// FR-QQ-009: the same form carries the LLM passive-reply section and saves both together.

import { useEffect, useState, type ReactNode } from 'react';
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
  Switch,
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
  buildQqbotSettingsInput,
  isHttpsCallbackUrl,
  QQBOT_LLM_HISTORY_DEFAULT,
  qqbotSettingsDraft,
  type QqbotSettingsDraft,
} from './qqbot-model';
import { QqbotLLMSettings } from './QqbotLLMSettings';

type VerifyState =
  | { kind: 'success'; expiresIn: number }
  | { kind: 'rejected' }
  | { kind: 'failed'; error: unknown };

/** Shared credentials form: standalone for legacy /qqbot links and embedded in Global Settings. */
export function QqbotSettingsTab({
  overview,
  embedded = false,
}: {
  overview?: QQBotOverview;
  embedded?: boolean;
}) {
  const { t, i18n } = useTranslation(['qqbot', 'common']);
  const { message } = App.useApp();
  const { timeZone } = useRuntime();
  const queryClient = useQueryClient();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const [form] = Form.useForm<QqbotSettingsDraft>();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [verifyState, setVerifyState] = useState<VerifyState | null>(null);

  const settingsQuery = useQuery({
    queryKey: ['qqbot', 'settings'],
    queryFn: api.qqbotSettings,
    refetchOnWindowFocus: false,
    staleTime: 30_000,
  });
  const settings = settingsQuery.data;

  useEffect(() => {
    if (!settings) return;
    form.setFieldsValue(qqbotSettingsDraft(settings));
  }, [form, settings]);

  const save = useMutation({
    mutationFn: (input: QQBotSettingsInput) => api.updateQqbotSettings(input),
    onSuccess: (data) => {
      setSaveError(null);
      queryClient.setQueryData(['qqbot', 'settings'], data);
      form.setFieldsValue(qqbotSettingsDraft(data));
      void message.success(t('settings.saveSuccess'));
      void queryClient.invalidateQueries({ queryKey: ['qqbot', 'settings'] });
      void queryClient.invalidateQueries({ queryKey: ['qqbot', 'overview'] });
    },
    onError: (error) => {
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

  const submit = (draft: QqbotSettingsDraft) => {
    setSaveError(null);
    save.mutate(buildQqbotSettingsInput(draft));
  };

  const runVerify = () => {
    setVerifyState(null);
    verify.mutate();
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
    <Flex vertical gap={embedded ? 'small' : 'middle'}>
      {embedded ? null : (
        <Flex vertical gap="small">
          <h2 className="text-xs font-semibold text-foreground">{t('settings.title')}</h2>
          <p className="mh-dp-secondary">{t('settings.description')}</p>
        </Flex>
      )}

      <Form<QqbotSettingsDraft>
        form={form}
        layout="vertical"
        onFinish={submit}
        disabled={pending}
        initialValues={{
          enabled: false,
          appId: '',
          appSecret: '',
          callbackUrl: '',
          llmEnabled: false,
          llmBaseUrl: '',
          llmKeySource: 'downstream',
          llmDownstreamKeyId: undefined,
          llmApiKey: '',
          llmClearApiKey: false,
          llmDefaultModel: '',
          llmHistoryTurns: QQBOT_LLM_HISTORY_DEFAULT,
        }}
      >
        <Form.Item name="enabled" label={t('settings.enabled')} valuePropName="checked" extra={t('settings.enabledHelp')}>
          <Switch />
        </Form.Item>
        <Form.Item name="appId" label={t('settings.appId')} extra={t('settings.appIdHelp')}>
          <Input placeholder={t('settings.appIdPlaceholder')} autoComplete="off" />
        </Form.Item>
        <Form.Item name="appSecret" label={t('settings.appSecret')} extra={t('settings.appSecretHelp')}>
          <Input.Password
            placeholder={t(
              settings.hasAppSecret
                ? 'settings.appSecretSavedPlaceholder'
                : 'settings.appSecretPlaceholder',
            )}
            autoComplete="new-password"
          />
        </Form.Item>
        <Form.Item
          name="callbackUrl"
          label={t('settings.callbackUrl')}
          extra={t('settings.callbackUrlHelp')}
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
        </Form.Item>
        <QqbotLLMSettings form={form} settings={settings} />
        {saveError ? (
          <Alert
            className="mb-4"
            type="error"
            showIcon
            message={t('settings.saveFailed')}
            description={saveError}
          />
        ) : null}
        <Flex wrap gap="small" align="center">
          <Button type="primary" htmlType="submit" loading={pending} disabled={pending}>
            {t('common:action.save')}
          </Button>
          <Button
            onClick={runVerify}
            loading={verify.isPending}
            disabled={pending}
            icon={<SafetyCertificateOutlined />}
          >
            {t('settings.verify')}
          </Button>
          {embedded ? null : <span className="mh-dp-secondary">{t('settings.verifyHint')}</span>}
        </Flex>
      </Form>

      {embedded ? <span className="mh-dp-secondary">{t('settings.verifyHint')}</span> : null}
      {verifyAlert}

        <Descriptions
          size="small"
          column={{ xs: 1, sm: 2 }}
          title={embedded ? undefined : t('settings.statusTitle')}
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
  );
}

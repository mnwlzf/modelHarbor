import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  App,
  Checkbox,
  Empty,
  Flex,
  Form,
  Input,
  InputNumber,
  Select,
  Skeleton,
  Tag,
} from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { ProfitSettings, ProfitSettingsInput } from '@/api/types';
import { ReportError } from '@/features/cost/report-parts';
import {
  buildProfitConnection,
  PROFIT_CONNECTION_DEFAULTS,
  PROFIT_MARGIN_QUERY_KEY,
  PROFIT_REPORT_QUERY_KEY,
  PROFIT_SETTINGS_QUERY_KEY,
  PROFIT_SSL_MODES,
} from '@/features/profit/profit-utils';
import {
  SettingsField,
  SettingsSaveDock,
  SettingsSection,
  useSettingsDirty,
  useSettingsDirtyReporter,
} from './SettingsUi';

const SSL_MODE_KEYS = {
  'verify-full': 'settings.sslModeVerifyFull',
  'verify-ca': 'settings.sslModeVerifyCa',
  require: 'settings.sslModeRequire',
  disable: 'settings.sslModeDisable',
} as const;

interface Fields {
  host: string;
  port: number | null;
  database: string;
  username: string;
  password?: string;
  sslMode: string;
  connectTimeoutSeconds: number | null;
  clearConnection: boolean;
}

function settingsFields(settings: ProfitSettings): Fields {
  const connection = settings.connection;
  return {
    host: connection?.host ?? '',
    port: connection?.port ?? PROFIT_CONNECTION_DEFAULTS.port,
    database: connection?.database ?? '',
    username: connection?.username ?? '',
    password: '',
    sslMode: connection?.sslMode ?? PROFIT_CONNECTION_DEFAULTS.sslMode,
    connectTimeoutSeconds: connection?.connectTimeoutSeconds ?? PROFIT_CONNECTION_DEFAULTS.connectTimeoutSeconds,
    clearConnection: false,
  };
}

/**
 * Same key order and value normalization as settingsFields(), so the saved/draft dirty
 * comparison is stable no matter what order antd registers the fields in.
 */
function normalizeProfitDraft(values: Partial<Fields>): Fields {
  return {
    host: values.host ?? '',
    port: typeof values.port === 'number' ? values.port : null,
    database: values.database ?? '',
    username: values.username ?? '',
    password: values.password ?? '',
    sslMode: values.sslMode ?? PROFIT_CONNECTION_DEFAULTS.sslMode,
    connectTimeoutSeconds:
      typeof values.connectTimeoutSeconds === 'number' ? values.connectTimeoutSeconds : null,
    clearConnection: values.clearConnection === true,
  };
}

// FR-BILL-036/045: 设置页这块只保留数据库连接；分组、用户排除与 Key 承接关系
// 全部在盈亏分析页的「统计口径」弹窗维护，保存连接不会改写这些规则。
export function ProfitSettingsPanel() {
  const { t } = useTranslation(['profit', 'common']);
  const query = useQuery({ queryKey: PROFIT_SETTINGS_QUERY_KEY, queryFn: api.profitSettings });
  const title = t('settings.connectionTitle');
  const description = t('settings.description');

  if (query.isPending) {
    return (
      <SettingsSection title={title} description={description}>
        <Skeleton active paragraph={{ rows: 6 }} />
      </SettingsSection>
    );
  }

  if (query.isError && !query.data) {
    return (
      <SettingsSection title={title} description={description}>
        <ReportError
          title={t('settings.loadError')}
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      </SettingsSection>
    );
  }

  if (!query.data) {
    return (
      <SettingsSection title={title} description={description}>
        <Empty description={t('common:state.emptyTitle')} />
      </SettingsSection>
    );
  }

  const loadError = query.isError ? (
    <ReportError
      title={t('settings.loadError')}
      error={query.error}
      retrying={query.isFetching}
      onRetry={() => void query.refetch()}
    />
  ) : null;

  return (
    <ProfitSettingsForm
      settings={query.data}
      title={title}
      description={description}
      loadError={loadError}
    />
  );
}

function ProfitSettingsForm({
  settings,
  title,
  description,
  loadError,
}: {
  settings: ProfitSettings;
  title: string;
  description: string;
  loadError?: ReactNode;
}) {
  const { t } = useTranslation(['profit', 'common']);
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<Fields>();
  const clearConnection = Form.useWatch('clearConnection', form) ?? false;
  const host = Form.useWatch('host', form);
  const database = Form.useWatch('database', form);
  const username = Form.useWatch('username', form);
  const password = Form.useWatch('password', form);
  const saved = useMemo(() => settingsFields(settings), [settings]);
  const [draft, setDraft] = useState<Fields>(() => settingsFields(settings));
  const lastSavedRef = useRef<string | null>(null);

  // Reset the form only when the saved baseline really changes; background refetches
  // with identical data must not wipe an unsaved draft.
  useEffect(() => {
    const signature = JSON.stringify(saved);
    if (lastSavedRef.current === signature) return;
    lastSavedRef.current = signature;
    form.setFieldsValue(saved);
    setDraft(saved);
  }, [form, saved]);

  const dirty = useSettingsDirty(saved, draft);
  useSettingsDirtyReporter('profit', dirty);

  const connectionActive = !clearConnection
    && (settings.configured || Boolean(host?.trim() || database?.trim() || username?.trim() || password));

  const save = useMutation({
    mutationFn: api.updateProfitSettings,
    gcTime: 0,
    onSuccess: (savedSettings) => {
      const next = settingsFields(savedSettings);
      lastSavedRef.current = JSON.stringify(next);
      queryClient.setQueryData(PROFIT_SETTINGS_QUERY_KEY, savedSettings);
      void queryClient.invalidateQueries({ queryKey: PROFIT_MARGIN_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: PROFIT_REPORT_QUERY_KEY });
      form.setFieldsValue(next);
      setDraft(next);
      save.reset();
      void message.success(t('settings.saved'));
    },
    onError: () => {
      // FR-UI-027: a failed save never keeps the typed password in the form; the help
      // text asks the operator to re-enter it.
      form.setFieldValue('password', '');
      setDraft(normalizeProfitDraft({ ...form.getFieldsValue(true), password: '' }));
    },
  });

  const submit = (values: Fields) => {
    if (values.clearConnection) {
      modal.confirm({
        title: t('settings.clearConfirmTitle'),
        content: t('settings.clearConfirmText'),
        okText: t('settings.clearConnection'),
        okButtonProps: { danger: true },
        cancelText: t('common:action.cancel'),
        onOk: () => save.mutate({ clearConnection: true }),
      });
      return;
    }
    const connection = buildProfitConnection(values);
    const input: ProfitSettingsInput = connection ? { connection } : {};
    save.mutate(input);
  };

  const resetDraft = () => {
    form.setFieldsValue(saved);
    setDraft(saved);
    if (save.isError) save.reset();
  };

  const pending = save.isPending;

  return (
    <Form<Fields>
      form={form}
      layout="vertical"
      initialValues={saved}
      disabled={pending}
      autoComplete="off"
      scrollToFirstError
      validateTrigger="onBlur"
      onFinish={submit}
      onValuesChange={() => setDraft(normalizeProfitDraft(form.getFieldsValue(true)))}
      style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
    >
      <SettingsSection
        title={title}
        description={description}
        actions={
          <Tag>{settings.configured ? t('settings.configured') : t('settings.unconfigured')}</Tag>
        }
      >
        <Flex vertical gap="small">
          {loadError}
          <p className="mh-dp-secondary">{t('settings.connectionHelp')}</p>
          <div className="mh-st-field-grid is-cols-2">
            <SettingsField
              id="profit.host"
              label={t('settings.host')}
              name="host"
              rules={[{ required: connectionActive, whitespace: true, message: t('common:validation.required') }]}
            >
              <Input disabled={clearConnection} autoComplete="off" spellCheck={false} />
            </SettingsField>
            <SettingsField
              id="profit.port"
              label={t('settings.port')}
              name="port"
              rules={[
                { required: !clearConnection, message: t('common:validation.required') },
                {
                  type: 'number',
                  min: 1,
                  max: 65535,
                  message: t('common:validation.range', { min: 1, max: 65535 }),
                },
              ]}
            >
              <InputNumber disabled={clearConnection} min={1} max={65535} precision={0} step={1} />
            </SettingsField>
            <SettingsField
              id="profit.database"
              label={t('settings.database')}
              name="database"
              rules={[{ required: connectionActive, whitespace: true, message: t('common:validation.required') }]}
            >
              <Input disabled={clearConnection} autoComplete="off" spellCheck={false} />
            </SettingsField>
            <SettingsField
              id="profit.username"
              label={t('settings.username')}
              name="username"
              rules={[{ required: connectionActive, whitespace: true, message: t('common:validation.required') }]}
            >
              <Input disabled={clearConnection} autoComplete="off" spellCheck={false} />
            </SettingsField>
            <SettingsField
              id="profit.password"
              label={t('settings.password')}
              name="password"
            >
              <Input.Password
                disabled={clearConnection}
                autoComplete="new-password"
                spellCheck={false}
                placeholder={
                  settings.connection?.passwordSet
                    ? t('settings.passwordSavedPlaceholder')
                    : t('settings.passwordPlaceholder')
                }
              />
            </SettingsField>
            <SettingsField
              id="profit.sslMode"
              label={t('settings.sslMode')}
              name="sslMode"
              help={t('settings.sslModeHelp')}
              rules={[{ required: !clearConnection, message: t('common:validation.required') }]}
            >
              <Select
                disabled={clearConnection}
                options={PROFIT_SSL_MODES.map((mode) => ({
                  value: mode,
                  label: t(SSL_MODE_KEYS[mode]),
                }))}
              />
            </SettingsField>
            <SettingsField
              id="profit.connectTimeoutSeconds"
              label={t('settings.connectTimeout')}
              name="connectTimeoutSeconds"
              help={t('settings.connectTimeoutHelp')}
              rules={[
                { required: !clearConnection, message: t('common:validation.required') },
                {
                  type: 'number',
                  min: 1,
                  max: 10,
                  message: t('common:validation.range', { min: 1, max: 10 }),
                },
              ]}
            >
              <InputNumber
                disabled={clearConnection}
                min={1}
                max={10}
                precision={0}
                step={1}
                addonAfter={t('common:unit.seconds')}
              />
            </SettingsField>
          </div>
          {settings.configured ? (
            <Form.Item name="clearConnection" valuePropName="checked">
              <Checkbox>{t('settings.clearConnection')}</Checkbox>
            </Form.Item>
          ) : null}
          {save.isError ? (
            <Alert
              type="error"
              showIcon
              message={t('settings.saveError')}
              description={t('settings.saveHelp')}
            />
          ) : null}
          <p className="mh-dp-secondary">{t('settings.scopeMoved')}</p>
        </Flex>
      </SettingsSection>
      <SettingsSaveDock scope="profit" dirty={dirty} pending={pending} onReset={resetDraft} />
    </Form>
  );
}

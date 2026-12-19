import {
  Alert, App, Button, Checkbox, Col, Flex, Form, Input, InputNumber, Row, Select, Skeleton, Tag,
} from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { ProfitSettings, ProfitSettingsInput } from '@/api/types';
import { ReportError } from '@/features/cost/report-parts';
import {
  buildProfitConnection,
  parseProfitIds,
  parseProfitUserExclusions,
  PROFIT_CONNECTION_DEFAULTS,
  PROFIT_REPORT_QUERY_KEY,
  PROFIT_SETTINGS_QUERY_KEY,
  PROFIT_SSL_MODES,
} from '@/features/profit/profit-utils';
import { SettingsCard } from './SettingsCard';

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
  groups: string;
  excludedGroups: string;
  excludedUsers: string;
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
    groups: settings.groupIds.join('\n'),
    excludedGroups: settings.excludedGroupIds.join('\n'),
    excludedUsers: settings.excludedUsers.map(({ groupId, userId }) => `${groupId}:${userId}`).join('\n'),
  };
}

export function ProfitSettingsCard() {
  const { t } = useTranslation(['profit', 'common']);
  const query = useQuery({ queryKey: PROFIT_SETTINGS_QUERY_KEY, queryFn: api.profitSettings });
  return (
    <SettingsCard title={t('settings.title')} description={t('settings.description')}>
      {query.isPending ? <Skeleton active paragraph={{ rows: 6 }} /> : null}
      {query.isError ? (
        <ReportError title={t('settings.loadError')} error={query.error} retrying={query.isFetching} onRetry={() => void query.refetch()} />
      ) : null}
      {query.data ? <ProfitSettingsForm settings={query.data} /> : null}
    </SettingsCard>
  );
}

function ProfitSettingsForm({ settings }: { settings: ProfitSettings }) {
  const { t } = useTranslation(['profit', 'common']);
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<Fields>();
  const clearConnection = Form.useWatch('clearConnection', form) ?? false;
  const host = Form.useWatch('host', form);
  const database = Form.useWatch('database', form);
  const username = Form.useWatch('username', form);
  const password = Form.useWatch('password', form);
  const connectionActive = !clearConnection
    && (settings.configured || Boolean(host?.trim() || database?.trim() || username?.trim() || password));
  const save = useMutation({
    mutationFn: api.updateProfitSettings,
    // Do not retain a submitted password in the mutation cache after the form is gone.
    gcTime: 0,
    onSuccess: (saved) => {
      queryClient.setQueryData(PROFIT_SETTINGS_QUERY_KEY, saved);
      void queryClient.invalidateQueries({ queryKey: PROFIT_REPORT_QUERY_KEY });
      form.setFieldsValue(settingsFields(saved));
      save.reset();
      void message.success(t('settings.saved'));
    },
    onError: () => {
      form.setFieldValue('password', '');
    },
  });

  const submit = (values: Fields) => {
    const input: ProfitSettingsInput = {
      groupIds: parseProfitIds(values.groups ?? ''),
      excludedGroupIds: parseProfitIds(values.excludedGroups ?? ''),
      excludedUsers: parseProfitUserExclusions(values.excludedUsers ?? ''),
    };
    if (values.clearConnection) {
      modal.confirm({
        title: t('settings.clearConfirmTitle'),
        content: t('settings.clearConfirmText'),
        okText: t('settings.clearConnection'),
        okButtonProps: { danger: true },
        cancelText: t('common:action.cancel'),
        onOk: () => save.mutate({ ...input, clearConnection: true }),
      });
      return;
    }
    const connection = buildProfitConnection(values);
    save.mutate(connection ? { ...input, connection } : input);
  };

  const idRule = (parse: (value: string) => unknown, error: string) => ({
    validator: async (_: unknown, value?: string) => {
      try {
        parse(value ?? '');
      } catch {
        throw new Error(error);
      }
    },
  });

  return (
    <Flex vertical gap="small">
      <Flex><Tag>{settings.configured ? t('settings.configured') : t('settings.unconfigured')}</Tag></Flex>
      {save.isError ? <Alert type="error" showIcon message={t('settings.saveError')} description={t('settings.saveHelp')} /> : null}
      <Form form={form} layout="vertical" size="small" autoComplete="off" initialValues={settingsFields(settings)}
        disabled={save.isPending} scrollToFirstError validateTrigger="onBlur" onFinish={submit}>
        <p className="mh-dp-secondary">{t('settings.connectionHelp')}</p>
        <Row gutter={12}>
          <Col xs={24} sm={16}>
            <Form.Item name="host" label={t('settings.host')}
              rules={[{ required: connectionActive, whitespace: true, message: t('common:validation.required') }]}>
              <Input disabled={clearConnection} autoComplete="off" spellCheck={false} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={8}>
            <Form.Item name="port" label={t('settings.port')}
              rules={[
                { required: !clearConnection, message: t('common:validation.required') },
                { type: 'number', min: 1, max: 65535, message: t('common:validation.range', { min: 1, max: 65535 }) },
              ]}>
              <InputNumber disabled={clearConnection} min={1} max={65535} precision={0} step={1} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={12}>
          <Col xs={24} sm={12}>
            <Form.Item name="database" label={t('settings.database')}
              rules={[{ required: connectionActive, whitespace: true, message: t('common:validation.required') }]}>
              <Input disabled={clearConnection} autoComplete="off" spellCheck={false} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="username" label={t('settings.username')}
              rules={[{ required: connectionActive, whitespace: true, message: t('common:validation.required') }]}>
              <Input disabled={clearConnection} autoComplete="off" spellCheck={false} />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={12}>
          <Col xs={24} sm={12}>
            <Form.Item name="password" label={t('settings.password')}>
              <Input.Password disabled={clearConnection} autoComplete="new-password" spellCheck={false}
                placeholder={settings.connection?.passwordSet ? t('settings.passwordSavedPlaceholder') : t('settings.passwordPlaceholder')} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="sslMode" label={t('settings.sslMode')} extra={t('settings.sslModeHelp')}
              rules={[{ required: !clearConnection, message: t('common:validation.required') }]}>
              <Select disabled={clearConnection}
                options={PROFIT_SSL_MODES.map((mode) => ({ value: mode, label: t(SSL_MODE_KEYS[mode]) }))} />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item name="connectTimeoutSeconds" label={t('settings.connectTimeout')} extra={t('settings.connectTimeoutHelp')}
          rules={[
            { required: !clearConnection, message: t('common:validation.required') },
            { type: 'number', min: 1, max: 10, message: t('common:validation.range', { min: 1, max: 10 }) },
          ]}>
          <InputNumber disabled={clearConnection} min={1} max={10} precision={0} step={1} addonAfter={t('common:unit.seconds')} />
        </Form.Item>
        {settings.configured ? (
          <Form.Item name="clearConnection" valuePropName="checked">
            <Checkbox>{t('settings.clearConnection')}</Checkbox>
          </Form.Item>
        ) : null}
        <Form.Item name="groups" label={t('settings.groups')} extra={t('settings.groupsHelp')}
          rules={[idRule(parseProfitIds, t('settings.invalidIds'))]}>
          <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} spellCheck={false} />
        </Form.Item>
        <Form.Item name="excludedGroups" label={t('settings.excludedGroups')} extra={t('settings.excludedGroupsHelp')}
          rules={[idRule(parseProfitIds, t('settings.invalidIds'))]}>
          <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} spellCheck={false} />
        </Form.Item>
        <Form.Item name="excludedUsers" label={t('settings.excludedUsers')} extra={t('settings.excludedUsersHelp')}
          rules={[idRule(parseProfitUserExclusions, t('settings.invalidPairs'))]}>
          <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} spellCheck={false} />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={save.isPending}>{t('common:action.save')}</Button>
      </Form>
    </Flex>
  );
}

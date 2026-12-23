import { useEffect, useState } from 'react';
import { Alert, App, Button, Empty, Flex, Form, InputNumber, Skeleton } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { RetentionSettings } from '@/api/types';
import { errorText } from '@/lib/errors';
import { SettingsCard } from './SettingsCard';
import { SettingsErrorAlert } from './SettingsErrorAlert';

interface RetentionFormValues {
  requestLogRetentionDays: number;
}

// NFR-REL-009 / FR-UI-028: default 30 days, editable without restart. Only the
// detailed request/attempt rows are pruned; billing facts are never part of this.
export function RetentionSettingsCard() {
  const { t } = useTranslation(['settings', 'common']);
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<RetentionFormValues>();
  const [saveError, setSaveError] = useState<string | null>(null);

  const retentionQuery = useQuery({
    queryKey: ['settings', 'retention'],
    queryFn: api.retentionSettings,
  });

  useEffect(() => {
    if (!retentionQuery.data) return;
    form.setFieldsValue({
      requestLogRetentionDays: retentionQuery.data.requestLogRetentionDays,
    });
  }, [form, retentionQuery.data]);

  const save = useMutation<RetentionSettings, unknown, RetentionFormValues>({
    mutationFn: (input) => api.updateRetentionSettings(input),
    onSuccess: (data) => {
      setSaveError(null);
      form.setFieldsValue({ requestLogRetentionDays: data.requestLogRetentionDays });
      void message.success(t('retention.saveSuccess'));
      void queryClient.invalidateQueries({ queryKey: ['settings', 'retention'] });
    },
    onError: (error) => {
      setSaveError(errorText(error));
    },
  });

  const submit = (values: RetentionFormValues) => {
    setSaveError(null);
    save.mutate(values);
  };

  return (
    <SettingsCard title={t('retention.title')} description={t('retention.description')}>
      <Flex vertical gap="small">
        <Alert type="info" showIcon message={t('retention.scopeTitle')} description={t('retention.scope')} />
        {retentionQuery.isLoading ? (
          <Skeleton active paragraph={{ rows: 3 }} />
        ) : retentionQuery.isError && !retentionQuery.data ? (
          <SettingsErrorAlert
            error={retentionQuery.error}
            onRetry={() => void retentionQuery.refetch()}
            retrying={retentionQuery.isFetching}
          />
        ) : retentionQuery.data ? (
          <Form<RetentionFormValues>
            form={form}
            layout="vertical"
            disabled={save.isPending}
            onFinish={submit}
          >
            <Form.Item
              label={t('retention.requestLogRetentionDays')}
              name="requestLogRetentionDays"
              extra={t('retention.help')}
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
              <InputNumber min={1} max={3650} precision={0} step={1} addonAfter={t('common:unit.days')} />
            </Form.Item>
            <Alert type="warning" showIcon message={t('retention.irreversible')} />
            {saveError ? (
              <Alert type="error" showIcon message={t('retention.saveFailed')} description={saveError} />
            ) : null}
            <Form.Item>
              <Button type="primary" htmlType="submit" loading={save.isPending} disabled={save.isPending}>
                {t('retention.save')}
              </Button>
            </Form.Item>
          </Form>
        ) : (
          <Empty description={t('common:state.emptyTitle')} />
        )}
      </Flex>
    </SettingsCard>
  );
}

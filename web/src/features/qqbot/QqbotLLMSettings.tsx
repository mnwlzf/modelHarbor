// FR-QQ-009/010/011: LLM passive-reply settings section inside the QQ bot settings form.
// It owns model discovery (POST /api/v1/admin/qqbot/llm/models), the downstream key
// selector and the write-only custom key. Saving stays with the parent form so the bot,
// callback and LLM settings are written once and share the ['qqbot', 'settings'] cache.

import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Divider,
  Flex,
  Form,
  Input,
  InputNumber,
  Radio,
  Select,
  Switch,
  type FormInstance,
} from 'antd';
import { ApiOutlined, CloudDownloadOutlined } from '@ant-design/icons';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type {
  QQBotLLMModelsInput,
  QQBotLLMModelsResponse,
  QQBotSettings,
} from '@/api/types';
import { errorText } from '@/lib/errors';
import {
  buildQqbotLLMModelsInput,
  isExternalLLMBaseUrl,
  isHttpBaseUrl,
  isUsableDownstreamKey,
  llmBaseUrlHost,
  mergeQqbotModelOptions,
  normalizeQqbotLLMKeySource,
  platformLLMBaseUrl,
  QQBOT_LLM_HISTORY_DEFAULT,
  QQBOT_LLM_HISTORY_MAX,
  QQBOT_LLM_HISTORY_MIN,
  type QqbotSettingsDraft,
} from './qqbot-model';

interface QqbotLLMSettingsProps {
  form: FormInstance<QqbotSettingsDraft>;
  settings: QQBotSettings;
}

export function QqbotLLMSettings({ form, settings }: QqbotLLMSettingsProps) {
  const { t } = useTranslation(['qqbot', 'common']);
  const [modelsResult, setModelsResult] = useState<QQBotLLMModelsResponse | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);

  const keySource = normalizeQqbotLLMKeySource(Form.useWatch('llmKeySource', form));
  const baseUrl = Form.useWatch('llmBaseUrl', form) ?? '';
  const downstreamKeyId = Form.useWatch('llmDownstreamKeyId', form);
  const apiKey = Form.useWatch('llmApiKey', form) ?? '';
  const llmEnabled = Form.useWatch('llmEnabled', form) === true;
  const clearApiKey = Form.useWatch('llmClearApiKey', form) === true;
  const currentModel = Form.useWatch('llmDefaultModel', form) ?? '';

  // A fetched model list belongs to the endpoint/key that produced it. Any edit to
  // those inputs drops the stale list instead of offering models from another endpoint.
  useEffect(() => {
    setModelsResult(null);
    setModelsError(null);
  }, [baseUrl, keySource, downstreamKeyId, apiKey]);

  const keysQuery = useQuery({
    queryKey: ['keys', 'list'],
    queryFn: api.listKeys,
    refetchOnWindowFocus: false,
    staleTime: 30_000,
  });

  const modelsMutation = useMutation({
    mutationFn: (input: QQBotLLMModelsInput) => api.qqbotLLMModels(input),
    onSuccess: (data) => {
      setModelsError(null);
      setModelsResult(data);
    },
    onError: (error) => {
      setModelsResult(null);
      setModelsError(errorText(error));
    },
  });

  const downstreamKeyOptions = (keysQuery.data ?? []).flatMap((key) => {
    if (key.id === undefined) return [];
    const usable = isUsableDownstreamKey(key);
    const name = key.name.trim() || t('llm.downstreamKeyFallback', { id: key.id });
    return [
      {
        value: key.id,
        label: usable ? name : t('llm.downstreamKeyUnavailable', { name }),
        disabled: !usable,
      },
    ];
  });
  if (
    typeof downstreamKeyId === 'number' &&
    downstreamKeyId > 0 &&
    !downstreamKeyOptions.some((option) => option.value === downstreamKeyId)
  ) {
    // Keep a saved id visible even when the key was deleted from another page.
    downstreamKeyOptions.unshift({
      value: downstreamKeyId,
      label: t('llm.downstreamKeyMissing', { id: downstreamKeyId }),
      disabled: true,
    });
  }

  const modelOptions = mergeQqbotModelOptions(modelsResult?.models ?? [], currentModel).map(
    (model) => ({ value: model, label: model }),
  );

  const fillPlatformBaseUrl = () => {
    form.setFieldValue('llmBaseUrl', platformLLMBaseUrl(window.location.origin));
    void form.validateFields(['llmBaseUrl']).catch(() => undefined);
  };

  const runFetchModels = () => {
    setModelsError(null);
    setModelsResult(null);
    const values = form.getFieldsValue();
    modelsMutation.mutate(
      buildQqbotLLMModelsInput({
        baseUrl: values.llmBaseUrl,
        keySource: values.llmKeySource,
        downstreamKeyId: values.llmDownstreamKeyId,
        apiKey: values.llmApiKey,
      }),
    );
  };

  return (
    <Flex vertical gap="small">
      <Divider className="my-2" />
      <Flex vertical gap="small">
        <h3 className="mh-dp-section-title">{t('llm.title')}</h3>
        <p className="mh-dp-secondary">{t('llm.description')}</p>
      </Flex>

      <Form.Item
        name="llmEnabled"
        label={t('llm.enabled')}
        valuePropName="checked"
        extra={t('llm.enabledHelp')}
      >
        <Switch />
      </Form.Item>

      <Form.Item
        name="llmBaseUrl"
        label={t('llm.baseUrl')}
        extra={t('llm.baseUrlHelp')}
        dependencies={['llmEnabled']}
        rules={[
          {
            validator: async (_rule, value: string | undefined) => {
              const text = value ?? '';
              if (form.getFieldValue('llmEnabled') === true && text.trim().length === 0) {
                throw new Error(t('llm.baseUrlRequired'));
              }
              if (!isHttpBaseUrl(text)) throw new Error(t('llm.baseUrlInvalid'));
            },
          },
        ]}
      >
        <Input
          placeholder={t('llm.baseUrlPlaceholder')}
          autoComplete="off"
          addonAfter={
            <Button type="link" size="small" icon={<ApiOutlined />} onClick={fillPlatformBaseUrl}>
              {t('llm.fillPlatform')}
            </Button>
          }
        />
      </Form.Item>

      <Form.Item name="llmKeySource" label={t('llm.keySource')} extra={t('llm.keySourceHelp')}>
        <Radio.Group
          optionType="button"
          options={[
            { value: 'downstream', label: t('llm.keySourceDownstream') },
            { value: 'custom', label: t('llm.keySourceCustom') },
          ]}
        />
      </Form.Item>

      {keySource === 'downstream' && isExternalLLMBaseUrl(baseUrl, window.location.host) ? (
        <Alert
          type="warning"
          showIcon
          message={t('llm.externalBaseUrlTitle', { host: llmBaseUrlHost(baseUrl) ?? '' })}
          description={t('llm.externalBaseUrlDescription')}
        />
      ) : null}

      {keySource === 'downstream' ? (
        <>
          {keysQuery.isError ? (
            <Alert
              type="warning"
              showIcon
              message={t('llm.downstreamKeysFailed')}
              description={errorText(keysQuery.error)}
              action={
                <Button size="small" onClick={() => void keysQuery.refetch()}>
                  {t('common:action.retry')}
                </Button>
              }
            />
          ) : null}
          <Form.Item
            name="llmDownstreamKeyId"
            label={t('llm.downstreamKey')}
            extra={t('llm.downstreamKeyHelp')}
            dependencies={['llmEnabled', 'llmKeySource']}
            rules={[
              {
                validator: async (_rule, value: number | undefined) => {
                  if (form.getFieldValue('llmEnabled') !== true) return;
                  if (normalizeQqbotLLMKeySource(form.getFieldValue('llmKeySource')) !== 'downstream') {
                    return;
                  }
                  if (typeof value !== 'number' || value <= 0) {
                    throw new Error(t('llm.downstreamKeyRequired'));
                  }
                },
              },
            ]}
          >
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              loading={keysQuery.isLoading}
              placeholder={t('llm.downstreamKeyPlaceholder')}
              notFoundContent={
                keysQuery.isLoading
                  ? t('llm.downstreamKeyLoading')
                  : t('llm.downstreamKeyEmpty')
              }
              options={downstreamKeyOptions}
            />
          </Form.Item>
        </>
      ) : (
        <>
          <Form.Item
            name="llmApiKey"
            label={t('llm.apiKey')}
            extra={t('llm.apiKeyHelp')}
            dependencies={['llmEnabled', 'llmKeySource']}
            rules={[
              {
                validator: async (_rule, value: string | undefined) => {
                  if (form.getFieldValue('llmEnabled') !== true) return;
                  if (normalizeQqbotLLMKeySource(form.getFieldValue('llmKeySource')) !== 'custom') {
                    return;
                  }
                  // A saved custom key is kept when the write-only field stays blank;
                  // an explicit clear is only valid while LLM replies are off.
                  if (settings.hasLLMApiKey) {
                    if (
                      form.getFieldValue('llmClearApiKey') === true &&
                      form.getFieldValue('llmEnabled') === true
                    ) {
                      throw new Error(t('llm.apiKeyRequired'));
                    }
                    return;
                  }
                  if ((value ?? '').trim().length === 0) {
                    throw new Error(t('llm.apiKeyRequired'));
                  }
                },
              },
            ]}
          >
            <Input.Password
              disabled={clearApiKey}
              placeholder={
                settings.hasLLMApiKey
                  ? t('llm.apiKeySavedPlaceholder')
                  : t('llm.apiKeyPlaceholder')
              }
              autoComplete="new-password"
            />
          </Form.Item>
          {settings.hasLLMApiKey ? (
            <Form.Item
              name="llmClearApiKey"
              valuePropName="checked"
              extra={llmEnabled ? t('llm.clearApiKeyDisabledHelp') : t('llm.clearApiKeyHelp')}
            >
              <Checkbox disabled={llmEnabled}>{t('llm.clearApiKey')}</Checkbox>
            </Form.Item>
          ) : null}
        </>
      )}

      <Flex wrap gap="small" align="center">
        <Button
          htmlType="button"
          icon={<CloudDownloadOutlined />}
          loading={modelsMutation.isPending}
          onClick={runFetchModels}
        >
          {t('llm.fetchModels')}
        </Button>
        <span className="mh-dp-secondary">{t('llm.fetchModelsHint')}</span>
      </Flex>
      {modelsError ? (
        <Alert
          type="error"
          showIcon
          message={t('llm.modelsFailed')}
          description={modelsError}
        />
      ) : null}
      {modelsResult && modelsResult.total > 0 ? (
        <Alert
          type="success"
          showIcon
          message={t('llm.modelsLoaded', { total: modelsResult.total })}
        />
      ) : null}
      {modelsResult && modelsResult.total === 0 ? (
        <Alert type="warning" showIcon message={t('llm.modelsEmpty')} />
      ) : null}

      <Form.Item
        name="llmDefaultModel"
        label={t('llm.defaultModel')}
        extra={t('llm.defaultModelHelp')}
        dependencies={['llmEnabled']}
        rules={[
          {
            validator: async (_rule, value: string | undefined) => {
              if (form.getFieldValue('llmEnabled') !== true) return;
              if ((value ?? '').trim().length === 0) {
                throw new Error(t('llm.defaultModelRequired'));
              }
            },
          },
        ]}
      >
        <Select
          showSearch
          optionFilterProp="label"
          placeholder={t('llm.defaultModelPlaceholder')}
          notFoundContent={t('llm.defaultModelEmpty')}
          options={modelOptions}
        />
      </Form.Item>

      <Form.Item
        name="llmHistoryTurns"
        label={t('llm.historyTurns')}
        extra={t('llm.historyTurnsHelp')}
        rules={[
          { required: true, message: t('llm.historyTurnsRequired') },
          {
            type: 'integer',
            min: QQBOT_LLM_HISTORY_MIN,
            max: QQBOT_LLM_HISTORY_MAX,
            message: t('llm.historyTurnsRequired'),
          },
        ]}
      >
        <InputNumber
          className="w-full"
          min={QQBOT_LLM_HISTORY_MIN}
          max={QQBOT_LLM_HISTORY_MAX}
          step={1}
          precision={0}
          placeholder={String(QQBOT_LLM_HISTORY_DEFAULT)}
        />
      </Form.Item>
    </Flex>
  );
}

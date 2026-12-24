import { useMemo, useState } from 'react';
import { Alert, App, Button, Empty, Flex, Select, Skeleton, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { InversionBlock, KeyPolicy, KeySources, ModelCatalog } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { formatDateTime } from '@/lib/format';
import { buildSourceIndex, formatLocale } from './helpers';

interface KeyInversionGuardProps {
  policy: KeyPolicy | null;
  sources: KeySources | undefined;
  catalog: ModelCatalog | undefined;
}

// FR-DK-038 / FR-UI-041：倒挂自动禁用（30min，到期仍倒挂自动续禁）。
// 自动巡检不需要预选规则；这里展示当前记录并提供手动禁用/解除（各 30min）。
export default function KeyInversionGuard({ policy, sources, catalog }: KeyInversionGuardProps) {
  const { t, i18n } = useTranslation(['keys', 'common']);
  const { message } = App.useApp();
  const { timeZone } = useRuntime();
  const locale = formatLocale(i18n.language);
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const [tokenId, setTokenId] = useState<number | undefined>(undefined);
  const [model, setModel] = useState<string | undefined>(undefined);
  const sourceIndex = useMemo(() => buildSourceIndex(sources), [sources]);

  const tokenOptions = useMemo(
    () =>
      Array.from(sourceIndex.tokenById.entries()).map(([id, found]) => ({
        value: id,
        label: `${found.site.name} / ${found.account.name} / ${found.token.name} (#${id})`,
      })),
    [sourceIndex],
  );
  const modelOptions = useMemo(
    () => (catalog?.models ?? []).map((item) => ({ value: item.name, label: item.name })),
    [catalog],
  );
  const rows = useMemo(
    () =>
      (policy?.inversionBlocks ?? [])
        .filter((block) => Date.parse(block.until) > Date.now())
        .sort((a, b) => {
          const aReleased = a.state === 'released' ? 1 : 0;
          const bReleased = b.state === 'released' ? 1 : 0;
          if (aReleased !== bReleased) return aReleased - bReleased;
          return Date.parse(a.until) - Date.parse(b.until);
        }),
    [policy?.inversionBlocks],
  );

  const refresh = async (keyId: number) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['keys', 'list'] }),
      queryClient.invalidateQueries({ queryKey: ['keys', 'detail', keyId] }),
      queryClient.invalidateQueries({ queryKey: ['keys', 'preview', keyId] }),
    ]);
  };
  const run = async (
    action: 'disable' | 'release',
    body: { tokenId: number; model: string },
  ) => {
    const keyId = policy?.id;
    if (!keyId || pending) return;
    const pendingKey = `${action}:${body.tokenId}:${body.model}`;
    setPending(pendingKey);
    try {
      if (action === 'disable') await api.disableKeyInversionBlock(keyId, body);
      else await api.releaseKeyInversionBlock(keyId, body);
      await refresh(keyId);
      message.success(t(action === 'disable' ? 'guard.messages.disabled' : 'guard.messages.released'));
    } catch (error) {
      message.error(error instanceof Error ? error.message : t('guard.messages.failed'));
    } finally {
      setPending(null);
    }
  };

  const columns: TableColumnsType<InversionBlock> = [
    {
      title: t('guard.col.model'),
      dataIndex: 'model',
      render: (value: string) => <Typography.Text strong>{value}</Typography.Text>,
    },
    {
      title: t('guard.col.upstream'),
      dataIndex: 'tokenId',
      render: (value: number) => {
        const found = sourceIndex.tokenById.get(value);
        return found
          ? `${found.site.name} / ${found.account.name} / ${found.token.name}`
          : `#${value}`;
      },
    },
    {
      title: t('guard.col.state'),
      dataIndex: 'state',
      width: 190,
      render: (value: string | undefined, block) => {
        const released = value === 'released';
        return (
          <Flex vertical gap={2}>
            <Tag color={released ? 'default' : 'warning'} className="mh-guard-tag">
              {released ? t('guard.state.released') : t('guard.state.blocked')}
            </Tag>
            <Typography.Text type="secondary">
              {block.source === 'manual' ? t('guard.source.manual') : t('guard.source.auto')}
            </Typography.Text>
          </Flex>
        );
      },
    },
    {
      title: t('guard.col.until'),
      dataIndex: 'until',
      width: 174,
      render: (value: string) => formatDateTime(value, locale, timeZone),
    },
    {
      title: t('guard.col.action'),
      key: 'action',
      width: 112,
      render: (_, block) => {
        const released = block.state === 'released';
        const action = released ? 'disable' : 'release';
        const pendingKey = `${action}:${block.tokenId}:${block.model}`;
        return (
          <Button
            size="small"
            htmlType="button"
            danger={!released}
            loading={pending === pendingKey}
            disabled={pending !== null && pending !== pendingKey}
            onClick={() => void run(action, { tokenId: block.tokenId, model: block.model })}
          >
            {released ? t('guard.action.disable') : t('guard.action.release')}
          </Button>
        );
      },
    },
  ];

  if (!policy?.id) {
    return (
      <Alert
        type="info"
        showIcon
        message={t('guard.title')}
        description={t('guard.createHint')}
      />
    );
  }

  return (
    <Flex vertical gap="middle">
      <Alert type="info" showIcon message={t('guard.title')} description={t('guard.hint')} />
      {sources === undefined ? (
        <Skeleton active paragraph={{ rows: 2 }} />
      ) : (
        <Table<InversionBlock>
          size="small"
          rowKey={(block) => `${block.tokenId}|${block.model}`}
          columns={columns}
          dataSource={rows}
          pagination={false}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('guard.empty')}
              />
            ),
          }}
        />
      )}
      <Flex align="end" gap="small" wrap>
        <Flex vertical gap={4}>
          <Typography.Text type="secondary">{t('guard.manual.token')}</Typography.Text>
          <Select
            showSearch
            allowClear
            optionFilterProp="label"
            style={{ width: 320 }}
            value={tokenId}
            onChange={(value?: number) => setTokenId(value)}
            options={tokenOptions}
            placeholder={t('guard.manual.tokenPlaceholder')}
            aria-label={t('guard.manual.token')}
          />
        </Flex>
        <Flex vertical gap={4}>
          <Typography.Text type="secondary">{t('guard.manual.model')}</Typography.Text>
          <Select
            showSearch
            allowClear
            style={{ width: 220 }}
            value={model}
            onChange={(value?: string) => setModel(value)}
            options={modelOptions}
            placeholder={t('guard.manual.modelPlaceholder')}
            aria-label={t('guard.manual.model')}
          />
        </Flex>
        <Button
          htmlType="button"
          type="primary"
          danger
          disabled={!tokenId || !model || pending !== null}
          loading={pending !== null && tokenId !== undefined && model !== undefined && pending === `disable:${tokenId}:${model}`}
          onClick={() => {
            if (!tokenId || !model) return;
            void run('disable', { tokenId, model });
          }}
        >
          {t('guard.manual.submit')}
        </Button>
      </Flex>
      <Typography.Text type="secondary">{t('guard.manual.note')}</Typography.Text>
    </Flex>
  );
}

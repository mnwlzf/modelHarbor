import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Flex, Form, Input, Select } from 'antd';
import { api } from '@/api/endpoints';
import { errorText } from '@/lib/errors';
import type { ReportFilterController } from './use-report-filters';

type Dimension = 'site' | 'account' | 'token' | 'key';
type Option = { value: number; label: string };
type ScopeTag = { key: Dimension | 'model'; label: string; value: string; clear: () => void };

export function useCostScope(controller: ReportFilterController) {
  const { t } = useTranslation(['cost', 'common']);
  const { filters } = controller;
  const sources = useQuery({ queryKey: ['key-sources'], queryFn: api.keySources });
  const keys = useQuery({ queryKey: ['downstream-keys'], queryFn: api.listKeys });
  const dimensionData = (key: Dimension, value: number | undefined, all: Option[], scoped: Option[],
    select: (id?: number) => void) => {
    const fallback = (id: number) => t(`common:filter.${key}Fallback`, { id });
    const selected = value === undefined ? undefined : all.find((option) => option.value === value) ?? {
      value, label: fallback(value),
    };
    return { key, value, selected, select, label: t(`common:filter.${key}`),
      options: selected && !scoped.some((option) => option.value === selected.value) ? [selected, ...scoped] : scoped };
  };
  const sites = sources.data?.sites ?? [];
  const siteOptions = sites.map(({ id, name }) => ({ value: id, label: name || t('common:filter.siteFallback', { id }) }));
  const accounts = sites.flatMap((site) => site.accounts.map((account) => ({ site, account,
    option: { value: account.id, label: [site.name, account.name].filter(Boolean).join(' / ') ||
      t('common:filter.accountFallback', { id: account.id }) },
  })));
  const tokens = accounts.flatMap(({ site, account }) => account.tokens.map((token) => ({ site, account,
    option: { value: token.id, label: [site.name, account.name, token.name].filter(Boolean).join(' / ') ||
      t('common:filter.tokenFallback', { id: token.id }) },
  })));
  const keyOptions = (keys.data ?? []).flatMap(({ id, name }) => id === undefined ? [] :
    [{ value: id, label: name || t('common:filter.keyFallback', { id }) }]);
  const sameSite = (id: number) => filters.siteId === undefined || filters.siteId === id;
  const dimensions = [
    dimensionData('site', filters.siteId, siteOptions, siteOptions, controller.selectSite),
    dimensionData('account', filters.accountId, accounts.map(({ option }) => option),
      accounts.filter(({ site }) => sameSite(site.id)).map(({ option }) => option), controller.selectAccount),
    dimensionData('token', filters.tokenId, tokens.map(({ option }) => option),
      tokens.filter(({ site, account }) => sameSite(site.id) && (filters.accountId === undefined || account.id === filters.accountId))
        .map(({ option }) => option), controller.selectToken),
    dimensionData('key', filters.keyId, keyOptions, keyOptions, controller.selectKey),
  ];
  const tags = dimensions.flatMap<ScopeTag>(({ key, label, selected, select }) => selected ?
    [{ key, label, value: selected.label, clear: () => select(undefined) }] : []);
  if (filters.model) tags.push({ key: 'model', label: t('common:filter.model'), value: filters.model, clear: () => controller.setModel() });
  return { dimensions, tags, sources, keys };
}

const PLACEHOLDERS: Record<Dimension, string> = {
  site: 'common:filter.allSites', account: 'common:filter.allAccounts',
  token: 'common:filter.allTokens', key: 'common:filter.allKeys',
};

export function CostFilterFields({ controller, scope }: {
  controller: ReportFilterController; scope: ReturnType<typeof useCostScope>;
}) {
  const { t } = useTranslation(['cost', 'common']);
  const [draft, setDraft] = useState(controller.filters.model ?? '');
  const error = scope.sources.error ?? scope.keys.error;
  return (
    <Flex vertical gap="middle">
      <p className="mh-cost-muted">{t('scope.hint')}</p>
      {error ? <Alert type="warning" showIcon message={t('common:filter.optionsError')} description={errorText(error)}
        action={<Button size="small" onClick={() => { void scope.sources.refetch(); void scope.keys.refetch(); }}>
          {t('common:action.retry')}
        </Button>} /> : null}
      <Form layout="vertical">
        {scope.dimensions.map(({ key, label, options, select, value }) => (
          <Form.Item key={key} label={label} htmlFor={`cost-filter-${key}`}>
            <Select<number> id={`cost-filter-${key}`} showSearch allowClear optionFilterProp="label"
              options={options} value={value} onChange={select} placeholder={t(PLACEHOLDERS[key])}
              loading={key === 'key' ? scope.keys.isLoading : scope.sources.isLoading} />
          </Form.Item>
        ))}
        <Form.Item label={t('common:filter.model')} htmlFor="cost-filter-model">
          <Input.Search id="cost-filter-model" aria-label={t('common:filter.model')} allowClear value={draft} placeholder={t('common:filter.modelPlaceholder')}
            enterButton={t('common:action.search')} onChange={(event) => {
              setDraft(event.target.value);
              if (event.target.value === '' && controller.filters.model) controller.setModel();
            }} onSearch={(value) => controller.setModel(value)} />
        </Form.Item>
      </Form>
      <Button disabled={!controller.hasFilters && !draft} onClick={() => { setDraft(''); controller.clearFilters(); }}>
        {t('common:action.clearFilters')}
      </Button>
    </Flex>
  );
}

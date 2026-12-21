import { Button, Alert, Space, Tooltip, Typography } from 'antd';
import type { ReactNode } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { UpstreamToken } from '@/api/types';
import { errorText, requestIdOf } from '@/lib/errors';
import { mergeTokenRow } from './management-display';

// FR-UI-004 / FR-UI-012: the upstream page owns this namespace; shared wording
// comes from common, never from raw server or upstream messages.
export const upstreamPlatforms = ['sub2api', 'new-api'] as const;
export type UpstreamPlatform = (typeof upstreamPlatforms)[number];

export const upstreamQueryKeys = {
  sites: ['sites'] as const,
  siteAccounts: (siteId: number) => ['site-accounts', siteId] as const,
  accountTokens: (accountId: number) => ['account-tokens', accountId] as const,
  tokenModels: (tokenId: number) => ['token-models', tokenId] as const,
  tokenGateway: (tokenId: number) => ['token-gateway', tokenId] as const,
  syncJobs: ['sync-jobs'] as const,
  // M4 management surface (docs/plan-m4.md §7).
  accountManagement: (accountId: number) => ['account-management', accountId] as const,
  accountSession: (accountId: number) => ['account-session', accountId] as const,
  accountKeyGroups: (accountId: number) => ['account-key-groups', accountId] as const,
};

// The pseudo locale is a layout aid, not a BCP 47 tag Intl accepts.
export function upstreamLocale(language: string | undefined): string {
  return language && language !== 'pseudo' ? language : 'zh-CN';
}

// Toasts carry both the localised reason and the server request ID for support.
export function errorToastText(error: unknown): string {
  const message = errorText(error);
  const requestId = requestIdOf(error);
  return requestId ? `${message} (${requestId})` : message;
}

// A management write can change snapshots, key bindings, billing and sync cursors at
// once; refresh the whole upstream surface instead of guessing which view went stale.
export function invalidateUpstreamSurface(queryClient: QueryClient, accountId?: number): void {
  queryClient.invalidateQueries({ queryKey: upstreamQueryKeys.sites });
  queryClient.invalidateQueries({ queryKey: ['site-accounts'] });
  queryClient.invalidateQueries({ queryKey: ['account-tokens'] });
  queryClient.invalidateQueries({ queryKey: ['token-models'] });
  queryClient.invalidateQueries({ queryKey: ['token-gateway'] });
  queryClient.invalidateQueries({ queryKey: upstreamQueryKeys.syncJobs });
  if (accountId !== undefined) {
    queryClient.invalidateQueries({ queryKey: upstreamQueryKeys.accountManagement(accountId) });
    queryClient.invalidateQueries({ queryKey: upstreamQueryKeys.accountSession(accountId) });
    queryClient.invalidateQueries({ queryKey: upstreamQueryKeys.accountKeyGroups(accountId) });
  } else {
    queryClient.invalidateQueries({ queryKey: ['account-management'] });
    queryClient.invalidateQueries({ queryKey: ['account-session'] });
    queryClient.invalidateQueries({ queryKey: ['account-key-groups'] });
  }
}

// FR-UI-012: apply a write's returned token to every cached account-token list right away.
// The following invalidation still refetches the canonical enriched rows, but the row the
// operator just changed no longer waits for that refetch (and stays correct while it is in
// flight). Unknown ids are ignored; rows outside the update keep their identity.
export function mergeAccountTokenCache(
  queryClient: QueryClient,
  update: Partial<UpstreamToken> & { id: number },
): void {
  queryClient.setQueriesData<{ tokens: UpstreamToken[]; total: number }>(
    { queryKey: ['account-tokens'] },
    (current) => {
      if (!current?.tokens) return current;
      const tokens = mergeTokenRow(current.tokens, update);
      return tokens === current.tokens ? current : { ...current, tokens };
    },
  );
}

interface ErrorAlertProps {
  error: unknown;
  title?: string;
  onRetry?: () => void;
  // FR-UX-008: the error state offers a second step besides retry (where to look next).
  troubleshoot?: ReactNode;
}

// FR-UI-007: errors show a readable localised reason plus retry, never a stack
// or raw upstream body. requestIdOf() keeps the diagnostic handle visible.
export function ErrorAlert({ error, title, onRetry, troubleshoot }: ErrorAlertProps) {
  const { t } = useTranslation(['upstream', 'common']);
  const requestId = requestIdOf(error);

  return (
    <Alert
      type="error"
      showIcon
      message={title ?? t('common:state.errorTitle')}
      description={
        <Space direction="vertical" size={2}>
          <Typography.Text>{errorText(error)}</Typography.Text>
          {requestId ? (
            <Typography.Text type="secondary">
              {t('common:api.requestId')}: {requestId}
            </Typography.Text>
          ) : null}
        </Space>
      }
      action={
        onRetry || troubleshoot ? (
          <Space direction="vertical" size={4}>
            {onRetry ? (
              <Button size="small" onClick={onRetry}>
                {t('common:action.retry')}
              </Button>
            ) : null}
            {troubleshoot}
          </Space>
        ) : undefined
      }
    />
  );
}

// FR-UP-024: the refresh token is issued by the upstream login together with the
// access token, so every refresh-token field says where to read it instead of
// leaving the operator to guess.
export function RefreshTokenHelp({ hint }: { hint: string }) {
  const { t } = useTranslation(['upstream', 'common']);
  return (
    <Space direction="vertical" size={2}>
      <Typography.Text type="secondary">{hint}</Typography.Text>
      <Typography.Text type="secondary">{t('account.form.refreshTokenHow')}</Typography.Text>
    </Space>
  );
}

export interface UpstreamStripItem {
  key: string;
  label: string;
  hint?: string;
  value: ReactNode;
  note?: string;
}

// FR-UI-012: the upstream pages share one compact conclusion strip. Unlike the
// general conclusion cards this exists to keep both split pages inside one viewport.
export function UpstreamStatStrip({
  items,
  ariaLabel,
}: {
  items: UpstreamStripItem[];
  ariaLabel: string;
}) {
  return (
    <section className="mh-us-strip" aria-label={ariaLabel}>
      {items.map((item) => (
        <div key={item.key} className="mh-us-strip-item">
          <div className="mh-us-strip-label">
            {item.hint ? (
              <Tooltip title={item.hint}>
                <span>{item.label}</span>
              </Tooltip>
            ) : (
              item.label
            )}
          </div>
          <div className="mh-us-strip-value">{item.value}</div>
          {item.note ? <div className="mh-us-strip-note">{item.note}</div> : null}
        </div>
      ))}
    </section>
  );
}

import { useState } from 'react';
import { Button, Empty, Flex, Skeleton, Tooltip } from 'antd';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useRuntime } from '@/app/runtime';
import { DASH } from '@/lib/format';
import { businessLabel, toggleBusinessState, type BusinessState } from '@/lib/status';
import { SettingsErrorAlert } from './SettingsErrorAlert';
import { SettingsSection } from './SettingsUi';

function databaseBusinessState(database: string): BusinessState {
  if (database === 'ready') return 'available';
  if (database === 'unavailable') return 'blocked';
  return 'pending';
}

interface RuntimeItem {
  key: string;
  label: string;
  value: string;
  hint?: string;
}

// FR-UI-020 / FR-UX-023: only render fields the M0 status endpoint actually returns.
// FR-UX-019: the runtime grid uses the shared status vocabulary; the raw endpoint
// wording stays reachable in a tooltip. Each item keeps label + value in plain
// elements because `.mh-st-runtime-item span` styles every nested span.
export function AboutCard() {
  const { t } = useTranslation(['settings', 'common']);
  const { status, statusLoading, statusError } = useRuntime();
  const queryClient = useQueryClient();
  const [retrying, setRetrying] = useState(false);

  const retryStatus = async () => {
    setRetrying(true);
    try {
      await queryClient.invalidateQueries({ queryKey: ['status'] });
    } finally {
      setRetrying(false);
    }
  };

  const databaseLabel = status
    ? status.database === 'ready'
      ? t('about.databaseReady')
      : status.database === 'unavailable'
        ? t('about.databaseUnavailable')
        : `${status.database}?`
    : DASH;

  const items: RuntimeItem[] = status
    ? [
        { key: 'name', label: t('common:field.name'), value: status.name || DASH },
        { key: 'version', label: t('common:field.version'), value: status.version || DASH },
        {
          key: 'database',
          label: t('about.database'),
          value: businessLabel(databaseBusinessState(status.database)),
          hint: databaseLabel,
        },
        { key: 'timeZone', label: t('common:timezone.label'), value: status.timeZone || DASH },
        {
          key: 'gateway',
          label: t('about.gatewayCapability'),
          value: businessLabel(toggleBusinessState(status.capabilities.gateway)),
          hint: status.capabilities.gateway ? t('about.enabled') : t('about.disabled'),
        },
        {
          key: 'workers',
          label: t('about.workersCapability'),
          value: businessLabel(toggleBusinessState(status.capabilities.workers)),
          hint: status.capabilities.workers ? t('about.enabled') : t('about.disabled'),
        },
      ]
    : [];

  return (
    <SettingsSection
      title={t('about.title')}
      description={t('about.description')}
      actions={
        <Button
          size="small"
          onClick={() => void retryStatus()}
          loading={retrying}
          disabled={retrying || statusLoading}
        >
          {t('common:action.refresh')}
        </Button>
      }
    >
      {statusLoading ? (
        <Skeleton active paragraph={{ rows: 6 }} />
      ) : (
        <Flex vertical gap="small">
          {statusError ? (
            <SettingsErrorAlert
              error={statusError}
              onRetry={() => void retryStatus()}
              retrying={retrying}
            />
          ) : null}
          {status ? (
            <>
              <div className="mh-st-runtime-grid">
                {items.map((item) => (
                  <div key={item.key} className="mh-st-runtime-item">
                    <span>{item.label}</span>
                    {item.hint ? (
                      <Tooltip title={item.hint}>
                        <b>{item.value}</b>
                      </Tooltip>
                    ) : (
                      <b>{item.value}</b>
                    )}
                  </div>
                ))}
              </div>
              <div className="mh-st-note">
                <span>
                  <strong>{t('about.notAvailableTitle')}</strong> —{' '}
                  {t('about.notAvailableDescription')}
                </span>
              </div>
            </>
          ) : statusError ? null : (
            <Empty description={t('about.statusUnavailable')} />
          )}
        </Flex>
      )}
    </SettingsSection>
  );
}

import type { ReactNode } from 'react';
import { Button, Flex } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

/** Shared tab heading: title, scope note and the refresh/add actions. */
export function NotificationTabHeader({
  title,
  description,
  refreshing,
  onRefresh,
  extra,
}: {
  title: string;
  description: string;
  refreshing: boolean;
  onRefresh: () => void;
  extra?: ReactNode;
}) {
  const { t } = useTranslation('common');
  return (
    <Flex wrap justify="space-between" align="center" gap="small">
      <div className="flex min-w-0 flex-col gap-1">
        <h2 className="text-xs font-semibold text-foreground">{title}</h2>
        <p className="mh-dp-secondary">{description}</p>
      </div>
      <Flex wrap gap="small" align="center">
        {extra}
        <Button size="small" icon={<ReloadOutlined />} loading={refreshing} onClick={onRefresh}>
          {t('action.refresh')}
        </Button>
      </Flex>
    </Flex>
  );
}

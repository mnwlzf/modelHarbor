// FR-QQ-001/002, FR-UI-020：机器人配置已并入全局设置；只暴露凭证/回调设置，不把活动与记录混在这里。
import { QqbotSettingsTab } from '@/features/qqbot/QqbotSettingsTab';
import type { QQBotOverview } from '@/api/types';
import { useTranslation } from 'react-i18next';
import { SettingsCard } from './SettingsCard';

export function SettingsQqbotCard({ overview }: { overview?: QQBotOverview }) {
  const { t } = useTranslation(['settings', 'common']);
  return (
    <SettingsCard
      title={t('robot.cardTitle')}
      description={t('robot.cardDescription')}
    >
      <QqbotSettingsTab overview={overview} embedded />
    </SettingsCard>
  );
}

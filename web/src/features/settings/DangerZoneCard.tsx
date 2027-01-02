import { useState } from 'react';
import { Button } from 'antd';
import { useTranslation } from 'react-i18next';
import { SettingsSection } from './SettingsUi';

// FR-UI-020 / FR-UX-017: the danger zone is isolated, collapsed by default and needs a
// second, explicit expansion before anything inside it is reachable. M0 has no
// clear-data, budget-reset or uninstall endpoint, so no destructive button is rendered.
// FR-UX-019: the container follows the shared data-page status vocabulary.
export function DangerZoneCard() {
  const { t } = useTranslation(['settings', 'common']);
  const [expanded, setExpanded] = useState(false);

  return (
    <SettingsSection title={t('danger.title')} description={t('danger.description')}>
      <div className="mh-st-danger-zone">
        <div className="mh-st-danger-zone-copy">
          <h3>{t('danger.unavailableTitle')}</h3>
          <p>{expanded ? t('danger.unavailableDescription') : t('danger.isolatedHint')}</p>
        </div>
        <div className="mh-st-section-actions">
          <Button
            size="small"
            danger
            type={expanded ? 'default' : 'primary'}
            onClick={() => setExpanded((current) => !current)}
            aria-expanded={expanded}
            aria-label={expanded ? t('danger.collapse') : t('danger.expand')}
          >
            {expanded ? t('danger.collapse') : t('danger.expand')}
          </Button>
        </div>
      </div>
    </SettingsSection>
  );
}

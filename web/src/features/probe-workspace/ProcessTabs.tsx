import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import './ProcessTabs.css';

// FR-UI-042 / FR-UI-044: the probe workspace exposes the causal ledger, the account-level
// process canvas and the model-level flow tab as sibling views of the same read-only
// snapshot. The tabs are plain links so switching views never drops the shell, and the
// disabled entries reserve room for the scheduling timeline and further views without
// pretending they already exist.
export type ProbeWorkspaceView = 'ledger' | 'canvas' | 'models';

export interface ProcessTabsProps {
  active: ProbeWorkspaceView;
}

export function ProcessTabs({ active }: ProcessTabsProps) {
  const { t } = useTranslation('probeWorkspace');

  return (
    <nav className="mh-probe-tabs" aria-label={t('tabs.aria')}>
      <span className="mh-probe-tabs-list">
        <Link
          to="/runtime/probe"
          className={`mh-probe-tab${active === 'ledger' ? ' is-active' : ''}`}
          aria-current={active === 'ledger' ? 'page' : undefined}
        >
          {t('tabs.ledger')}
        </Link>
        <Link
          to="/runtime/probe/canvas"
          className={`mh-probe-tab${active === 'canvas' ? ' is-active' : ''}`}
          aria-current={active === 'canvas' ? 'page' : undefined}
        >
          {t('tabs.canvas')}
        </Link>
        <Link
          to="/runtime/probe/models"
          className={`mh-probe-tab${active === 'models' ? ' is-active' : ''}`}
          aria-current={active === 'models' ? 'page' : undefined}
        >
          {t('tabs.models')}
        </Link>
      </span>
      <span className="mh-probe-tabs-sep" aria-hidden="true" />
      <span className="mh-probe-tabs-reserved">
        <span
          className="mh-probe-tab is-reserved"
          aria-disabled="true"
          title={t('tabs.reservedHint')}
        >
          {t('tabs.timeline')}
          <em>{t('tabs.reserved')}</em>
        </span>
        <span
          className="mh-probe-tab is-reserved"
          aria-disabled="true"
          title={t('tabs.reservedHint')}
        >
          {t('tabs.more')}
          <em>{t('tabs.reserved')}</em>
        </span>
      </span>
    </nav>
  );
}

import { useId } from 'react';
import { Alert, Space, Tag, Typography } from 'antd';
import { ExclamationCircleFilled } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { Attempt, RequestRecord } from '@/api/types';
import { formatNumber } from '@/lib/format';
import { businessColor, businessLabel, enumLabel, requestBusinessState } from '@/lib/status';
import { RequestErrorDetail } from './RequestErrorDetail';
import {
  attemptIdentity,
  failedAttempts,
  formatIdentityParts,
  normaliseErrorCode,
  unlistedRequestErrorCode,
  type IdentityTemplates,
} from './request-error';

interface RequestErrorPanelProps {
  record: RequestRecord;
  attempts: Attempt[];
  /** Localized code label resolver (reason dictionary first, then errors dictionary). */
  codeLabel: (code?: string) => string;
  /** Localized identity templates shared with the attempt cards and candidate table. */
  identityTemplates: IdentityTemplates;
}

// FR-RT-047 / FR-UI-015: the first thing a failed request shows after opening the drawer.
// It lists each failed attempt with its business/technical state, localized error code and
// resolved upstream identity (site / account / upstream key names plus their numeric IDs),
// and renders the captured raw error text verbatim. Successful requests never show this
// panel; a switched-away failure inside a succeeded request is rendered in its attempt card.
export function RequestErrorPanel({
  record,
  attempts,
  codeLabel,
  identityTemplates,
}: RequestErrorPanelProps) {
  const { t, i18n } = useTranslation(['traffic', 'common']);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const headingId = useId();
  const data = record.data;
  const failed = failedAttempts(attempts);
  const requestCode = normaliseErrorCode(data.errorCode);
  const topCode = unlistedRequestErrorCode(record, attempts);

  const errorCodeText = (code: string) => {
    const label = codeLabel(code);
    const hasLabel = label !== `${code}?`;
    return (
      <span className="mh-log-error-code">
        <span className="mh-log-error-code-label">{label}</span>
        {hasLabel ? <Typography.Text code>{code}</Typography.Text> : null}
      </span>
    );
  };

  return (
    <section className="mh-log-error-panel" aria-labelledby={headingId}>
      <header className="mh-log-error-head">
        <ExclamationCircleFilled className="mh-log-error-icon" aria-hidden="true" />
        <h3 className="mh-log-error-title" id={headingId}>
          {t('requests.detail.error.title')}
        </h3>
        {failed.length > 0 ? (
          <span className="mh-log-error-count">
            {t('requests.detail.error.failedCount', {
              count: formatNumber(failed.length, locale),
            })}
          </span>
        ) : null}
      </header>

      {failed.length > 0 && topCode ? (
        <div className="mh-log-error-request-code">
          <span className="mh-log-error-role">{t('requests.detail.error.requestCode')}</span>
          {errorCodeText(topCode)}
        </div>
      ) : null}

      {failed.length > 0 ? (
        <ol className="mh-log-error-list" role="list">
          {failed.map((attempt, index) => {
            const key = attempt.id ?? `${attempt.sequence ?? 'unknown'}-${index}`;
            const businessState = requestBusinessState(attempt.status);
            const technicalStatus = enumLabel('request', attempt.status);
            const code = normaliseErrorCode(attempt.data?.errorCode);
            const identity = formatIdentityParts(
              attemptIdentity(attempt),
              identityTemplates,
            );
            return (
              <li key={key} className="mh-log-error-item">
                <div className="mh-log-error-item-head">
                  <Space wrap size={8} align="center">
                    <span className="mh-log-error-ordinal">
                      {t('requests.detail.attempt.ordinal', {
                        sequence: formatNumber(attempt.sequence, locale),
                      })}
                    </span>
                    <Tag color={businessColor(businessState)}>{businessLabel(businessState)}</Tag>
                    <span className="mh-log-error-tech">{technicalStatus}</span>
                    {code ? errorCodeText(code) : null}
                  </Space>
                </div>

                <div className="mh-log-error-identity">
                  <span className="mh-log-error-identity-part">
                    <span className="mh-log-error-identity-role">
                      {t('requests.detail.attempt.siteId')}
                    </span>
                    <span className="mh-log-error-identity-value" title={identity.site}>
                      {identity.site}
                    </span>
                  </span>
                  <span className="mh-log-error-identity-part">
                    <span className="mh-log-error-identity-role">
                      {t('requests.detail.attempt.accountId')}
                    </span>
                    <span className="mh-log-error-identity-value" title={identity.account}>
                      {identity.account}
                    </span>
                  </span>
                  <span className="mh-log-error-identity-part">
                    <span className="mh-log-error-identity-role">
                      {t('requests.detail.attempt.tokenId')}
                    </span>
                    <span className="mh-log-error-identity-value" title={identity.token}>
                      {identity.token}
                    </span>
                  </span>
                </div>

                <RequestErrorDetail data={attempt.data} showMissing />
              </li>
            );
          })}
        </ol>
      ) : (
        <Alert
          type="info"
          showIcon
          message={
            attempts.length === 0
              ? requestCode
                ? t('requests.detail.error.noAttemptsTitle')
                : t('requests.detail.error.noAttempts')
              : t('requests.detail.error.noFailedAttempts')
          }
          description={
            requestCode ? (
              <Space direction="vertical" size={4}>
                {attempts.length === 0 ? (
                  <Typography.Text>
                    {t('requests.detail.error.noAttemptsWithCodeHint')}
                  </Typography.Text>
                ) : null}
                <Space size={6} wrap>
                  <Typography.Text type="secondary">
                    {t('requests.detail.error.requestCode')}
                  </Typography.Text>
                  {errorCodeText(requestCode)}
                </Space>
              </Space>
            ) : undefined
          }
        />
      )}
    </section>
  );
}

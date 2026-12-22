import { Alert, App, Button, Space, Typography } from 'antd';
import { CopyOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { AttemptData } from '@/api/types';
import { copyText } from '@/lib/clipboard';
import {
  errorDetailCopyText,
  errorDetailIsTruncated,
  errorDetailSourceLabel,
  errorDetailText,
  missingErrorDetailKind,
  type ErrorDetailSource,
} from './request-error';

type ErrorDetailData = Pick<
  AttemptData,
  'errorDetail' | 'errorDetailSource' | 'errorDetailTruncated'
>;

interface RequestErrorDetailProps {
  data: ErrorDetailData | null | undefined;
  /**
   * Render an explanatory notice when the attempt failed but no raw text was captured.
   * The top panel enables it for every failed attempt; attempt cards only enable it when
   * the top panel is not shown (e.g. a switched-away failure inside a succeeded request).
   */
  showMissing?: boolean;
}

// FR-RT-047 / FR-UI-015: shared raw-error block used by the top error panel and the attempt
// cards. The stored text is diagnostic data, so it is rendered as plain React text inside
// <pre> (never dangerouslySetInnerHTML): upstream bodies may contain HTML or secrets.
export function RequestErrorDetail({ data, showMissing = false }: RequestErrorDetailProps) {
  const { t } = useTranslation(['traffic', 'common']);
  const { message } = App.useApp();

  const detail = errorDetailText(data);
  const sourceLabels: Record<ErrorDetailSource, string> = {
    upstream_http_body: t('requests.detail.error.source.upstream_http_body'),
    upstream_body_read_error: t('requests.detail.error.source.upstream_body_read_error'),
    upstream_stream_event: t('requests.detail.error.source.upstream_stream_event'),
    transport_error: t('requests.detail.error.source.transport_error'),
  };
  const sourceLabel = errorDetailSourceLabel(data?.errorDetailSource, sourceLabels);

  const copyRaw = async () => {
    // FR-RT-047: copy the complete stored raw text, never the clipped/scrolled view.
    const raw = errorDetailCopyText(data);
    if (raw === null) return;
    if (await copyText(raw)) {
      message.success(t('requests.detail.error.copied'));
    } else {
      message.error(t('requests.detail.error.copyFailed'));
    }
  };

  if (detail === null) {
    if (!showMissing) return null;
    const missingKind = missingErrorDetailKind(data);
    return (
      <div className="mh-log-error-detail">
        <div className="mh-log-error-meta">
          <Space wrap size={8} align="center">
            <span className="mh-log-error-source">
              <span className="mh-log-error-meta-label">
                {t('requests.detail.error.sourceLabel')}
              </span>
              {sourceLabel ?? t('requests.detail.error.sourceUnknown')}
            </span>
            <span className="mh-log-error-sensitive" role="note">
              {t('requests.detail.error.sensitive')}
            </span>
          </Space>
        </div>
        <Alert
          type="info"
          showIcon
          message={
            missingKind === 'upstream_empty_body'
              ? t('requests.detail.error.emptyUpstreamBody')
              : t('requests.detail.error.missingDetail')
          }
          description={
            missingKind === 'upstream_empty_body'
              ? t('requests.detail.error.emptyUpstreamBodyHint')
              : t('requests.detail.error.missingDetailHint')
          }
        />
      </div>
    );
  }

  return (
    <div className="mh-log-error-detail">
      <div className="mh-log-error-meta">
        <Space wrap size={8} align="center">
          <span className="mh-log-error-source">
            <span className="mh-log-error-meta-label">
              {t('requests.detail.error.sourceLabel')}
            </span>
            {sourceLabel ?? t('requests.detail.error.sourceUnknown')}
          </span>
          <span className="mh-log-error-sensitive" role="note">
            {t('requests.detail.error.sensitive')}
          </span>
        </Space>
        <Button size="small" icon={<CopyOutlined />} onClick={() => void copyRaw()}>
          {t('requests.detail.error.copy')}
        </Button>
      </div>
      {errorDetailIsTruncated(data) ? (
        <Alert type="warning" showIcon message={t('requests.detail.error.truncated')} />
      ) : null}
      <pre
        className="mh-log-error-pre"
        tabIndex={0}
        aria-label={t('requests.detail.error.rawLabel')}
      >
        {detail}
      </pre>
    </div>
  );
}

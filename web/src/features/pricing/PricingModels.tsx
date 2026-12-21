import { useTranslation } from 'react-i18next';
import { Button, Empty, Table, Tooltip } from 'antd';
import type { TableColumnsType } from 'antd';
import { LineChartOutlined } from '@ant-design/icons';
import type { PricingModel } from '@/api/types';
import { DASH, formatNumber, formatUsd } from '@/lib/format';
import type { PricingSeriesFocus } from './PricingSeriesDrawer';

const READING_KEYS: Record<string, { title: string; body: string }> = {
  item1: { title: 'models.reading.item1Title', body: 'models.reading.item1Body' },
  item2: { title: 'models.reading.item2Title', body: 'models.reading.item2Body' },
  item3: { title: 'models.reading.item3Title', body: 'models.reading.item3Body' },
  item4: { title: 'models.reading.item4Title', body: 'models.reading.item4Body' },
};
const READING_ORDER = ['item1', 'item2', 'item3', 'item4'];

function rangeText(min: string | null, max: string | null, locale: string): string {
  if (min === null || min === undefined) return DASH;
  if (max !== null && max !== undefined && max !== min) {
    return `${formatUsd(min, locale)} – ${formatUsd(max, locale)}`;
  }
  return formatUsd(min, locale);
}

export interface PricingModelsProps {
  models: PricingModel[];
  loading: boolean;
  error: unknown;
  onPickModel: (model: string) => void;
  onOpenSeries: (focus: PricingSeriesFocus) => void;
  locale: string;
}

// FR-BILL-043 / FR-UI-033: model ranges and the "how to read the ledger" card. Prices are
// only comparable within one model across upstreams. Clicking a model switches back to the
// ledger tab with that model filter; the trend button still opens PricingSeriesDrawer.
export default function PricingModels({ models, loading, error, onPickModel, onOpenSeries, locale }: PricingModelsProps) {
  const { t } = useTranslation(['pricing', 'common']);

  const columns: TableColumnsType<PricingModel> = [
    {
      title: t('models.col.model'),
      key: 'model',
      width: 176,
      render: (_, model) => (
        <Tooltip title={t('models.pickHint')}>
          <Button
            type="link"
            size="small"
            className="mh-px-model-link"
            disabled={!model.model}
            onClick={(event) => {
              event.stopPropagation();
              onPickModel(model.model);
            }}
          >
            {model.model || DASH}
          </Button>
        </Tooltip>
      ),
    },
    {
      title: t('models.col.upstreams'),
      key: 'upstreams',
      width: 134,
      render: (_, model) => (
        <span className={`mh-px-tag-inline${model.upstreams > 1 ? ' is-primary' : ''}`}>
          {model.upstreams > 1
            ? t('models.upstreamsMulti', { count: formatNumber(model.upstreams, locale) })
            : t('models.upstreamsSingle')}
        </span>
      ),
    },
    {
      title: t('models.col.rows'),
      dataIndex: 'rows',
      width: 88,
      align: 'right',
      render: (value: number) => <span className="mh-px-num">{formatNumber(value, locale)}</span>,
    },
    {
      title: t('models.col.inputRange'),
      key: 'inputRange',
      width: 128,
      render: (_, model) => <span className="mh-px-range">{rangeText(model.inputMin, model.inputMax, locale)}</span>,
    },
    {
      title: t('models.col.outputRange'),
      key: 'outputRange',
      width: 128,
      render: (_, model) => <span className="mh-px-range">{rangeText(model.outputMin, model.outputMax, locale)}</span>,
    },
    {
      title: t('models.col.raises'),
      dataIndex: 'raises',
      width: 96,
      align: 'center',
      render: (value: number) => (
        <span className={`mh-px-tag-inline${value > 0 ? ' is-warn' : ' is-ok'}`}>{formatNumber(value, locale)}</span>
      ),
    },
    {
      title: t('models.col.note'),
      key: 'note',
      width: 214,
      render: (_, model) => {
        const multi = model.upstreams > 1;
        const mixed = model.inputMin !== model.inputMax || model.outputMin !== model.outputMax;
        return (
          <div className="mh-px-note-cell">
            <span>{multi ? t('models.noteMulti') : t('models.noteSingle')}</span>
            <small>{mixed ? t('models.rangeNoteMixed') : t('models.rangeNoteSame')}</small>
          </div>
        );
      },
    },
    {
      title: t('models.col.trend'),
      key: 'trend',
      width: 76,
      align: 'right',
      render: (_, model) => (
        <Button
          type="link"
          size="small"
          icon={<LineChartOutlined />}
          className="mh-px-trend-btn"
          onClick={(event) => {
            event.stopPropagation();
            onOpenSeries({ model: model.model });
          }}
        >
          {t('models.col.trend')}
        </Button>
      ),
    },
  ];

  const emptyText = error ? (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('common:state.errorTitle')} />
  ) : (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('models.empty')} />
  );

  return (
    <>
      <div className="mh-px-secondary">
        <section className="mh-px-card mh-px-model-card" aria-label={t('models.title')}>
          <div className="mh-px-card-head">
            <div>
              <h2 className="mh-px-card-title">{t('models.title')}</h2>
              <p className="mh-px-card-sub">{t('models.subtitle')}</p>
            </div>
            <span className="mh-px-head-note">{t('models.pickHint')}</span>
          </div>
          <Table<PricingModel>
            className="mh-px-table mh-px-model-table"
            rowKey={(model) => model.model}
            size="small"
            tableLayout="fixed"
            loading={loading && models.length === 0}
            columns={columns}
            dataSource={models}
            pagination={false}
            scroll={{ x: 1040 }}
            locale={{ emptyText }}
            rowClassName={() => 'mh-px-model-row'}
            onRow={(model) => ({
              tabIndex: 0,
              role: 'button',
              onClick: () => onPickModel(model.model),
              onKeyDown: (event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onPickModel(model.model);
                }
              },
            })}
          />
        </section>

        <aside className="mh-px-card mh-px-reading-card" aria-label={t('models.readingTitle')}>
          <div className="mh-px-card-head">
            <h2 className="mh-px-card-title">{t('models.readingTitle')}</h2>
            <span className="mh-px-head-note">{t('models.readingHint')}</span>
          </div>
          <div className="mh-px-reading-body">
            {READING_ORDER.map((key, index) => (
              <div key={key} className="mh-px-reading-item">
                <span className="mh-px-reading-no">{index + 1}</span>
                <div>
                  <strong>{t(READING_KEYS[key].title)}</strong>
                  <p>{t(READING_KEYS[key].body)}</p>
                </div>
              </div>
            ))}
          </div>
          <div className="mh-px-reading-foot">{t('models.readingFoot')}</div>
        </aside>
      </div>
      <div className="mh-px-foot">
        <span>{t('models.footLeft')}</span>
        <span>{t('models.footRight')}</span>
      </div>
    </>
  );
}

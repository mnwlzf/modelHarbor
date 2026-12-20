// FR-UI-016: the consumption page is the Bento cockpit (default: today) with
// aggregate drill-down drawers. Legacy statement/tab components remain in
// CostClassic.tsx for reference, but the routed page uses the Bento layout.
import { ConfigProvider } from 'antd';
import CostBento from './CostBento';

export default function CostPage() {
  return (
    <ConfigProvider>
      <CostBento />
    </ConfigProvider>
  );
}

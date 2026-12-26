import ProbeCanvasPage from './ProbeCanvasPage';

// FR-UI-044: "模型全流程" tab — the same read-only probe snapshot rendered as
// one account section per upstream account with one swimlane per routing model.
export default function ProbeModelsPage() {
  return <ProbeCanvasPage view="model" />;
}

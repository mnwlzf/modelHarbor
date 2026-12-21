// FR-UX-020: a clickable row must not hijack clicks that belong to a control inside it.
// SVG icons are Elements but not HTMLElements, so the check goes through `closest`
// (available on every Element) instead of an `instanceof HTMLElement` test.
export const ROW_INTERACTIVE_SELECTOR =
  'button, a, input, textarea, select, label, .ant-switch, .ant-select, .ant-typography-copy, [data-row-action]';

type ClosestTarget = EventTarget & { closest?: (selector: string) => unknown };

export function isInteractiveTarget(target: EventTarget | null): boolean {
  const candidate = target as ClosestTarget | null;
  return typeof candidate?.closest === 'function' && Boolean(candidate.closest(ROW_INTERACTIVE_SELECTOR));
}

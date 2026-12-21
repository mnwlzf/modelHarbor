// FR-UI-012: key pagination follows the available height so common desktop viewports
// stay on one screen. The range matches the approved design (3–7 keys per page).
export function keyPageSizeForHeight(height: number): number {
  if (height >= 920) return 7;
  if (height >= 860) return 6;
  if (height >= 820) return 5;
  if (height >= 770) return 4;
  return 3;
}

export const LEDGER_PAGE_SIZE = 5;

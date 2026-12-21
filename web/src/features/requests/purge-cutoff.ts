// FR-UI-028: safe request-log cleanup cutoff resolution.
// Pure functions with no imports so the node test runner can load them directly.
//
// The backend accepts an optional RFC3339 `before` cutoff. "all" intentionally has no
// cutoff; a custom date without a valid value is NOT "all" — it stays invalid so the UI
// can never fall back to clearing every eligible request by accident.

export const PURGE_CUTOFF_PRESETS = ['1h', '24h', '7d', 'all', 'custom'] as const;
export type PurgeCutoffPreset = (typeof PURGE_CUTOFF_PRESETS)[number];
export const DEFAULT_PURGE_CUTOFF_PRESET: PurgeCutoffPreset = '24h';
export const PURGE_CONFIRM_PHRASE = 'PURGE REQUEST LOGS';

const HOUR_MS = 60 * 60 * 1000;

export type PurgeBeforeResolution =
  | { valid: true; before?: string }
  | { valid: false };

function zonedMidnight(date: string, timeZone: string): string | null {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'shortOffset',
    });
    const offsetPart = formatter
      .formatToParts(new Date(`${date}T00:00:00Z`))
      .find((part) => part.type === 'timeZoneName')?.value;
    if (offsetPart === 'GMT' || offsetPart === 'UTC') {
      return new Date(`${date}T00:00:00Z`).toISOString();
    }
    const match = offsetPart?.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
    if (!match) return null;
    const sign = match[1];
    const hours = match[2].padStart(2, '0');
    const minutes = (match[3] ?? '00').padStart(2, '0');
    const instant = new Date(`${date}T00:00:00${sign}${hours}:${minutes}`);
    if (Number.isNaN(instant.getTime())) return null;
    return instant.toISOString();
  } catch {
    return null;
  }
}

/** Resolve the selection into the exact RFC3339 cutoff sent to preview and execute. */
export function resolvePurgeBefore(
  preset: PurgeCutoffPreset,
  anchorMs: number,
  timeZone: string,
  customDate?: string,
): PurgeBeforeResolution {
  if (preset === 'all') return { valid: true };
  if (preset === 'custom') {
    if (!customDate) return { valid: false };
    const before = zonedMidnight(customDate, timeZone);
    return before ? { valid: true, before } : { valid: false };
  }
  const span = preset === '1h' ? HOUR_MS : preset === '24h' ? 24 * HOUR_MS : 7 * 24 * HOUR_MS;
  return { valid: true, before: new Date(anchorMs - span).toISOString() };
}

export function isPurgeConfirmPhrase(value: string): boolean {
  return value === PURGE_CONFIRM_PHRASE;
}

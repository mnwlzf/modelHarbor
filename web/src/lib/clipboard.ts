// FR-UI-014 / DEC-031: the async Clipboard API is unavailable on plain-HTTP
// deployments and can be rejected by permissions policy or a lost user gesture.
// Try it first, then fall back to a hidden textarea plus execCommand('copy').
export interface ClipboardWriter {
  writeText(text: string): Promise<void>;
}

export interface CopyTextDeps {
  clipboard?: ClipboardWriter | null;
  document?: Document | null;
}

export async function copyText(text: string, deps: CopyTextDeps = {}): Promise<boolean> {
  const clipboard =
    deps.clipboard !== undefined
      ? deps.clipboard
      : typeof navigator !== 'undefined'
        ? navigator.clipboard
        : null;
  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the legacy path: an insecure context, a denied
      // permission, a cross-origin frame or an unfocused document all land here.
    }
  }
  const doc =
    deps.document !== undefined
      ? deps.document
      : typeof document !== 'undefined'
        ? document
        : null;
  return doc ? legacyCopyText(text, doc) : false;
}

function legacyCopyText(text: string, doc: Document): boolean {
  if (!doc.body || typeof doc.execCommand !== 'function') return false;
  const area = doc.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  area.tabIndex = -1;
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '-9999px';
  area.style.opacity = '0';
  const active = doc.activeElement as HTMLElement | null;
  const selection = typeof doc.getSelection === 'function' ? doc.getSelection() : null;
  const ranges: Range[] = [];
  if (selection) {
    for (let index = 0; index < selection.rangeCount; index += 1) {
      ranges.push(selection.getRangeAt(index));
    }
  }
  doc.body.appendChild(area);
  let copied = false;
  try {
    area.focus({ preventScroll: true });
    area.select();
    area.setSelectionRange(0, text.length);
    copied = doc.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    area.remove();
    try {
      if (selection) {
        selection.removeAllRanges();
        for (const range of ranges) selection.addRange(range);
      }
      active?.focus?.({ preventScroll: true });
    } catch {
      // Restoring focus/selection is best-effort and must not hide a successful copy.
    }
  }
  return copied;
}

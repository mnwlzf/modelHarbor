// FR-UI-040 / DEC-045: announcement text is authored as Markdown or HTML by the
// upstream site. Render it instead of showing raw syntax, but always pass it through
// a strict sanitizer first. Images and embeds are removed so opening this page never
// loads a third-party resource from the browser (FR-UI-010).

import DOMPurify from 'dompurify';
import { marked } from 'marked';

export const ANNOUNCEMENT_ALLOWED_TAGS = [
  'a', 'p', 'br', 'hr', 'strong', 'b', 'em', 'i', 'del', 's',
  'blockquote', 'code', 'pre', 'ol', 'ul', 'li',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
];

export const ANNOUNCEMENT_ALLOWED_ATTR = [
  'href', 'title', 'start', 'align', 'colspan', 'rowspan', 'scope',
];

export const ANNOUNCEMENT_FORBID_TAGS = [
  'script', 'noscript', 'img', 'picture', 'source', 'video', 'audio', 'iframe', 'object', 'embed',
  'form', 'input', 'button', 'select', 'textarea', 'style', 'link', 'meta',
  'base', 'svg', 'math',
];

// FR-UI-040: a few upstream titles contain inline Markdown emphasis (for example
// "**Notice**"). Render only emphasis/code inline for display; never allow links, blocks
// or media in titles, and never rewrite the stored upstream string.
export const ANNOUNCEMENT_INLINE_TAGS = ['strong', 'b', 'em', 'i', 'del', 's', 'code', 'br'];

export const ANNOUNCEMENT_SANITIZE_OPTIONS = {
  ALLOWED_TAGS: ANNOUNCEMENT_ALLOWED_TAGS,
  ALLOWED_ATTR: ANNOUNCEMENT_ALLOWED_ATTR,
  FORBID_TAGS: ANNOUNCEMENT_FORBID_TAGS,
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
};

/** Convert upstream Markdown (including GFM tables and raw HTML) to HTML. */
export function announcementMarkdownToHtml(content: string): string {
  if (!content.trim()) return '';
  const rendered = marked.parse(content, {
    async: false,
    breaks: true,
    gfm: true,
  });
  return typeof rendered === 'string' ? rendered : '';
}

/** Whitelist-only sanitization of upstream HTML (scripts, styles, media removed). */
export function sanitizeAnnouncementHtml(html: string): string {
  return DOMPurify.sanitize(html, ANNOUNCEMENT_SANITIZE_OPTIONS);
}

function hardenLinks(html: string): string {
  if (typeof document === 'undefined') return html;
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const anchor of template.content.querySelectorAll('a[href]')) {
    const href = anchor.getAttribute('href') ?? '';
    if (href.startsWith('#')) continue;
    anchor.setAttribute('target', '_blank');
    anchor.setAttribute('rel', 'noopener noreferrer nofollow');
  }
  return template.innerHTML;
}

/** Markdown/HTML -> sanitized HTML for the read-only announcement body. */
export function renderAnnouncementHtml(content: string): string {
  return hardenLinks(sanitizeAnnouncementHtml(announcementMarkdownToHtml(content)));
}

export function renderAnnouncementInline(content: string): string {
  if (!content.trim()) return '';
  const rendered = marked.parseInline(content, { async: false, breaks: false, gfm: true });
  const html = typeof rendered === 'string' ? rendered : '';
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ANNOUNCEMENT_INLINE_TAGS,
    ALLOWED_ATTR: [],
    FORBID_TAGS: ANNOUNCEMENT_FORBID_TAGS,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
}

// Collapsed timeline rows show a plain-text excerpt of the same sanitized Markdown.
export function announcementPlainText(content: string): string {
  const html = renderAnnouncementHtml(content)
    .replace(/<\/(p|li|h[1-6]|blockquote|tr|pre|table|ul|ol)>/gi, '$& ')
    .replace(/<br\s*\/?>/gi, ' ');
  const template = document.createElement('template');
  template.innerHTML = html;
  return (template.content.textContent ?? '').replace(/\s+/g, ' ').trim();
}

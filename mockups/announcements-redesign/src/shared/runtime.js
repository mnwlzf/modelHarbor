/* Shared read-only browser runtime for the announcements mockups.
   Data is the real production API snapshot inlined by build.mjs. No fetch/XHR. */
(function () {
  'use strict';

  const TIME_ZONE = 'Asia/Shanghai';
  const PARAM = {
    q: 'announcementQ',
    site: 'announcementSite',
    read: 'announcementRead',
    item: 'announcementItem',
    month: 'announcementMonth',
    sort: 'announcementSort',
  };
  const SNAP = JSON.parse(document.getElementById('snapshot').textContent);
  const RENDER = window.MHRender || {};

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[ch]);
  }

  function ico(name, cls) {
    return '<svg class="ico ' + (cls || '') + '" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
  }

  function parseTime(value) {
    const parsed = Date.parse(value == null ? '' : String(value));
    return Number.isFinite(parsed) ? parsed : 0;
  }

  // Same merge/sort semantics as web/src/features/announcements/announcements-model.ts:
  // one row per (siteId,id); a failed source stays a failure and never becomes "empty".
  function indexAnnouncements(response) {
    const byKey = new Map();
    const failures = [];
    let okSources = 0;
    for (const source of response.sources || []) {
      if (source.status !== 'ok') {
        failures.push({
          accountId: source.accountId,
          accountName: source.accountName,
          siteId: source.siteId,
          siteName: source.siteName,
          errorCode: source.errorCode || 'announcements_fetch_failed',
        });
        continue;
      }
      okSources += 1;
      for (const raw of source.announcements || []) {
        const key = source.siteId + ':' + raw.id;
        let group = byKey.get(key);
        if (!group) {
          group = {
            key,
            id: raw.id,
            siteId: source.siteId,
            siteName: source.siteName,
            title: raw.title,
            content: raw.content,
            notifyMode: raw.notifyMode,
            startsAt: raw.startsAt == null ? null : raw.startsAt,
            endsAt: raw.endsAt == null ? null : raw.endsAt,
            createdAt: raw.createdAt,
            updatedAt: raw.updatedAt,
            recipients: [],
            unreadCount: 0,
            readState: 'read',
          };
          byKey.set(key, group);
        }
        if (!group.recipients.some((recipient) => recipient.accountId === source.accountId)) {
          group.recipients.push({
            accountId: source.accountId,
            accountName: source.accountName,
            readAt: raw.readAt == null ? null : raw.readAt,
          });
        }
      }
    }
    const items = Array.from(byKey.values());
    for (const item of items) {
      item.recipients.sort((a, b) => a.accountId - b.accountId);
      item.unreadCount = item.recipients.filter((recipient) => recipient.readAt === null).length;
      item.readState = item.unreadCount === 0 ? 'read' : (item.unreadCount === item.recipients.length ? 'unread' : 'partial');
    }
    items.sort((a, b) => parseTime(b.createdAt) - parseTime(a.createdAt) || b.id - a.id);
    failures.sort((a, b) => a.siteId - b.siteId || a.accountId - b.accountId);
    return { items, failures, okSources, totalSources: (response.sources || []).length };
  }

  const INDEX = indexAnnouncements(SNAP);
  const ITEMS = INDEX.items;
  const SOURCES = SNAP.sources || [];
  const UNREAD_ITEMS = ITEMS.filter((item) => item.unreadCount > 0);

  function siteOptions() {
    const map = new Map();
    for (const item of ITEMS) {
      if (!map.has(item.siteId)) map.set(item.siteId, { siteId: item.siteId, siteName: item.siteName });
    }
    return Array.from(map.values()).sort((a, b) => a.siteName.localeCompare(b.siteName, 'zh-CN') || a.siteId - b.siteId);
  }

  function sitePalette(siteId) {
    const n = Number(siteId);
    if (!Number.isFinite(n) || n < 1) return 1;
    return ((Math.trunc(n) - 1) % 8) + 1;
  }

  function siteAccentAttrs(siteId) {
    return 'data-accent="' + sitePalette(siteId) + '"';
  }

  function readStateLabel(state) {
    if (state === 'unread') return '未读';
    if (state === 'partial') return '部分未读';
    return '已读';
  }

  function readStateIcon(state) {
    if (state === 'unread') return 'bell';
    if (state === 'partial') return 'half';
    return 'check';
  }

  function notifyLabel(mode) {
    return mode === 'popup' ? '弹窗提醒' : '静默';
  }

  function notifyShort(mode) {
    return mode === 'popup' ? '弹窗' : '静默';
  }

  function notifyIcon(mode) {
    return mode === 'popup' ? 'bell' : 'bellOff';
  }

  function partsOf(value) {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    const formatter = new Intl.DateTimeFormat('zh-CN', {
      timeZone: TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const parts = {};
    for (const part of formatter.formatToParts(date)) {
      if (part.type !== 'literal') parts[part.type] = part.value;
    }
    return parts;
  }

  function formatDateTime(value, options) {
    const p = partsOf(value);
    if (!p) return '—';
    const seconds = options && options.seconds ? ':' + p.second : '';
    return p.year + '/' + p.month + '/' + p.day + ' ' + p.hour + ':' + p.minute + seconds;
  }

  function formatDate(value) {
    const p = partsOf(value);
    return p ? p.year + '/' + p.month + '/' + p.day : '—';
  }

  function formatTime(value) {
    const p = partsOf(value);
    return p ? p.hour + ':' + p.minute : '—';
  }

  function formatMonthDay(value) {
    const p = partsOf(value);
    return p ? p.month + '月' + p.day + '日' : '—';
  }

  function renderTitle(title) {
    if (typeof RENDER.renderInline === 'function') return RENDER.renderInline(title);
    return esc(title);
  }

  function renderContent(content) {
    if (typeof RENDER.renderContent === 'function') return RENDER.renderContent(content);
    return '<p>' + esc(content) + '</p>';
  }

  function plainFromMarkdown(content) {
    const html = renderContent(content);
    const withBreaks = html
      .replace(/<\/(p|li|h[1-6]|blockquote|tr|pre|table|ul|ol)>/gi, '$& ')
      .replace(/<br\s*\/?>/gi, ' ');
    const template = document.createElement('template');
    template.innerHTML = withBreaks;
    return (template.content.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function readReceipts(item) {
    return {
      read: item.recipients.length - item.unreadCount,
      total: item.recipients.length,
      unread: item.unreadCount,
    };
  }

  function sourceStats() {
    const receipts = ITEMS.reduce((sum, item) => sum + item.recipients.length, 0);
    const readReceiptsCount = ITEMS.reduce((sum, item) => sum + item.recipients.length - item.unreadCount, 0);
    const popup = ITEMS.filter((item) => item.notifyMode === 'popup').length;
    const silent = ITEMS.filter((item) => item.notifyMode === 'silent').length;
    const unreadAccounts = new Set();
    for (const item of ITEMS) {
      for (const recipient of item.recipients) {
        if (recipient.readAt === null) unreadAccounts.add(recipient.accountId);
      }
    }
    return {
      total: ITEMS.length,
      unreadItems: UNREAD_ITEMS.length,
      unreadReceipts: receipts - readReceiptsCount,
      unreadAccounts: unreadAccounts.size,
      readReceipts: readReceiptsCount,
      totalReceipts: receipts,
      popup,
      silent,
      sites: siteOptions().length,
      sources: INDEX.totalSources,
      okSources: INDEX.okSources,
      failures: INDEX.failures.length,
    };
  }

  function siteSummary(siteId) {
    const items = ITEMS.filter((item) => item.siteId === siteId);
    const accounts = new Map();
    for (const item of items) {
      for (const recipient of item.recipients) {
        if (!accounts.has(recipient.accountId)) accounts.set(recipient.accountId, { accountId: recipient.accountId, accountName: recipient.accountName, read: 0, total: 0 });
        const account = accounts.get(recipient.accountId);
        account.total += 1;
        if (recipient.readAt !== null) account.read += 1;
      }
    }
    return {
      items,
      accounts: Array.from(accounts.values()).sort((a, b) => a.accountId - b.accountId),
      unreadItems: items.filter((item) => item.unreadCount > 0).length,
      unreadReceipts: items.reduce((sum, item) => sum + item.unreadCount, 0),
      readReceipts: items.reduce((sum, item) => sum + item.recipients.length - item.unreadCount, 0),
      totalReceipts: items.reduce((sum, item) => sum + item.recipients.length, 0),
    };
  }

  function accountInitial(name) {
    const text = String(name || '?').trim();
    return text ? Array.from(text)[0].toUpperCase() : '?';
  }

  function queryState() {
    const params = new URLSearchParams(window.location.search);
    const rawSite = params.get(PARAM.site);
    const siteId = rawSite && /^\d+$/.test(rawSite) && ITEMS.some((item) => item.siteId === Number(rawSite)) ? Number(rawSite) : null;
    const rawMonth = params.get(PARAM.month);
    const month = rawMonth && /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : null;
    return {
      q: params.get(PARAM.q) || '',
      siteId,
      unreadOnly: params.get(PARAM.read) === 'unread',
      item: params.get(PARAM.item) || null,
      month,
      sort: params.get(PARAM.sort) || '',
    };
  }

  function writeQuery(state, defaults) {
    const next = new URLSearchParams(window.location.search);
    const fallback = defaults || {};
    const setOrDelete = (key, value, emptyValue) => {
      if (value == null || value === '' || value === emptyValue) next.delete(key);
      else next.set(key, String(value));
    };
    setOrDelete(PARAM.q, state.q || '', '');
    setOrDelete(PARAM.site, state.siteId == null ? '' : state.siteId, '');
    setOrDelete(PARAM.read, state.unreadOnly ? 'unread' : '', '');
    setOrDelete(PARAM.item, state.item || '', '');
    setOrDelete(PARAM.month, state.month || '', '');
    setOrDelete(PARAM.sort, state.sort || '', '');
    if (fallback.itemOnly) {
      // Reserved for modal variants that keep only the selected item in the URL.
      next.delete(PARAM.q);
      next.delete(PARAM.site);
      next.delete(PARAM.read);
      next.delete(PARAM.month);
      next.delete(PARAM.sort);
    }
    const url = new URL(window.location.href);
    url.search = next.toString();
    try {
      window.history.replaceState(null, '', url.href);
    } catch (error) {
      /* file:// in a locked-down browser can reject history writes; interaction still works. */
    }
  }

  function toast(message) {
    const element = document.getElementById('toast');
    if (!element) return;
    element.textContent = message;
    element.classList.add('show');
    window.clearTimeout(toast.timer);
    toast.timer = window.setTimeout(() => element.classList.remove('show'), 2600);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (error) {
      /* Fall back to a selection-based copy below. */
    }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.left = '-9999px';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch (error) {
      return false;
    }
  }

  function bindShell() {
    const root = document.documentElement;
    const button = document.getElementById('theme-toggle');
    let saved = 'light';
    try {
      saved = window.localStorage.getItem('mh.ann.mock.theme') || 'light';
    } catch (error) {
      /* Storage can be unavailable on file://; light remains the default. */
    }
    function applyTheme(theme) {
      root.dataset.theme = theme;
      if (!button) return;
      button.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
      button.setAttribute('aria-label', theme === 'dark' ? '切换到浅色主题' : '切换到深色主题');
      button.innerHTML = ico(theme === 'dark' ? 'sun' : 'moon') + '<span>' + (theme === 'dark' ? '浅色' : '深色') + '</span>';
      try {
        window.localStorage.setItem('mh.ann.mock.theme', theme);
      } catch (error) {
        /* Ignore persistence failure. */
      }
    }
    applyTheme(saved === 'dark' ? 'dark' : 'light');
    if (button) {
      button.addEventListener('click', () => {
        const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
        applyTheme(next);
        document.dispatchEvent(new CustomEvent('themechange', { detail: next }));
      });
    }
    document.querySelectorAll('[data-toast]').forEach((element) => {
      element.addEventListener('click', (event) => {
        event.preventDefault();
        toast(element.getAttribute('data-toast'));
      });
    });
    const refresh = document.getElementById('refresh-btn');
    if (refresh) {
      refresh.addEventListener('click', () => {
        refresh.classList.add('is-spinning');
        window.setTimeout(() => refresh.classList.remove('is-spinning'), 650);
        toast('原型使用内嵌真实快照，不会发出网络请求；正式页面刷新才会重新读取来源');
      });
    }
    const badge = document.getElementById('nav-unread');
    if (badge) {
      const count = UNREAD_ITEMS.length;
      badge.textContent = String(count);
      badge.hidden = count === 0;
      badge.title = count + ' 条公告存在未读账号';
    }
  }

  window.MH = {
    TIME_ZONE,
    PARAM,
    SNAP,
    INDEX,
    ITEMS,
    SOURCES,
    UNREAD_ITEMS,
    esc,
    ico,
    parseTime,
    siteOptions,
    sitePalette,
    siteAccentAttrs,
    readStateLabel,
    readStateIcon,
    notifyLabel,
    notifyShort,
    notifyIcon,
    formatDateTime,
    formatDate,
    formatTime,
    formatMonthDay,
    partsOf,
    renderTitle,
    renderContent,
    plainFromMarkdown,
    readReceipts,
    sourceStats,
    siteSummary,
    accountInitial,
    queryState,
    writeQuery,
    toast,
    copyText,
    bindShell,
  };
})();

/* 方案 03 · 公告年表 — chronological, inline-expanding timeline with source coverage. */
(function () {
  'use strict';

  const MH = window.MH;
  const ITEMS = MH.ITEMS;
  const ITEM_BY_KEY = new Map(ITEMS.map((item) => [item.key, item]));
  const SNIPPETS = new Map(ITEMS.map((item) => [item.key, MH.plainFromMarkdown(item.content)]));
  const STATS = MH.sourceStats();
  const state = MH.queryState();
  let expandedKey = state.item && ITEM_BY_KEY.has(state.item) ? state.item : (ITEMS[0] ? ITEMS[0].key : null);
  let locateIndex = 0;

  const content = document.getElementById('content');
  const strip = document.getElementById('chrono-strip');
  const search = document.getElementById('chronicle-search');
  const searchBox = document.getElementById('chronicle-search-box');
  const searchClear = document.getElementById('chronicle-search-clear');
  const readSeg = document.getElementById('chronicle-read-seg');
  const countAll = document.getElementById('chronicle-count-all');
  const countUnread = document.getElementById('chronicle-count-unread');
  const clearButton = document.getElementById('chronicle-clear');
  const list = document.getElementById('chronicle-list');
  const aside = document.getElementById('chronicle-aside');
  const updated = document.getElementById('chronicle-updated');

  updated.textContent = '上次读取：' + MH.formatDateTime(MH.SNAP.generatedAt, { seconds: true });

  const SITE_ORDER = MH.siteOptions().map((site) => {
    const summary = MH.siteSummary(site.siteId);
    const latest = summary.items.reduce((max, item) => Math.max(max, MH.parseTime(item.createdAt)), 0);
    return Object.assign({}, site, { summary, latest });
  }).sort((a, b) => (b.summary.unreadReceipts - a.summary.unreadReceipts)
    || (b.latest - a.latest)
    || (a.siteId - b.siteId));

  function normalize(value) {
    return String(value == null ? '' : value).toLocaleLowerCase();
  }

  function matchesQuery(item, query) {
    const needle = normalize(query).trim();
    if (!needle) return true;
    return [item.title, item.content, item.siteName].concat(item.recipients.map((recipient) => recipient.accountName))
      .some((value) => normalize(value).includes(needle));
  }

  function monthKey(value) {
    const p = MH.partsOf(value);
    return p ? p.year + '-' + p.month : '';
  }

  function monthsOf(items) {
    const groups = new Map();
    for (const item of items) {
      const key = monthKey(item.createdAt);
      if (!key) continue;
      const p = MH.partsOf(item.createdAt);
      if (!groups.has(key)) groups.set(key, { key, year: p.year, month: p.month, items: [] });
      groups.get(key).items.push(item);
    }
    return Array.from(groups.values());
  }

  // Months and read counts ignore the month filter so they stay usable as navigation.
  function baseForMonths() {
    return ITEMS.filter((item) => {
      if (state.siteId !== null && item.siteId !== state.siteId) return false;
      if (state.unreadOnly && item.unreadCount === 0) return false;
      return matchesQuery(item, state.q);
    });
  }

  function scopedForCounts() {
    return ITEMS.filter((item) => {
      if (state.siteId !== null && item.siteId !== state.siteId) return false;
      if (state.month && monthKey(item.createdAt) !== state.month) return false;
      return matchesQuery(item, state.q);
    });
  }

  function visibleItems() {
    return ITEMS.filter((item) => {
      if (state.siteId !== null && item.siteId !== state.siteId) return false;
      if (state.month && monthKey(item.createdAt) !== state.month) return false;
      if (state.unreadOnly && item.unreadCount === 0) return false;
      return matchesQuery(item, state.q);
    });
  }

  function hasFilters() {
    return state.q.trim() !== '' || state.siteId !== null || state.unreadOnly || state.month !== null;
  }

  function emptyCopy() {
    if (STATS.totalSources === 0) {
      return { icon: 'users', title: '还没有可读取的账号', desc: '请先在「上游 › 账号」接入已启用且配置了管理凭证的 Sub2API 账号。', clear: false };
    }
    if (STATS.okSources === 0 && STATS.failures > 0) {
      return { icon: 'alert', title: '所有账号来源都读取失败', desc: '无法确认当前是否有公告，请先处理来源错误后重试。', clear: false };
    }
    if (hasFilters()) {
      return { icon: 'search', title: '没有符合条件的公告', desc: '调整搜索、站点、月份或阅读状态后再试。', clear: true };
    }
    if (STATS.failures > 0) {
      return { icon: 'alert', title: '已读取来源暂无公告', desc: `另有 ${STATS.failures} 个来源读取失败，是否收到公告仍然未知。`, clear: false };
    }
    return { icon: 'timeline', title: '暂无公告', desc: '已连接的 Sub2API 账号当前没有可见公告。', clear: false };
  }

  function renderStrip(monthGroups) {
    const times = ITEMS.map((item) => MH.parseTime(item.createdAt)).filter((value) => value > 0);
    const range = times.length > 0
      ? `${MH.formatDate(new Date(Math.min.apply(null, times)).toISOString())} — ${MH.formatDate(new Date(Math.max.apply(null, times)).toISOString())}`
      : '暂无发布时间';
    const ascending = monthGroups.slice().sort((a, b) => a.key.localeCompare(b.key));
    const monthsHtml = ascending.length === 0
      ? '<div class="month-index-empty">当前筛选下没有可定位的月份</div>'
      : `<div class="month-index" id="month-index" role="group" aria-label="月份索引">
          ${ascending.map((group) => `<button type="button" class="month-node${state.month === group.key ? ' is-active' : ''}" data-month="${group.key}" aria-pressed="${state.month === group.key ? 'true' : 'false'}" title="筛选 ${group.year} 年 ${Number(group.month)} 月 · ${group.items.length} 条公告">
            <span class="month-node-label">${Number(group.month)}月<em>${group.year}</em></span>
            <span class="month-node-dots">${group.items.map((item) => `<span class="month-dot site-accent" ${MH.siteAccentAttrs(item.siteId)} title="${MH.esc(item.siteName)}"></span>`).join('')}</span>
            <span class="month-node-count">${group.items.length} 条</span>
          </button>`).join('')}
        </div>`;
    const locate = STATS.unreadItems > 0
      ? `<button type="button" class="locate-unread" data-action="locate-unread" title="展开并滚动到第一条待读公告；再次点击可切换下一条">${MH.ico('bell')}<span><b>${STATS.unreadItems}</b> 条待读</span>${MH.ico('arrow', 'locate-arrow')}</button>`
      : `<span class="chrono-all-read">${MH.ico('check')}全部已读</span>`;
    const healthClass = STATS.failures === 0 ? '' : (STATS.okSources === 0 ? ' is-error' : ' is-warn');
    const healthText = STATS.failures === 0
      ? `${STATS.readReceipts} / ${STATS.totalReceipts} 回执已读 · ${STATS.okSources} / ${STATS.sources} 来源正常`
      : `${STATS.readReceipts} / ${STATS.totalReceipts} 回执已读 · ${STATS.failures} 个来源读取失败`;
    strip.innerHTML = `<div class="chrono-total">
        <span class="chrono-total-number">${STATS.total}</span>
        <div><div class="chrono-total-label">条公告 · ${STATS.sites} 个站点</div><div class="chrono-total-sub">${range}</div></div>
      </div>
      ${monthsHtml}
      <div class="chrono-side">${locate}<span class="chrono-health${healthClass}"><i></i>${healthText}</span></div>`;
  }

  function renderControls(scoped) {
    const unread = scoped.filter((item) => item.unreadCount > 0).length;
    countAll.textContent = String(scoped.length);
    countUnread.textContent = String(unread);
    readSeg.querySelectorAll('button').forEach((button) => {
      const active = (button.dataset.read === 'unread') === state.unreadOnly;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    searchBox.classList.toggle('has-value', search.value.length > 0);
    clearButton.hidden = !hasFilters();
  }

  function entryHtml(item, expanded) {
    const unread = item.unreadCount > 0;
    const p = MH.partsOf(item.createdAt);
    const receipts = MH.readReceipts(item);
    const updatedDiff = Math.abs(MH.parseTime(item.updatedAt) - MH.parseTime(item.createdAt));
    const validity = (item.startsAt ? MH.formatDateTime(item.startsAt) : '立即生效') + ' → ' + (item.endsAt ? MH.formatDateTime(item.endsAt) : '长期有效');
    const readTag = `<span class="tl-tag is-${item.readState}">${MH.ico(MH.readStateIcon(item.readState))}<span>${MH.readStateLabel(item.readState)}</span></span>`;
    const notifyTag = `<span class="tl-tag is-${item.notifyMode}">${MH.ico(MH.notifyIcon(item.notifyMode))}<span>${MH.notifyShort(item.notifyMode)}</span></span>`;
    const recipientChips = item.recipients.map((recipient) => {
      const recipientUnread = recipient.readAt === null;
      const status = recipientUnread ? '未读' : '已读 ' + MH.formatDateTime(recipient.readAt);
      return `<span class="tl-receipt${recipientUnread ? ' is-unread' : ''}" title="${MH.esc(recipient.accountName)} #${recipient.accountId} · ${status}">
        <span class="tl-receipt-avatar">${MH.esc(MH.accountInitial(recipient.accountName))}</span>
        <span class="tl-receipt-name">${MH.esc(recipient.accountName)}</span>
        ${MH.ico(recipientUnread ? 'bell' : 'check')}
        <span>${status}</span>
      </span>`;
    }).join('');
    const bodyId = 'tl-body-' + item.key;
    return `<article class="tl-entry site-accent${expanded ? ' is-expanded' : ''}${unread ? ' is-unread' : ''}" ${MH.siteAccentAttrs(item.siteId)} data-key="${MH.esc(item.key)}">
      <div class="tl-date"><span class="tl-day">${p ? Number(p.day) : '—'}</span><span class="tl-time">${p ? p.hour + ':' + p.minute : '—'}</span></div>
      <div class="tl-rail" aria-hidden="true"><span class="tl-dot"></span></div>
      <div class="tl-body">
        <div class="tl-card">
          <button type="button" class="tl-card-head" data-action="toggle" aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="${MH.esc(bodyId)}">
            <span class="tl-card-main">
              <span class="tl-meta"><span class="tl-site"><i></i>${MH.esc(item.siteName)}</span>${readTag}${notifyTag}</span>
              <span class="tl-title">${MH.renderTitle(item.title)}</span>
              <span class="tl-snippet">${MH.esc(SNIPPETS.get(item.key) || '')}</span>
            </span>
            <span class="tl-toggle"><span>${expanded ? '收起' : '展开全文'}</span>${MH.ico(expanded ? 'up' : 'down')}</span>
          </button>
          <div class="tl-expanded" id="${MH.esc(bodyId)}"${expanded ? '' : ' hidden'}>
            <div class="tl-expanded-inner">
              <div class="tl-detail-meta">
                <span>${MH.ico('clock')}发布 ${MH.formatDateTime(item.createdAt)}</span>
                ${updatedDiff >= 1000 ? `<span class="is-updated">${MH.ico('refresh')}更新 ${MH.formatDateTime(item.updatedAt)}</span>` : ''}
                <span>${MH.ico('bell')}生效：${validity}</span>
              </div>
              <div class="ann-prose tl-prose">${MH.renderContent(item.content)}</div>
              <div class="tl-receipts" aria-label="阅读回执">
                <span class="tl-receipts-title">${MH.ico('receipt')}阅读回执</span>
                ${recipientChips}
                <span class="tl-receipt-count">${receipts.read} / ${receipts.total} 已读</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </article>`;
  }

  function renderList(filtered) {
    if (filtered.length === 0) {
      const copy = emptyCopy();
      list.innerHTML = `<div class="chronicle-empty">
        ${MH.ico(copy.icon)}
        <strong>${copy.title}</strong>
        <p>${copy.desc}</p>
        ${copy.clear ? '<button type="button" class="btn" data-clear-filters>清除筛选</button>' : ''}
      </div>`;
      return;
    }
    const groups = monthsOf(filtered);
    list.innerHTML = groups.map((group) => `<section class="timeline-month" data-month="${group.key}" aria-label="${group.year} 年 ${Number(group.month)} 月">
      <div class="timeline-month-head"><span class="timeline-month-name">${group.year} 年 ${Number(group.month)} 月</span><span class="timeline-month-count">${group.items.length} 条公告</span><span class="timeline-month-rule"></span></div>
      <div class="timeline-entries">${group.items.map((item) => entryHtml(item, item.key === expandedKey)).join('')}</div>
    </section>`).join('');
  }

  function renderAside() {
    const percent = STATS.totalReceipts > 0 ? Math.round((STATS.readReceipts / STATS.totalReceipts) * 100) : 0;
    const rows = SITE_ORDER.map((site) => {
      const summary = site.summary;
      const sitePercent = summary.totalReceipts > 0 ? Math.round((summary.readReceipts / summary.totalReceipts) * 100) : 0;
      const active = state.siteId === site.siteId;
      const unread = summary.unreadReceipts > 0;
      return `<button type="button" class="ledger-site site-accent${active ? ' is-active' : ''}${unread ? ' has-unread' : ''}" ${MH.siteAccentAttrs(site.siteId)} data-site="${site.siteId}" aria-pressed="${active ? 'true' : 'false'}" title="点击筛选 ${MH.esc(site.siteName)} 的公告">
        <span class="ledger-row-top"><span class="ledger-name"><i></i>${MH.esc(site.siteName)}</span><span class="ledger-ratio"><b>${summary.readReceipts}</b> / ${summary.totalReceipts} 已读</span></span>
        <span class="ledger-bar"><i style="width:${sitePercent}%"></i></span>
        <span class="ledger-sub"><span>${summary.items.length} 条公告 · ${summary.accounts.length} 个账号</span>${unread ? `<em>${summary.unreadReceipts} 份回执未读</em>` : ''}</span>
      </button>`;
    }).join('');
    const sourceNote = STATS.failures === 0
      ? `${STATS.okSources} / ${STATS.sources} 个来源读取正常`
      : `${STATS.failures} 个来源读取失败，结果可能不完整`;
    aside.innerHTML = `<section class="source-ledger" aria-label="来源阅读覆盖">
      <div class="ledger-head"><div><div class="ledger-kicker">${MH.ico('layers')}<span>来源覆盖</span></div><h2 class="ledger-title">账号回执进度</h2></div><span class="ledger-percent">${percent}%</span></div>
      <div class="ledger-total-bar" role="progressbar" aria-label="全部账号回执已读比例" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><i style="width:${percent}%"></i></div>
      <div class="ledger-total-note">${STATS.readReceipts} / ${STATS.totalReceipts} 份账号回执已读 · ${sourceNote}</div>
      <div class="ledger-sites">${rows}</div>
      <div class="ledger-foot">${MH.ico('lock')}<span>点击站点可筛选年表；页面只读，展开公告不会改变上游已读状态。</span></div>
    </section>`;
  }

  function render() {
    const monthBase = baseForMonths();
    const monthGroups = monthsOf(monthBase);
    if (state.month && !monthGroups.some((group) => group.key === state.month)) state.month = null;
    const filtered = visibleItems();
    if (expandedKey && !filtered.some((item) => item.key === expandedKey)) {
      expandedKey = filtered.length > 0 ? filtered[0].key : null;
    }
    renderStrip(monthGroups);
    renderControls(scopedForCounts());
    renderList(filtered);
    renderAside();
    MH.writeQuery({
      q: state.q,
      siteId: state.siteId,
      unreadOnly: state.unreadOnly,
      item: expandedKey || '',
      month: state.month || '',
      sort: '',
    });
  }

  function locateUnread() {
    const targets = MH.UNREAD_ITEMS.slice().sort((a, b) => MH.parseTime(b.createdAt) - MH.parseTime(a.createdAt) || b.id - a.id);
    if (targets.length === 0) return;
    const target = targets[locateIndex % targets.length];
    locateIndex += 1;
    state.q = '';
    state.siteId = null;
    state.unreadOnly = false;
    state.month = null;
    search.value = '';
    expandedKey = target.key;
    render();
    window.requestAnimationFrame(() => {
      const entry = list.querySelector(`.tl-entry[data-key="${target.key}"]`);
      if (!entry) return;
      const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      entry.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
      entry.classList.add('is-located');
      window.setTimeout(() => entry.classList.remove('is-located'), 1650);
    });
  }

  function clearFilters() {
    state.q = '';
    state.siteId = null;
    state.unreadOnly = false;
    state.month = null;
    search.value = '';
    render();
    search.focus();
  }

  strip.addEventListener('click', (event) => {
    const monthButton = event.target.closest('.month-node');
    if (monthButton) {
      state.month = state.month === monthButton.dataset.month ? null : monthButton.dataset.month;
      render();
      return;
    }
    if (event.target.closest('[data-action="locate-unread"]')) locateUnread();
  });
  search.addEventListener('input', () => {
    state.q = search.value;
    render();
  });
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && search.value) {
      event.preventDefault();
      state.q = '';
      search.value = '';
      render();
    }
  });
  searchClear.addEventListener('click', () => {
    state.q = '';
    search.value = '';
    render();
    search.focus();
  });
  readSeg.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-read]');
    if (!button) return;
    state.unreadOnly = button.dataset.read === 'unread';
    render();
  });
  clearButton.addEventListener('click', clearFilters);
  aside.addEventListener('click', (event) => {
    const button = event.target.closest('.ledger-site');
    if (!button) return;
    const siteId = Number(button.dataset.site);
    state.siteId = state.siteId === siteId ? null : siteId;
    render();
  });
  list.addEventListener('click', (event) => {
    const clear = event.target.closest('[data-clear-filters]');
    if (clear) {
      clearFilters();
      return;
    }
    const head = event.target.closest('.tl-card-head');
    if (!head) return;
    const entry = head.closest('.tl-entry');
    if (!entry) return;
    const key = entry.dataset.key;
    const keyboard = event.detail === 0;
    expandedKey = expandedKey === key ? null : key;
    render();
    if (keyboard) {
      window.requestAnimationFrame(() => {
        const next = list.querySelector(`.tl-entry[data-key="${key}"] .tl-card-head`);
        if (next) next.focus({ preventScroll: true });
      });
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
    if (event.key === '/' && !typing) {
      event.preventDefault();
      search.focus();
      search.select();
    }
  });
  window.addEventListener('popstate', () => {
    const next = MH.queryState();
    state.q = next.q;
    state.siteId = next.siteId;
    state.unreadOnly = next.unreadOnly;
    state.month = next.month;
    expandedKey = next.item && ITEM_BY_KEY.has(next.item) ? next.item : (ITEMS[0] ? ITEMS[0].key : null);
    search.value = state.q;
    render();
  });

  MH.bindShell();
  search.value = state.q;
  render();
})();

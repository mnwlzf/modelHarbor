/* 方案 02 · 站点简报 — source-first board with a centered, keyboard-safe reader. */
(function () {
  'use strict';

  const MH = window.MH;
  const ITEMS = MH.ITEMS;
  const ITEM_BY_KEY = new Map(ITEMS.map((item) => [item.key, item]));
  const SNIPPETS = new Map(ITEMS.map((item) => [item.key, MH.plainFromMarkdown(item.content)]));
  const STATS = MH.sourceStats();
  const state = MH.queryState();
  let modalKey = state.item && ITEM_BY_KEY.has(state.item) ? state.item : null;
  let lastFocus = null;

  const content = document.getElementById('content');
  const hero = document.getElementById('bulletin-hero');
  const search = document.getElementById('bulletin-search');
  const searchBox = document.getElementById('bulletin-search-box');
  const searchClear = document.getElementById('bulletin-search-clear');
  const readSeg = document.getElementById('bulletin-read-seg');
  const countAll = document.getElementById('bulletin-count-all');
  const countUnread = document.getElementById('bulletin-count-unread');
  const clearButton = document.getElementById('bulletin-clear');
  const siteChips = document.getElementById('bulletin-site-chips');
  const board = document.getElementById('bulletin-board');
  const boardSub = document.getElementById('bulletin-board-sub');
  const updated = document.getElementById('bulletin-updated');
  const modal = document.getElementById('ann-modal');

  updated.textContent = '上次读取：' + MH.formatDateTime(MH.SNAP.generatedAt, { seconds: true });

  const SITE_ORDER = MH.siteOptions().map((site) => {
    const summary = MH.siteSummary(site.siteId);
    const latest = summary.items.reduce((max, item) => Math.max(max, MH.parseTime(item.createdAt)), 0);
    return Object.assign({}, site, { summary, latest });
  }).sort((a, b) => (b.summary.unreadItems - a.summary.unreadItems)
    || (b.latest - a.latest)
    || (b.summary.items.length - a.summary.items.length)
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

  function scopedItems() {
    return ITEMS.filter((item) => {
      if (state.siteId !== null && item.siteId !== state.siteId) return false;
      return matchesQuery(item, state.q);
    });
  }

  function visibleItems() {
    return scopedItems().filter((item) => !state.unreadOnly || item.unreadCount > 0);
  }

  function hasFilters() {
    return state.q.trim() !== '' || state.siteId !== null || state.unreadOnly;
  }

  function focusIsActive() {
    return state.unreadOnly && state.q.trim() === '' && state.siteId === null;
  }

  function emptyCopy() {
    if (STATS.totalSources === 0) {
      return { icon: 'users', title: '还没有可读取的账号', desc: '请先在「上游 › 账号」接入已启用且配置了管理凭证的 Sub2API 账号。', clear: false };
    }
    if (STATS.okSources === 0 && STATS.failures > 0) {
      return { icon: 'alert', title: '所有账号来源都读取失败', desc: '无法确认当前是否有公告，请先处理来源错误后重试。', clear: false };
    }
    if (hasFilters()) {
      return { icon: 'search', title: '没有符合条件的公告', desc: '调整搜索、站点或阅读状态筛选后再试。', clear: true };
    }
    if (STATS.failures > 0) {
      return { icon: 'alert', title: '已读取来源暂无公告', desc: `另有 ${STATS.failures} 个来源读取失败，是否收到公告仍然未知。`, clear: false };
    }
    return { icon: 'inbox', title: '暂无公告', desc: '已连接的 Sub2API 账号当前没有可见公告。', clear: false };
  }

  function renderHero() {
    const unreadByAccount = new Map();
    for (const item of MH.UNREAD_ITEMS) {
      for (const recipient of item.recipients) {
        if (recipient.readAt !== null) continue;
        const current = unreadByAccount.get(recipient.accountId) || { name: recipient.accountName, count: 0 };
        current.count += 1;
        unreadByAccount.set(recipient.accountId, current);
      }
    }
    const unreadAccounts = Array.from(unreadByAccount.values());
    const unreadSiteNames = Array.from(new Set(MH.UNREAD_ITEMS.map((item) => item.siteName)));
    const hasUnread = STATS.unreadItems > 0;
    const active = focusIsActive();
    let detail;
    if (hasUnread) {
      detail = `<strong>${MH.esc(unreadAccounts.map((account) => account.name).join('、'))}</strong> 尚未读取，涉及 ${MH.esc(unreadSiteNames.join('、'))} 的 ${STATS.unreadItems} 条公告。`;
    } else {
      detail = '当前所有可见账号都已读取各自收到的公告。';
    }
    const footnote = hasUnread
      ? `当前 ${STATS.readReceipts} / ${STATS.totalReceipts} 份阅读回执已读`
      : `${STATS.readReceipts} / ${STATS.totalReceipts} 份阅读回执已读`;
    const focusButton = hasUnread || active
      ? `<button type="button" class="focus-btn" data-action="focus-unread">${MH.ico(active ? 'inbox' : 'bell')}<span>${active ? '查看全部' : '只看未读'}</span>${active ? '' : MH.ico('arrow')}</button>`
      : '';
    const popupPercent = STATS.total > 0 ? (STATS.popup / STATS.total) * 100 : 0;
    const silentPercent = STATS.total > 0 ? (STATS.silent / STATS.total) * 100 : 0;
    const healthClass = STATS.failures === 0 ? '' : (STATS.okSources === 0 ? ' is-error' : ' is-warn');
    const healthTitle = STATS.failures === 0 ? '全部来源读取正常' : (STATS.okSources === 0 ? '所有来源读取失败' : `${STATS.failures} 个来源读取失败`);
    const sourcePills = MH.SOURCES.length === 0
      ? '<span class="source-pill">暂无可读取账号</span>'
      : MH.SOURCES.map((source) => {
        const failed = source.status !== 'ok';
        const tip = `${source.siteName} / ${source.accountName} · ${failed ? (source.errorCode || 'announcements_fetch_failed') : '读取正常'}`;
        return `<span class="source-pill${failed ? ' is-failed' : ''}" title="${MH.esc(tip)}"><i></i>${MH.esc(source.accountName)}</span>`;
      }).join('');
    hero.innerHTML = `<section class="focus-card${hasUnread ? '' : ' is-all-read'}" aria-label="未读公告提醒">
        <div class="focus-body">
          <div class="focus-kicker"><span class="focus-pulse"></span><span>${hasUnread ? '需要关注' : '阅读状态'}</span></div>
          <div class="focus-main"><span class="focus-number">${STATS.unreadItems}</span><span class="focus-unit">${hasUnread ? '条公告有未读账号' : '条公告待读'}</span></div>
          <div class="focus-detail">${detail}</div>
        </div>
        <div class="focus-actions"><span class="focus-footnote">${footnote}</span>${focusButton}</div>
        <span class="focus-watermark" aria-hidden="true">${MH.ico(hasUnread ? 'bell' : 'check')}</span>
      </section>
      <section class="metric-card total-card" aria-label="公告总量与提醒方式">
        <div class="metric-head"><span class="metric-kicker">公告总量</span><span class="metric-icon">${MH.ico('layers')}</span></div>
        <div class="total-main"><span class="total-number">${STATS.total}</span><span class="total-unit">条</span></div>
        <div class="total-sub">来自 ${STATS.sites} 个站点 · 按站点与公告 ID 去重</div>
        <div class="mode-bar" aria-hidden="true"><span class="is-popup" style="width:${popupPercent}%"></span><span class="is-silent" style="width:${silentPercent}%"></span></div>
        <div class="mode-legend">
          <span><i class="is-popup"></i>弹窗提醒 <b>${STATS.popup}</b></span>
          <span><i class="is-silent"></i>静默 <b>${STATS.silent}</b></span>
        </div>
      </section>
      <section class="metric-card health-card" aria-label="来源读取健康">
        <div class="health-top">
          <div><div class="metric-kicker">来源读取</div><div class="health-title${healthClass}">${healthTitle}</div></div>
          <div class="health-fraction${healthClass}"><strong>${STATS.okSources}</strong><span>/ ${STATS.sources}</span></div>
        </div>
        <div class="source-pills">${sourcePills}</div>
      </section>`;
  }

  function renderToolbar(scoped) {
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

  function renderSiteChips() {
    const sites = MH.siteOptions().slice().sort((a, b) => a.siteId - b.siteId);
    const allActive = state.siteId === null;
    let html = `<button type="button" class="site-chip${allActive ? ' is-active' : ''}" data-site="all" aria-pressed="${allActive ? 'true' : 'false'}"><span>全部</span><span class="site-chip-count">${ITEMS.length}</span></button>`;
    html += sites.map((site) => {
      const summary = MH.siteSummary(site.siteId);
      const active = state.siteId === site.siteId;
      const unread = summary.unreadItems > 0 ? `<span class="site-chip-unread" title="${summary.unreadItems} 条公告存在未读账号">${summary.unreadItems}</span>` : '';
      return `<button type="button" class="site-chip site-accent${active ? ' is-active' : ''}" ${MH.siteAccentAttrs(site.siteId)} data-site="${site.siteId}" aria-pressed="${active ? 'true' : 'false'}">
        <span class="site-chip-dot"></span><span>${MH.esc(site.siteName)}</span><span class="site-chip-count">${summary.items.length}</span>${unread}
      </button>`;
    }).join('');
    siteChips.innerHTML = html;
  }

  function groupBySite(filtered) {
    const groups = new Map();
    for (const item of filtered) {
      if (!groups.has(item.siteId)) groups.set(item.siteId, []);
      groups.get(item.siteId).push(item);
    }
    return SITE_ORDER.filter((site) => groups.has(site.siteId)).map((site) => ({ site, items: groups.get(site.siteId) }));
  }

  function spansFor(count) {
    if (count === 1) return [12];
    if (count === 2) return [7, 5];
    if (count === 3) return [7, 5, 12];
    if (count === 4) return [7, 5, 6, 6];
    return [7, 5].concat(Array.from({ length: count - 2 }, (_, index) => (count === 5 ? 4 : 6)));
  }

  function renderBoard(filtered) {
    const groups = groupBySite(filtered);
    boardSub.textContent = `${groups.length} 个站点 · ${filtered.length} 条公告`;
    if (groups.length === 0) {
      const copy = emptyCopy();
      board.innerHTML = `<div class="board-empty"><div class="empty">
        ${MH.ico(copy.icon)}
        <strong>${copy.title}</strong>
        <p>${copy.desc}</p>
        ${copy.clear ? '<button type="button" class="btn" data-clear-filters>清除筛选</button>' : ''}
      </div></div>`;
      return;
    }
    const spans = spansFor(groups.length);
    board.innerHTML = groups.map((group, index) => {
      const span = spans[index] || 6;
      const wide = span >= 7;
      const site = group.site;
      const items = group.items;
      const accounts = new Map();
      for (const item of items) {
        for (const recipient of item.recipients) {
          if (!accounts.has(recipient.accountId)) accounts.set(recipient.accountId, { name: recipient.accountName, read: 0, total: 0 });
          const account = accounts.get(recipient.accountId);
          account.total += 1;
          if (recipient.readAt !== null) account.read += 1;
        }
      }
      const accountList = Array.from(accounts.values()).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
      const unreadItems = items.filter((item) => item.unreadCount > 0).length;
      const totalReceipts = items.reduce((sum, item) => sum + item.recipients.length, 0);
      const readReceipts = items.reduce((sum, item) => sum + item.recipients.length - item.unreadCount, 0);
      const statePill = unreadItems > 0
        ? `<span class="site-state-pill is-unread">${MH.ico('half')}<span>${unreadItems} 条待读</span></span>`
        : `<span class="site-state-pill">${MH.ico('check')}<span>全部已读</span></span>`;
      const accountChips = accountList.map((account) => `<span class="account-chip${account.read < account.total ? ' has-unread' : ''}" title="${MH.esc(account.name)} 在当前列表已读 ${account.read} / ${account.total} 条"><i></i><span>${MH.esc(account.name)}</span><em>${account.read}/${account.total}</em></span>`).join('');
      const cards = items.map((item) => {
        const unread = item.unreadCount > 0;
        const receipts = MH.readReceipts(item);
        const readTag = `<span class="notice-tag is-${item.readState}">${MH.ico(MH.readStateIcon(item.readState))}<span>${MH.readStateLabel(item.readState)}</span></span>`;
        const notifyTag = `<span class="notice-tag is-${item.notifyMode}">${MH.ico(MH.notifyIcon(item.notifyMode))}<span>${MH.notifyShort(item.notifyMode)}</span></span>`;
        return `<button type="button" class="notice-card${unread ? ' is-unread' : ''}" data-key="${MH.esc(item.key)}" aria-label="查看全文：${MH.esc(item.title)}">
          <span class="notice-top"><span class="notice-tags">${readTag}${notifyTag}</span><span class="notice-date">${MH.formatDate(item.createdAt)}</span></span>
          <span class="notice-title">${MH.renderTitle(item.title)}</span>
          <span class="notice-snippet">${MH.esc(SNIPPETS.get(item.key) || '')}</span>
          <span class="notice-foot"><span class="notice-receipt${unread ? ' is-partial' : ''}">${receipts.read} / ${receipts.total} 已读</span><span class="notice-open"><span>查看全文</span>${MH.ico('arrow')}</span></span>
        </button>`;
      }).join('');
      return `<article class="site-panel site-accent span-${span}${wide ? ' is-wide' : ''}${items.length === 1 ? ' is-single' : ''}" ${MH.siteAccentAttrs(site.siteId)} data-site-id="${site.siteId}" aria-label="${MH.esc(site.siteName)} 的公告">
        <header class="site-panel-head">
          <div class="site-identity">
            <span class="site-monogram">${MH.esc(MH.accountInitial(site.siteName))}</span>
            <div class="site-name-block">
              <div class="site-name-row"><h3 class="site-name">${MH.esc(site.siteName)}</h3></div>
              <div class="site-counts">${items.length} 条公告 · ${accountList.length} 个账号 · ${readReceipts} / ${totalReceipts} 份回执已读</div>
            </div>
          </div>
          ${statePill}
        </header>
        <div class="site-accounts">${accountChips}</div>
        <div class="site-items">${cards}</div>
      </article>`;
    }).join('');
  }

  function modalHtml(item) {
    const receipts = MH.readReceipts(item);
    const percent = receipts.total > 0 ? Math.round((receipts.read / receipts.total) * 100) : 0;
    const updatedDiff = Math.abs(MH.parseTime(item.updatedAt) - MH.parseTime(item.createdAt));
    const readTag = `<span class="tag ${item.readState === 'read' ? 'plain' : 'amber'}">${MH.ico(MH.readStateIcon(item.readState))}<span>${MH.readStateLabel(item.readState)}</span></span>`;
    const notifyTag = `<span class="tag ${item.notifyMode === 'popup' ? 'violet' : 'plain'}">${MH.ico(MH.notifyIcon(item.notifyMode))}<span>${MH.notifyLabel(item.notifyMode)}</span></span>`;
    const recipients = item.recipients.map((recipient) => {
      const unread = recipient.readAt === null;
      return `<li class="side-recipient${unread ? ' is-unread' : ''}">
        <span class="side-avatar">${MH.esc(MH.accountInitial(recipient.accountName))}</span>
        <span class="side-recipient-main"><span class="side-recipient-name">${MH.esc(recipient.accountName)}</span><span class="side-recipient-id">#${recipient.accountId}</span></span>
        <span class="side-recipient-state${unread ? ' is-unread' : ''}">${MH.ico(unread ? 'bell' : 'check')}<span>${unread ? '未读' : MH.formatDate(recipient.readAt)}</span></span>
      </li>`;
    }).join('');
    return `<div class="ann-backdrop" data-modal-close></div>
      <div class="ann-dialog site-accent" ${MH.siteAccentAttrs(item.siteId)} role="dialog" aria-modal="true" aria-labelledby="ann-modal-title" tabindex="-1">
        <button type="button" class="ann-close" data-modal-close aria-label="关闭公告" title="关闭 (Esc)">${MH.ico('close')}</button>
        <div class="ann-dialog-main">
          <div class="ann-dialog-scroll" id="ann-dialog-scroll">
            <div class="modal-origin">
              <span class="modal-monogram">${MH.esc(MH.accountInitial(item.siteName))}</span>
              <span class="modal-site">${MH.esc(item.siteName)}</span>
              <span class="modal-origin-sep">/</span>
              <span class="modal-id">公告 #${item.id}</span>
            </div>
            <div class="modal-tags">${readTag}${notifyTag}</div>
            <h2 class="modal-title" id="ann-modal-title">${MH.renderTitle(item.title)}</h2>
            <div class="modal-date">
              <span>${MH.ico('clock')}发布于 ${MH.formatDateTime(item.createdAt)}</span>
              ${updatedDiff >= 1000 ? `<span class="is-updated">${MH.ico('refresh')}更新于 ${MH.formatDateTime(item.updatedAt)}</span>` : ''}
            </div>
            <div class="modal-divider"></div>
            <div class="ann-prose modal-prose">${MH.renderContent(item.content)}</div>
          </div>
        </div>
        <aside class="ann-dialog-side" aria-label="公告信息与阅读回执">
          <div class="side-section">
            <div class="side-kicker">${MH.ico('info')}<span>公告信息</span></div>
            <dl class="meta-list">
              <div><dt>站点</dt><dd><span class="meta-site"><i></i>${MH.esc(item.siteName)}</span></dd></div>
              <div><dt>提醒方式</dt><dd>${MH.notifyLabel(item.notifyMode)}</dd></div>
              <div><dt>生效时间</dt><dd>${item.startsAt ? MH.formatDateTime(item.startsAt) : '立即生效'}</dd></div>
              <div><dt>结束时间</dt><dd>${item.endsAt ? MH.formatDateTime(item.endsAt) : '长期有效'}</dd></div>
              <div><dt>发布时间</dt><dd>${MH.formatDateTime(item.createdAt)}</dd></div>
              <div><dt>更新时间</dt><dd>${MH.formatDateTime(item.updatedAt)}</dd></div>
            </dl>
          </div>
          <div class="side-section">
            <div class="side-kicker">${MH.ico('receipt')}<span>阅读回执</span><span class="count">${receipts.read} / ${receipts.total} 已读</span></div>
            <div class="side-progress${receipts.unread > 0 ? ' has-unread' : ''}" role="progressbar" aria-label="账号已读比例" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><span style="width:${percent}%"></span></div>
            <ul class="side-recipients">${recipients}</ul>
          </div>
          <div class="side-note">${MH.ico('lock')}<span>页面只读：打开公告不会向 Sub2API 写入已读状态，回执来自本次读取结果。</span></div>
        </aside>
      </div>`;
  }

  function showModal(key) {
    const item = ITEM_BY_KEY.get(key);
    if (!item) return;
    modalKey = key;
    modal.innerHTML = modalHtml(item);
    modal.hidden = false;
    content.classList.add('has-modal');
    MH.writeQuery({ q: state.q, siteId: state.siteId, unreadOnly: state.unreadOnly, item: modalKey, sort: '' });
    const scroll = modal.querySelector('#ann-dialog-scroll');
    if (scroll) scroll.scrollTop = 0;
    const close = modal.querySelector('.ann-close');
    if (close) close.focus({ preventScroll: true });
  }

  function closeModal() {
    if (!modalKey) return;
    const key = modalKey;
    modalKey = null;
    modal.hidden = true;
    modal.innerHTML = '';
    content.classList.remove('has-modal');
    MH.writeQuery({ q: state.q, siteId: state.siteId, unreadOnly: state.unreadOnly, item: '', sort: '' });
    const card = board.querySelector(`.notice-card[data-key="${key}"]`);
    const target = lastFocus && lastFocus.isConnected ? lastFocus : card;
    lastFocus = null;
    if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
  }

  function render() {
    const scoped = scopedItems();
    const filtered = visibleItems();
    renderHero();
    renderToolbar(scoped);
    renderSiteChips();
    renderBoard(filtered);
    MH.writeQuery({ q: state.q, siteId: state.siteId, unreadOnly: state.unreadOnly, item: modalKey || '', sort: '' });
  }

  hero.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action="focus-unread"]');
    if (!button) return;
    if (focusIsActive()) {
      state.unreadOnly = false;
    } else {
      state.q = '';
      state.siteId = null;
      state.unreadOnly = true;
      search.value = '';
    }
    render();
    content.scrollTop = 0;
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
  clearButton.addEventListener('click', () => {
    state.q = '';
    state.siteId = null;
    state.unreadOnly = false;
    search.value = '';
    render();
    search.focus();
  });
  siteChips.addEventListener('click', (event) => {
    const button = event.target.closest('.site-chip');
    if (!button) return;
    if (button.dataset.site === 'all') state.siteId = null;
    else {
      const siteId = Number(button.dataset.site);
      state.siteId = state.siteId === siteId ? null : siteId;
    }
    render();
  });
  board.addEventListener('click', (event) => {
    const clear = event.target.closest('[data-clear-filters]');
    if (clear) {
      state.q = '';
      state.siteId = null;
      state.unreadOnly = false;
      search.value = '';
      render();
      search.focus();
      return;
    }
    const card = event.target.closest('.notice-card');
    if (!card) return;
    lastFocus = card;
    showModal(card.dataset.key);
  });
  modal.addEventListener('click', (event) => {
    if (event.target.closest('[data-modal-close]')) {
      event.preventDefault();
      closeModal();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (!modalKey) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeModal();
      return;
    }
    if (event.key !== 'Tab') return;
    const dialog = modal.querySelector('.ann-dialog');
    if (!dialog) return;
    const focusable = Array.from(dialog.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'))
      .filter((element) => element.getClientRects().length > 0);
    if (focusable.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  window.addEventListener('popstate', () => {
    const next = MH.queryState();
    state.q = next.q;
    state.siteId = next.siteId;
    state.unreadOnly = next.unreadOnly;
    search.value = state.q;
    const nextModal = next.item && ITEM_BY_KEY.has(next.item) ? next.item : null;
    render();
    if (nextModal) showModal(nextModal);
    else if (modalKey) closeModal();
  });

  MH.bindShell();
  search.value = state.q;
  render();
  if (modalKey) showModal(modalKey);
})();

/* 方案 01 · 收件台 — real-data inbox interactions, local and read-only. */
(function () {
  'use strict';

  const MH = window.MH;
  const ITEMS = MH.ITEMS;
  const ITEM_BY_KEY = new Map(ITEMS.map((item) => [item.key, item]));
  const SNIPPETS = new Map(ITEMS.map((item) => [item.key, MH.plainFromMarkdown(item.content)]));
  const STATS = MH.sourceStats();
  const state = MH.queryState();
  state.sort = state.sort === 'newest' ? 'newest' : 'unread';
  let selectedKey = state.item && ITEM_BY_KEY.has(state.item) ? state.item : null;

  const shell = document.querySelector('.inbox-shell');
  const search = document.getElementById('inbox-search');
  const searchBox = document.getElementById('inbox-search-box');
  const searchClear = document.getElementById('inbox-search-clear');
  const railAll = document.getElementById('rail-all');
  const railSites = document.getElementById('rail-sites');
  const railTotal = document.getElementById('rail-total');
  const railSiteCount = document.getElementById('rail-site-count');
  const railHealth = document.getElementById('rail-health');
  const readSeg = document.getElementById('read-seg');
  const countAll = document.getElementById('count-all');
  const countUnread = document.getElementById('count-unread');
  const sortToggle = document.getElementById('sort-toggle');
  const list = document.getElementById('inbox-list');
  const listFoot = document.getElementById('inbox-list-foot');
  const reader = document.getElementById('inbox-reader');
  const updated = document.getElementById('inbox-updated');

  updated.textContent = '上次读取：' + MH.formatDateTime(MH.SNAP.generatedAt, { seconds: true });

  function normalize(value) {
    return String(value == null ? '' : value).toLocaleLowerCase();
  }

  function matchesQuery(item, query) {
    const needle = normalize(query).trim();
    if (!needle) return true;
    return [item.title, item.content, item.siteName].concat(item.recipients.map((recipient) => recipient.accountName))
      .some((value) => normalize(value).includes(needle));
  }

  // Search + site define the current scope; the read segment is applied afterwards.
  function scopedItems() {
    return ITEMS.filter((item) => {
      if (state.siteId !== null && item.siteId !== state.siteId) return false;
      return matchesQuery(item, state.q);
    });
  }

  function sortItems(items) {
    const copy = items.slice();
    if (state.sort === 'newest') {
      return copy.sort((a, b) => MH.parseTime(b.createdAt) - MH.parseTime(a.createdAt) || b.id - a.id);
    }
    return copy.sort((a, b) => (Number(b.unreadCount > 0) - Number(a.unreadCount > 0))
      || MH.parseTime(b.createdAt) - MH.parseTime(a.createdAt)
      || b.id - a.id);
  }

  function visibleItems() {
    return sortItems(scopedItems().filter((item) => !state.unreadOnly || item.unreadCount > 0));
  }

  function hasFilters() {
    return state.q.trim() !== '' || state.siteId !== null || state.unreadOnly;
  }

  // Failed sources are unknown, never "no announcements".
  function emptyCopy() {
    if (STATS.totalSources === 0) {
      return { icon: 'users', title: '还没有可读取的账号', desc: '请先在「上游 › 账号」接入已启用且配置了管理凭证的 Sub2API 账号。', clear: false };
    }
    if (STATS.okSources === 0 && STATS.failures > 0) {
      return { icon: 'alert', title: '所有账号来源都读取失败', desc: '无法确认当前是否有公告，请先处理来源错误后重试。', clear: false };
    }
    if (hasFilters()) {
      return { icon: 'search', title: '没有符合条件的公告', desc: '调整来源、搜索词或阅读状态后再试。', clear: true };
    }
    if (STATS.failures > 0) {
      return { icon: 'alert', title: '已读取来源暂无公告', desc: `另有 ${STATS.failures} 个来源读取失败，是否收到公告仍然未知。`, clear: false };
    }
    return { icon: 'inbox', title: '暂无公告', desc: '已连接的 Sub2API 账号当前没有可见公告。', clear: false };
  }

  function renderRail() {
    railTotal.textContent = String(STATS.total);
    const sites = MH.siteOptions().slice().sort((a, b) => a.siteId - b.siteId);
    railSiteCount.textContent = String(sites.length);
    railAll.classList.toggle('is-active', state.siteId === null);
    railAll.setAttribute('aria-pressed', state.siteId === null ? 'true' : 'false');
    railSites.innerHTML = sites.map((site) => {
      const summary = MH.siteSummary(site.siteId);
      const active = state.siteId === site.siteId;
      const unread = summary.unreadItems > 0
        ? `<span class="rail-site-unread" title="${summary.unreadItems} 条公告存在未读账号">${summary.unreadItems}</span>`
        : '';
      return `<button type="button" class="rail-site site-accent${active ? ' is-active' : ''}" ${MH.siteAccentAttrs(site.siteId)} data-site="${site.siteId}" aria-pressed="${active ? 'true' : 'false'}" title="${MH.esc(site.siteName)} · ${summary.items.length} 条公告">
        <span class="rail-site-dot"></span>
        <span class="rail-site-name">${MH.esc(site.siteName)}</span>
        <span class="rail-site-total">${summary.items.length}</span>
        ${unread}
      </button>`;
    }).join('');

    if (STATS.failures === 0) {
      railHealth.innerHTML = `<div class="rail-health-line"><span class="status-dot"></span><span>${STATS.okSources} / ${STATS.sources} 来源读取正常</span></div>
        <div class="rail-foot-note">${MH.ico('lock')}<span>页面只读，打开公告不会自动标记已读。</span></div>`;
    } else {
      const level = STATS.okSources === 0 ? 'is-error' : 'is-warn';
      const text = STATS.okSources === 0 ? '所有来源读取失败' : `${STATS.failures} 个来源读取失败`;
      railHealth.innerHTML = `<div class="rail-health-line ${level}">${MH.ico('alert')}<span>${text}</span></div>
        <div class="rail-foot-note">${MH.ico('info')}<span>失败来源是否收到公告仍然未知，结果可能不完整。</span></div>`;
    }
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
    const priority = state.sort === 'unread';
    sortToggle.classList.toggle('is-priority', priority);
    sortToggle.innerHTML = MH.ico(priority ? 'layers' : 'clock') + `<span>${priority ? '未读优先' : '最新发布'}</span>`;
    sortToggle.title = priority ? '当前未读优先，点击改为按发布时间倒序' : '当前最新发布，点击改为未读优先';
    sortToggle.setAttribute('aria-label', '切换排序：当前' + (priority ? '未读优先' : '最新发布'));
  }

  function renderList(filtered) {
    if (filtered.length === 0) {
      const copy = emptyCopy();
      list.innerHTML = `<div class="empty">
        ${MH.ico(copy.icon)}
        <strong>${copy.title}</strong>
        <p>${copy.desc}</p>
        ${copy.clear ? '<button type="button" class="btn" data-clear-filters>清除筛选</button>' : ''}
      </div>`;
    } else {
      list.innerHTML = filtered.map((item) => {
        const selected = item.key === selectedKey;
        const receipts = MH.readReceipts(item);
        return `<button type="button" class="mail-row site-accent${selected ? ' is-selected' : ''}${item.unreadCount > 0 ? ' is-unread' : ''}" ${MH.siteAccentAttrs(item.siteId)} data-key="${MH.esc(item.key)}" ${selected ? 'aria-current="true"' : ''}>
          <span class="mail-row-top">
            <span class="mail-site"><span class="mail-site-dot"></span><span>${MH.esc(item.siteName)}</span></span>
            <span class="mail-time">${MH.formatDateTime(item.createdAt)}</span>
          </span>
          <span class="mail-title">${MH.renderTitle(item.title)}</span>
          <span class="mail-snippet">${MH.esc(SNIPPETS.get(item.key) || '')}</span>
          <span class="mail-foot">
            <span class="mail-state is-${item.readState}">${MH.ico(MH.readStateIcon(item.readState))}<span>${MH.readStateLabel(item.readState)}</span></span>
            <span class="mail-receipt">${receipts.read} / ${receipts.total} 已读</span>
          </span>
        </button>`;
      }).join('');
    }
    const scopeNote = filtered.length === ITEMS.length
      ? `共 ${filtered.length} 条 · ${state.sort === 'unread' ? '未读优先' : '最新发布'}`
      : `筛选后 ${filtered.length} 条 / 共 ${ITEMS.length} 条`;
    listFoot.textContent = scopeNote;
  }

  function renderReader(filtered) {
    const item = selectedKey ? ITEM_BY_KEY.get(selectedKey) : null;
    if (!item || !filtered.some((row) => row.key === selectedKey)) {
      const copy = filtered.length === 0 ? emptyCopy() : { icon: 'inbox', title: '选择一条公告开始阅读', desc: '左侧列表会保留你的筛选与当前选择。' };
      reader.innerHTML = `<div class="reader-empty">
        ${MH.ico(copy.icon)}
        <strong>${copy.title}</strong>
        <p>${copy.desc}</p>
      </div>`;
      return;
    }
    const index = filtered.findIndex((row) => row.key === item.key);
    const receipts = MH.readReceipts(item);
    const percent = receipts.total > 0 ? Math.round((receipts.read / receipts.total) * 100) : 0;
    const updatedDiff = Math.abs(MH.parseTime(item.updatedAt) - MH.parseTime(item.createdAt));
    const validity = (item.startsAt ? MH.formatDateTime(item.startsAt) : '立即生效') + ' → ' + (item.endsAt ? MH.formatDateTime(item.endsAt) : '长期有效');
    const readTag = `<span class="state-chip is-${item.readState}">${MH.ico(MH.readStateIcon(item.readState))}<span>${MH.readStateLabel(item.readState)}</span></span>`;
    const notifyTag = `<span class="state-chip ${item.notifyMode === 'popup' ? 'is-popup' : 'is-silent'}">${MH.ico(MH.notifyIcon(item.notifyMode))}<span>${MH.notifyLabel(item.notifyMode)}</span></span>`;
    const recipientRows = item.recipients.map((recipient) => {
      const unread = recipient.readAt === null;
      return `<li class="receipt-row${unread ? ' is-unread' : ''}">
        <span class="receipt-avatar">${MH.esc(MH.accountInitial(recipient.accountName))}</span>
        <span class="receipt-main"><span class="receipt-name">${MH.esc(recipient.accountName)}</span><span class="receipt-id">#${recipient.accountId}</span></span>
        <span class="receipt-state${unread ? ' is-unread' : ''}">${MH.ico(unread ? 'bell' : 'check')}<span>${unread ? '未读' : '已读 · ' + MH.formatDateTime(recipient.readAt)}</span></span>
      </li>`;
    }).join('');

    reader.innerHTML = `<div class="reader-top">
        <div class="reader-origin">
          <button type="button" class="reader-tool reader-back" data-reader-action="back" aria-label="返回公告列表" title="返回列表">${MH.ico('chevron')}</button>
          <span class="reader-monogram site-accent" ${MH.siteAccentAttrs(item.siteId)}>${MH.esc(MH.accountInitial(item.siteName))}</span>
          <span class="reader-site-name">${MH.esc(item.siteName)}</span>
          <span class="reader-origin-sep">/</span>
          <span class="reader-id">公告 #${item.id}</span>
        </div>
        <div class="reader-tools">
          <span class="reader-pos">${index + 1} / ${filtered.length}</span>
          <button type="button" class="reader-tool" data-reader-action="prev" aria-label="上一条公告" title="上一条 (K)" ${index <= 0 ? 'disabled' : ''}>${MH.ico('up')}</button>
          <button type="button" class="reader-tool" data-reader-action="next" aria-label="下一条公告" title="下一条 (J)" ${index >= filtered.length - 1 ? 'disabled' : ''}>${MH.ico('down')}</button>
          <button type="button" class="reader-tool" data-reader-action="copy" aria-label="复制当前公告链接" title="复制当前公告链接">${MH.ico('link')}</button>
        </div>
      </div>
      <div class="reader-scroll" id="reader-scroll">
        <article class="reader-inner site-accent" ${MH.siteAccentAttrs(item.siteId)}>
          <div class="reader-tags">${readTag}${notifyTag}</div>
          <h2 class="reader-title">${MH.renderTitle(item.title)}</h2>
          <div class="reader-meta">
            <span class="meta-item">${MH.ico('clock')}<span>发布于 ${MH.formatDateTime(item.createdAt)}</span></span>
            ${updatedDiff >= 1000 ? `<span class="meta-item is-updated">${MH.ico('refresh')}<span>更新于 ${MH.formatDateTime(item.updatedAt)}</span></span>` : ''}
            <span class="meta-item">${MH.ico('bell')}<span>生效：${validity}</span></span>
          </div>
          <div class="reader-divider"></div>
          <div class="ann-prose inbox-prose">${MH.renderContent(item.content)}</div>
          <section class="receipts${receipts.unread > 0 ? ' has-unread' : ''}" aria-label="阅读回执">
            <div class="receipts-head">${MH.ico('receipt')}<span>阅读回执</span><span class="receipts-count">${receipts.read} / ${receipts.total} 已读</span></div>
            <div class="receipts-bar" role="progressbar" aria-label="账号已读比例" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><span class="receipts-fill" style="width:${percent}%"></span></div>
            <ul class="receipts-list">${recipientRows}</ul>
          </section>
          <div class="reader-note">${MH.ico('lock')}<span>页面只读：打开公告不会向 Sub2API 写入已读状态，以上回执来自本次读取结果。</span></div>
        </article>
      </div>`;
  }

  function render() {
    const scoped = scopedItems();
    const filtered = visibleItems();
    if (!selectedKey || !filtered.some((item) => item.key === selectedKey)) {
      selectedKey = filtered.length > 0 ? filtered[0].key : null;
    }
    renderRail();
    renderToolbar(scoped);
    renderList(filtered);
    renderReader(filtered);
    MH.writeQuery({
      q: state.q,
      siteId: state.siteId,
      unreadOnly: state.unreadOnly,
      item: selectedKey,
      sort: state.sort === 'newest' ? 'newest' : '',
    });
  }

  function moveSelection(delta) {
    const filtered = visibleItems();
    if (filtered.length === 0) return;
    const current = filtered.findIndex((item) => item.key === selectedKey);
    const nextIndex = Math.max(0, Math.min(filtered.length - 1, (current < 0 ? 0 : current) + delta));
    if (nextIndex === current) return;
    selectedKey = filtered[nextIndex].key;
    render();
    const active = list.querySelector('.mail-row.is-selected');
    if (active) active.scrollIntoView({ block: 'nearest' });
  }

  search.addEventListener('input', () => {
    state.q = search.value;
    render();
    list.scrollTop = 0;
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
  railAll.addEventListener('click', () => {
    state.siteId = null;
    render();
    list.scrollTop = 0;
  });
  railSites.addEventListener('click', (event) => {
    const button = event.target.closest('.rail-site');
    if (!button) return;
    const siteId = Number(button.dataset.site);
    state.siteId = state.siteId === siteId ? null : siteId;
    render();
    list.scrollTop = 0;
  });
  readSeg.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-read]');
    if (!button) return;
    state.unreadOnly = button.dataset.read === 'unread';
    render();
    list.scrollTop = 0;
  });
  sortToggle.addEventListener('click', () => {
    state.sort = state.sort === 'unread' ? 'newest' : 'unread';
    render();
    list.scrollTop = 0;
  });
  list.addEventListener('click', (event) => {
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
    const row = event.target.closest('.mail-row');
    if (!row) return;
    selectedKey = row.dataset.key;
    shell.classList.add('is-mobile-reading');
    render();
  });
  reader.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-reader-action]');
    if (!button) return;
    const action = button.dataset.readerAction;
    if (action === 'back') {
      shell.classList.remove('is-mobile-reading');
      return;
    }
    if (action === 'prev') {
      moveSelection(-1);
      const next = reader.querySelector('[data-reader-action="prev"]');
      if (next && !next.disabled) next.focus();
      return;
    }
    if (action === 'next') {
      moveSelection(1);
      const next = reader.querySelector('[data-reader-action="next"]');
      if (next && !next.disabled) next.focus();
      return;
    }
    if (action === 'copy') {
      const ok = await MH.copyText(window.location.href);
      MH.toast(ok ? '已复制当前公告链接' : '复制失败，请从地址栏复制当前链接');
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
      return;
    }
    if (typing) return;
    if (event.key === 'j' || event.key === 'J' || event.key === 'ArrowDown') {
      event.preventDefault();
      moveSelection(1);
    } else if (event.key === 'k' || event.key === 'K' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveSelection(-1);
    }
  });
  window.addEventListener('popstate', () => {
    const next = MH.queryState();
    state.q = next.q;
    state.siteId = next.siteId;
    state.unreadOnly = next.unreadOnly;
    state.sort = next.sort === 'newest' ? 'newest' : 'unread';
    selectedKey = next.item && ITEM_BY_KEY.has(next.item) ? next.item : null;
    search.value = state.q;
    render();
  });

  MH.bindShell();
  search.value = state.q;
  render();
})();

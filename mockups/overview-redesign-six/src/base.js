/* Shared read-only view utilities. All numbers come from the baked live snapshot; nothing here calls the network. */
(function () {
  'use strict';
  const D = window.__MH_OVERVIEW__;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DASH = '—';
  function fixed(value, digits = 2) {
    if (value === null || value === undefined || value === '') return DASH;
    let s = String(value);
    let neg = s.startsWith('-');
    if (neg) s = s.slice(1);
    if (!/^\d+(\.\d+)?$/.test(s)) return DASH;
    let [i, f = ''] = s.split('.');
    if (digits === 0) {
      if (Number(f[0] || '0') >= 5) i = (BigInt(i) + 1n).toString();
      return (neg && i !== '0' ? '-' : '') + i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }
    const padded = f.padEnd(digits + 1, '0');
    let frac = padded.slice(0, digits);
    if (Number(padded[digits]) >= 5) {
      const next = (BigInt(i + frac) + 1n).toString().padStart(digits + 1, '0');
      i = next.slice(0, -digits); frac = next.slice(-digits);
    }
    const isZero = /^0+$/.test(i) && /^0+$/.test(frac);
    return (neg && !isZero ? '-' : '') + i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + frac;
  }
  const fmtUsd = (value, digits = 4) => value === null || value === undefined || value === '' ? DASH : (String(value).startsWith('-') ? '-$' : '$') + fixed(String(value).replace(/^-/, ''), digits);
  const fmtInt = (value) => value === null || value === undefined || value === '' ? DASH : fixed(value, 0);
  const fmtPct = (value, digits = 2) => value === null || value === undefined || value === '' ? DASH : fixed(value, digits) + '%';
  const fmtCompact = (value) => {
    if (value === null || value === undefined) return DASH;
    const n = Number(value);
    if (!Number.isFinite(n)) return DASH;
    if (Math.abs(n) >= 1e8) return (n / 1e8).toFixed(2) + ' 亿';
    if (Math.abs(n) >= 1e4) return (n / 1e4).toFixed(1) + ' 万';
    return fmtInt(value);
  };
  const fmtMs = (ms) => {
    if (ms === null || ms === undefined) return DASH;
    if (ms < 1000) return Math.round(ms) + ' ms';
    if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 2 : 1) + ' s';
    return Math.floor(ms / 60000) + ' 分 ' + Math.round((ms % 60000) / 1000) + ' 秒';
  };
  const tz = D.app.timeZone || 'Asia/Shanghai';
  const fmtTime = (iso, seconds = true) => {
    if (!iso) return DASH;
    try { return new Intl.DateTimeFormat('zh-CN', { timeZone: tz, hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hour12: false }).format(new Date(iso)); } catch (_) { return DASH; }
  };
  const fmtDate = (iso) => {
    if (!iso) return DASH;
    try { return new Intl.DateTimeFormat('zh-CN', { timeZone: tz, month: '2-digit', day: '2-digit' }).format(new Date(iso)); } catch (_) { return DASH; }
  };
  const ago = (iso) => {
    if (!iso) return DASH;
    const sec = Math.max(0, Math.round((Date.parse(D.capturedAtUtc) - Date.parse(iso)) / 1000));
    if (sec < 10) return '刚刚';
    if (sec < 60) return sec + ' 秒前';
    if (sec < 3600) return Math.floor(sec / 60) + ' 分钟前';
    if (sec < 86400) return Math.floor(sec / 3600) + ' 小时前';
    return Math.floor(sec / 86400) + ' 天前';
  };
  const bytes = (value, digits = 1) => {
    const n = Number(value); if (!Number.isFinite(n)) return DASH;
    const units = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
    while (n >= 1024 && i < units.length - 1) { i++; }
    return (n / Math.pow(1024, i)).toFixed(i === 0 ? 0 : digits) + ' ' + units[i];
  };
  const html = (strings, ...values) => strings.reduce((out, s, i) => out + s + (i < values.length ? (values[i] == null ? '' : values[i]) : ''), '');
  const stateLabel = { succeeded: '成功', failed: '失败', cancelled: '已取消', outcome_unknown: '结果未知', running: '运行中', passed: '通过', retry: '重试', pending: '待验证', ok: '正常', healthy: '健康' };
  const stateClass = (s) => ['succeeded', 'passed', 'ok', 'healthy'].includes(s) ? 'ok' : ['failed', 'error'].includes(s) ? 'bad' : ['retry', 'outcome_unknown', 'pending', 'running'].includes(s) ? 'warn' : 'neutral';
  let toastTimer;
  function toast(message) {
    const el = $('#sh-toast'); if (!el) return;
    el.textContent = message; el.classList.add('is-on');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('is-on'), 2600);
  }
  function openModal() {
    const m = $('#sh-modal'); if (!m) return;
    $('#sh-modal-body').innerHTML = '__PROVENANCE_HTML__';
    m.hidden = false; document.documentElement.style.overflow = 'hidden';
    const c = m.querySelector('[data-close-modal]'); if (c) c.focus({ preventScroll: true });
  }
  function closeModal() { const m = $('#sh-modal'); if (m) m.hidden = true; document.documentElement.style.overflow = ''; }
  function openDrawer(title, content) {
    const dr = $('#sh-drawer'); if (!dr) return;
    $('#sh-drawer-title').textContent = title; $('#sh-drawer-body').innerHTML = content;
    dr.hidden = false; document.documentElement.style.overflow = 'hidden';
    const c = dr.querySelector('.sh-drawer-close'); if (c) c.focus({ preventScroll: true });
  }
  function closeDrawer() { const dr = $('#sh-drawer'); if (dr) dr.hidden = true; document.documentElement.style.overflow = ''; }
  document.addEventListener('click', (e) => {
    const nav = e.target.closest('.sh-nav-link');
    if (nav) {
      if (nav.classList.contains('is-active')) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
      toast('「' + nav.textContent.trim() + '」是系统现有页面；本稿只重做运行概览。');
      return;
    }
    const g = e.target.closest('[data-global]'); if (g) { toast(g.dataset.global + '沿用系统现有能力；本稿只展示运行概览。'); return; }
    if (e.target.closest('[data-prov]')) { openModal(); return; }
    if (e.target.closest('[data-close-modal]')) { closeModal(); return; }
    if (e.target.closest('[data-close-drawer]')) { closeDrawer(); return; }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); closeDrawer(); } });
  const tip = () => $('#sh-tip');
  function showTip(target) {
    const el = tip(); if (!el) return;
    el.textContent = target.getAttribute('data-tip'); el.classList.add('is-on');
    const r = target.getBoundingClientRect(); const tw = el.offsetWidth; const th = el.offsetHeight;
    let x = r.left + r.width / 2 - tw / 2; let y = r.top - th - 9;
    x = Math.max(8, Math.min(window.innerWidth - tw - 8, x)); if (y < 8) y = r.bottom + 9;
    el.style.left = x + 'px'; el.style.top = y + 'px';
  }
  function hideTip() { const el = tip(); if (el) el.classList.remove('is-on'); }
  document.addEventListener('mouseover', (e) => { const t = e.target.closest('[data-tip]'); if (t) showTip(t); });
  document.addEventListener('mouseout', (e) => { if (e.target.closest('[data-tip]')) hideTip(); });
  document.addEventListener('focusin', (e) => { const t = e.target.closest('[data-tip]'); if (t) showTip(t); });
  document.addEventListener('focusout', (e) => { if (e.target.closest('[data-tip]')) hideTip(); });
  window.addEventListener('scroll', hideTip, { passive: true });
  window.MH = { data: D, $, $$, esc, DASH, fixed, fmtUsd, fmtInt, fmtPct, fmtCompact, fmtMs, fmtTime, fmtDate, ago, bytes, stateLabel, stateClass, toast, openModal, closeModal, openDrawer, closeDrawer };
})();

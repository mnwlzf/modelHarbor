// FR-POOL-050/051/052/053: offline, read-only replay of probe-v2 scheduling on
// an exported GET /probe-flow/ledger JSON snapshot. No network, database or
// production write. Usage: node scripts/replay-probe-v2.mjs <ledger.json> [--json]
import { readFileSync, writeFileSync } from 'node:fs';

const HOUR = 3_600_000;
const MIN = 60_000;
const DAY = 24 * HOUR;

export const V2_REPLAY_DEFAULTS = Object.freeze({
  accountBudget: Object.freeze({
    enabled: true, perMinute: 4, perHour: 60, siteCapPerMinute: 0, siteCapPerHour: 0,
    lendingEnabled: true, reserveWindowMinutes: 60, firstReservePercent: 10,
  }),
  scheduling: Object.freeze({
    staggerEnabled: true, revisitSafetyMinutes: 120, lookaheadHours: 6,
    adaptiveRetryEnabled: true, priorityRecentUseDays: 7, firstOnboardingBatch: 1,
  }),
});

export function fnv1a64(text) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(text, 'utf8')) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash;
}

export function modelClass(model) {
  return /(image|imagen|dall-e|banana|flux|midjourney|sora)/i.test(String(model)) ? 'image' : 'text';
}

export function staggerWindowSeconds(validityHours, safetyMinutes) {
  return Math.max(0, Math.floor((validityHours * 3600) / 3 - safetyMinutes * 60));
}

export function pickStaggerOffset(key, siteLoadsByBucket, windowSeconds) {
  if (windowSeconds <= 0) return 0;
  const bucketCount = Math.min(12, Math.max(1, Math.floor(windowSeconds / 300)));
  const width = Math.max(1, Math.floor(windowSeconds / bucketCount));
  const preferred = Number(fnv1a64(key) % BigInt(bucketCount));
  let best = preferred;
  let bestLoad = siteLoadsByBucket[preferred] ?? 0;
  for (let d = 1; d < bucketCount; d += 1) {
    for (const index of [(preferred + d) % bucketCount, (preferred - d + bucketCount) % bucketCount]) {
      const load = siteLoadsByBucket[index] ?? 0;
      if (load < bestLoad) { best = index; bestLoad = load; }
    }
  }
  siteLoadsByBucket[best] = (siteLoadsByBucket[best] ?? 0) + 1;
  const second = fnv1a64(`${key}\x01offset`);
  return Math.min(windowSeconds - 1, best * width + Number(second % BigInt(width)));
}

/**
 * Replay the FR-POOL-052 backfill over a real/exported ledger. Existing valid
 * offsets are preserved; legacy rows (missing or out of window) get the same
 * stable, load-aware FNV-1a offset as persistence.BackfillStaggerSchedules.
 */
export function replayStagger(ledger, overrides = {}) {
  const settings = {
    ...ledger.settings,
    accountBudget: { ...V2_REPLAY_DEFAULTS.accountBudget, ...(ledger.settings?.accountBudget ?? {}), ...(overrides.accountBudget ?? {}) },
    scheduling: { ...V2_REPLAY_DEFAULTS.scheduling, ...(ledger.settings?.scheduling ?? {}), ...(overrides.scheduling ?? {}) },
  };
  const now = Date.parse(ledger.generatedAt);
  const textValidity = Math.max(1, Number(settings.activeValidityHours ?? 24));
  const imageValidity = Math.max(1, Number(settings.imagePolicy?.validityHours ?? 168));
  const safety = Math.max(0, Number(settings.scheduling.revisitSafetyMinutes ?? 120));
  const loads = new Map();
  const rows = [];
  const passed = (ledger.probes ?? []).filter((p) => p.status === 'passed' && (!p.owner || p.owner === 'active'))
    .slice().sort((a, b) => a.siteId - b.siteId || a.accountId - b.accountId || a.tokenId - b.tokenId || a.model.localeCompare(b.model) || a.protocol.localeCompare(b.protocol));
  for (const p of passed) {
    const validityHours = modelClass(p.model) === 'image' ? imageValidity : textValidity;
    const validityMs = validityHours * HOUR;
    const baseMs = (p.testedAt ? Date.parse(p.testedAt) : Date.parse(p.validUntil) - validityMs / 3);
    if (!Number.isFinite(baseMs)) continue;
    const windowSeconds = staggerWindowSeconds(validityHours, safety);
    let offset = Number(p.staggerOffsetSeconds);
    let reused = Number.isFinite(offset) && offset >= 0 && offset < Math.max(1, windowSeconds);
    if (!settings.scheduling.staggerEnabled) {
      offset = 0;
    } else if (!reused) {
      const siteId = Number(p.siteId ?? 0);
      if (!loads.has(siteId)) loads.set(siteId, new Array(Math.min(12, Math.max(1, Math.floor(windowSeconds / 300)))).fill(0));
      const key = `${p.tokenId}\x00${p.model}\x00${p.protocol}`;
      offset = pickStaggerOffset(key, loads.get(siteId), windowSeconds);
      reused = false;
    } else {
      const siteId = Number(p.siteId ?? 0);
      if (!loads.has(siteId)) loads.set(siteId, new Array(Math.min(12, Math.max(1, Math.floor(windowSeconds / 300)))).fill(0));
      const count = loads.get(siteId).length;
      const width = Math.max(1, Math.floor(windowSeconds / count));
      const bucket = Math.min(count - 1, Math.max(0, Math.floor(offset / width)));
      loads.get(siteId)[bucket] += 1;
    }
    const baselineDueMs = baseMs + validityMs - validityMs / 3;
    const dueMs = settings.scheduling.staggerEnabled ? baselineDueMs + offset * 1000 : baselineDueMs;
    rows.push({ ...p, siteId: Number(p.siteId ?? 0), accountId: Number(p.accountId ?? 0), validityMs, offsetSeconds: offset, reusedOffset: reused, baselineDueMs, dueMs, validUntilMs: baseMs + validityMs });
  }
  return { now, settings, rows };
}

export function hourlyHistogram(rows, fromMs, hours, key = 'dueMs') {
  const buckets = new Map();
  for (const row of rows) {
    const ms = row[key];
    if (!Number.isFinite(ms) || ms < fromMs || ms >= fromMs + hours * HOUR) continue;
    const hour = Math.floor(ms / HOUR) * HOUR;
    if (!buckets.has(hour)) buckets.set(hour, { hour, total: 0, sites: {}, accounts: {} });
    const b = buckets.get(hour);
    b.total += 1;
    b.sites[row.siteId] = (b.sites[row.siteId] ?? 0) + 1;
    b.accounts[row.accountId] = (b.accounts[row.accountId] ?? 0) + 1;
  }
  return [...buckets.values()].sort((a, b) => a.hour - b.hour);
}

/** Account reserves/lendable under the replay snapshot and its default budget. */
export function replayBudgetReserves(ledger, replay) {
  const { now, settings, rows } = replay;
  const policy = settings.accountBudget;
  const windowMs = Math.max(1, Number(policy.reserveWindowMinutes ?? 60)) * MIN;
  const accounts = new Map();
  for (const row of rows) {
    if (!accounts.has(row.accountId)) accounts.set(row.accountId, { accountId: row.accountId, siteId: row.siteId, dueWindow: 0, dueMinute: 0, dueAfterTrafficNow: 0, firstPending: 0 });
    const a = accounts.get(row.accountId);
    if (row.dueMs <= now + windowMs) a.dueWindow += 1;
    if (row.dueMs <= now + MIN) a.dueMinute += 1;
    // If every passed row gets a real success at `now`, TouchTraffic re-times its
    // due from now; reserve for the next 60m is then re-evaluated.
    const dueAfter = now + row.validityMs - row.validityMs / 3 + row.offsetSeconds * 1000;
    if (dueAfter <= now + windowMs) a.dueAfterTrafficNow += 1;
  }
  for (const q of ledger.firstQueue ?? []) {
    if (q.status !== 'pending' && q.status !== 'failed') continue;
    if (Date.parse(q.expiresAt) <= now) continue;
    const probe = rows.find((p) => p.tokenId === q.tokenId && p.model === q.model && p.protocol === q.protocol);
    const accountId = probe?.accountId ?? (ledger.probes ?? []).find((p) => p.tokenId === q.tokenId)?.accountId;
    if (accounts.has(accountId)) accounts.get(accountId).firstPending += 1;
  }
  for (const a of accounts.values()) {
    a.baseHour = Number(policy.perHour);
    a.firstReserved = Math.min(a.firstPending, Math.ceil((a.baseHour * Number(policy.firstReservePercent)) / 100));
    a.lendableBeforeStop = Math.max(0, a.baseHour - a.dueWindow - a.firstReserved);
    a.lendableAfterSuccessNow = Math.max(0, a.baseHour - a.dueAfterTrafficNow - a.firstReserved);
  }
  return [...accounts.values()].sort((a, b) => b.dueWindow - a.dueWindow || a.accountId - b.accountId);
}

function csv(map) { return Object.entries(map ?? {}).map(([k, v]) => `${k}:${v}`).join(', '); }
function date(ms) { return new Date(ms).toISOString(); }

export function buildReport(ledger, overrides = {}) {
  const replay = replayStagger(ledger, overrides);
  const baseline = hourlyHistogram(replay.rows, replay.now, 48, 'baselineDueMs');
  const staggered = hourlyHistogram(replay.rows, replay.now, 48, 'dueMs');
  const peak = (list) => list.reduce((best, b) => (b.total > (best?.total ?? 0) ? b : best), null);
  const accounts = replayBudgetReserves(ledger, replay);
  const bySite = (hist) => {
    const out = {};
    for (const b of hist) for (const [site, n] of Object.entries(b.sites)) {
      out[site] ??= { maxPerHour: 0, peakHour: null, buckets: 0 };
      if (n > out[site].maxPerHour) { out[site].maxPerHour = n; out[site].peakHour = date(b.hour); }
      out[site].buckets += 1;
    }
    return out;
  };
  return {
    generatedAt: ledger.generatedAt,
    source: overrides.source ?? 'ledger.json',
    passedActive: replay.rows.length,
    offsetsAssigned: replay.rows.filter((r) => !r.reusedOffset).length,
    baselinePeak: peak(baseline), staggeredPeak: peak(staggered),
    baselineMaxBuckets: [...baseline].sort((a, b) => b.total - a.total).slice(0, 6),
    staggeredMaxBuckets: [...staggered].sort((a, b) => b.total - a.total).slice(0, 6),
    sitePeaks: { baseline: bySite(baseline), staggered: bySite(staggered) },
    accounts,
    assumptions: replay.settings,
  };
}

export function renderMarkdown(report) {
  const lines = [
    '# 探测 v2 离线回放报告',
    '', `- 快照时间：${report.generatedAt}`, `- 样本：${report.passedActive} 条 passed active 证据；新铺开 offset ${report.offsetsAssigned} 条`,
    '- 口径：错峰前 = `tested_at + validity − validity/3`；错峰后 = 同时刻 + 稳定 offset；下个 48 小时按 UTC 小时分桶。',
    '', '## 每小时到期峰值（前 6 个小时桶）', '',
    '| 排名 | 错峰前小时 | 条数（站点:账号） | 错峰后小时 | 条数（站点:账号） |', '|---:|---|---:|---|---:|',
  ];
  for (let i = 0; i < 6; i += 1) {
    const b = report.baselineMaxBuckets[i]; const a = report.staggeredMaxBuckets[i];
    lines.push(`| ${i + 1} | ${b ? date(b.hour) : '—'} | ${b ? `${b.total}（${csv(b.sites)}）` : '—'} | ${a ? date(a.hour) : '—'} | ${a ? `${a.total}（${csv(a.sites)}）` : '—'} |`);
  }
  lines.push('', '## 各站点错峰前后峰值', '', '| 站点 | 错峰前峰值/小时桶 | 错峰后峰值/小时桶 |', '|---|---:|---:|');
  const sites = new Set([...Object.keys(report.sitePeaks.baseline), ...Object.keys(report.sitePeaks.staggered)]);
  for (const site of [...sites].sort((a, b) => Number(a) - Number(b))) {
    const b = report.sitePeaks.baseline[site]; const a = report.sitePeaks.staggered[site];
    lines.push(`| ${site} | ${b?.maxPerHour ?? 0} @ ${b?.peakHour ?? '—'} | ${a?.maxPerHour ?? 0} @ ${a?.peakHour ?? '—'} |`);
  }
  lines.push('', '## 流量突停 / 恢复对续期自留的影响（默认预算 4/min、60/h，续期预留窗 60m，首探预留 10%）', '',
    '> 历史快照没有 v2 预算账，本节把 `usedOwn` 设为 0，只回放 passed 证据和 pending/failed 首探。`lendable` 是“若不再有真实流量续期”时可借额度；若 now 时每条 passed 都成功一次，则按 TouchTraffic 公式把 due 重排到 now 后 2/3 有效期 + offset，下一小时续期自留下降、可借额度增加。', '',
    '| 账号 | 站点 | 60m 内到期 | 流量全成功后续期到期 | 首探预留 | 真实流量停止时可借 | 流量成功后续期后可借 |', '|---:|---:|---:|---:|---:|---:|---:|');
  for (const a of report.accounts.filter((x) => x.dueWindow > 0 || x.firstPending > 0)) {
    lines.push(`| ${a.accountId} | ${a.siteId} | ${a.dueWindow} | ${a.dueAfterTrafficNow} | ${a.firstReserved} | ${a.lendableBeforeStop} | ${a.lendableAfterSuccessNow} |`);
  }
  lines.push('', '## 边界', '',
    '- 这是用历史台账 JSON 做的离线确定性回放，不连接数据库或上游，不验证实际上游 429/超时/5xx 或真实请求健康。',
    '- 批量失败暂停：沿用 FR-POOL-053 单元测试锁定的自适应阶梯；本报告不伪造失败事件。',
    '- 预算/借出是逐账号静态账，不含同轮多件竞争或跨轮真实并发。');
  return lines.join('\n') + '\n';
}

function main() {
  const args = process.argv.slice(2);
  const file = args.find((arg) => !arg.startsWith('--'));
  if (!file) {
    console.error('用法: node scripts/replay-probe-v2.mjs <ledger.json> [--out report.md] [--json]');
    process.exit(2);
  }
  const ledger = JSON.parse(readFileSync(file, 'utf8'));
  const report = buildReport(ledger, { source: file });
  const outIndex = args.indexOf('--out');
  if (outIndex >= 0 && args[outIndex + 1]) {
    writeFileSync(args[outIndex + 1], renderMarkdown(report), 'utf8');
  }
  if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else console.log(renderMarkdown(report));
}

if (process.argv[1]?.endsWith('replay-probe-v2.mjs')) main();

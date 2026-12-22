// FR-BILL-044: 盈亏页面所有金额使用十进制字符串 + BigInt 定点运算，
// 不把美元金额转成 JavaScript 浮点；百分比排序/色阶才使用 Number。
export interface Dec {
  raw: bigint;
  scale: number;
}

const POW10: bigint[] = [1n];
export function pow10(n: number): bigint {
  while (POW10.length <= n) POW10.push(POW10[POW10.length - 1] * 10n);
  return POW10[n];
}

export function parseDec(text: string | null | undefined): Dec | null {
  if (text === null || text === undefined) return null;
  const value = String(text).trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return null;
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [whole, frac = ''] = unsigned.split('.');
  const raw = BigInt(whole + frac);
  return { raw: negative ? -raw : raw, scale: frac.length };
}

function align(a: Dec, b: Dec): [bigint, bigint, number] {
  const scale = Math.max(a.scale, b.scale);
  return [a.raw * pow10(scale - a.scale), b.raw * pow10(scale - b.scale), scale];
}

export function decAdd(a: Dec, b: Dec): Dec {
  const [x, y, scale] = align(a, b);
  return { raw: x + y, scale };
}

export function decSub(a: Dec, b: Dec): Dec {
  const [x, y, scale] = align(a, b);
  return { raw: x - y, scale };
}

export function decNeg(a: Dec): Dec {
  return { raw: -a.raw, scale: a.scale };
}

export function decCmp(a: Dec, b: Dec): number {
  const [x, y] = align(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export const ZERO: Dec = { raw: 0n, scale: 0 };

function roundDivide(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new Error('division by zero');
  const negative = (numerator < 0n) !== (denominator < 0n);
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  let q = n / d;
  const r = n % d;
  if (r * 2n >= d) q += 1n;
  return negative ? -q : q;
}

/** 四舍五入（远离零）到固定小数位，返回以 digits 为缩放的整数。 */
export function scaledRound(value: Dec, digits: number): bigint {
  if (digits >= value.scale) return value.raw * pow10(digits - value.scale);
  return roundDivide(value.raw, pow10(value.scale - digits));
}

/** 除以正整数（如单笔均值）并四舍五入到固定小数位。 */
export function scaledDivide(value: Dec, divisor: number, digits: number): bigint | null {
  if (!Number.isFinite(divisor) || divisor <= 0) return null;
  const n = value.raw * pow10(digits);
  const d = pow10(value.scale) * BigInt(Math.trunc(divisor));
  return roundDivide(n, d);
}

export function formatScaled(raw: bigint, digits: number, group = true): string {
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const text = abs.toString().padStart(digits + 1, '0');
  const intPart = digits ? text.slice(0, -digits) : text;
  const frac = digits ? text.slice(-digits) : '';
  const grouped = group ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : intPart;
  return `${negative ? '-' : ''}${grouped}${digits ? `.${frac}` : ''}`;
}

export function formatUsd(value: Dec | null, digits = 4, group = true): string {
  if (value === null) return '—';
  const raw = scaledRound(value, digits);
  const negative = raw < 0n;
  return `${negative ? '-$' : '$'}${formatScaled(negative ? -raw : raw, digits, group)}`;
}

/** 无货币符号、无千分位的定点小数，适合 CSV 数值列。 */
export function decFixed(value: Dec | null, digits = 10): string {
  if (value === null) return '';
  return formatScaled(scaledRound(value, digits), digits, false);
}

export function formatUsdText(text: string | null | undefined, digits = 4, group = true): string {
  return formatUsd(parseDec(text) ?? null, digits, group);
}

export function formatUsdDiv(value: Dec | null, divisor: number, digits = 6): string {
  if (value === null) return '—';
  const raw = scaledDivide(value, divisor, digits);
  if (raw === null) return '—';
  const negative = raw < 0n;
  return `${negative ? '-$' : '$'}${formatScaled(negative ? -raw : raw, digits, true)}`;
}

/** 用于排序和展示的百分比（如 53.33 表示 53.33%）；分母为 0 或金额未知返回 null。 */
export function percentage(numerator: Dec | null, denominator: Dec | null): number | null {
  if (numerator === null || denominator === null || denominator.raw === 0n) return null;
  const [n, d] = align(numerator, denominator);
  return (Number(n) / Number(d)) * 100;
}

export function formatPercent(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(digits)}%`;
}

export function formatPercentOf(numerator: Dec | null, denominator: Dec | null, digits = 2): string {
  return formatPercent(percentage(numerator, denominator), digits);
}

export function decAbs(value: Dec): Dec {
  return value.raw < 0n ? decNeg(value) : value;
}

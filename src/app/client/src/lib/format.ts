export const int = (n: number | null | undefined) => (n == null ? '' : Math.round(n).toLocaleString('en-US'));
export const compact = (n: number | null | undefined) =>
  n == null ? '' : Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
export const pct = (n: number | null | undefined, digits = 1) => (n == null ? '' : `${(n * 100).toFixed(digits)}%`);
export const signedPct = (n: number | null | undefined, digits = 1) =>
  n == null ? '' : `${n > 0 ? '+' : ''}${(n * 100).toFixed(digits)}%`;
/** A probability that never reads as certain. */
export const chance = (p: number) => (p > 0.999 ? 'over 99.9%' : p < 0.001 ? 'under 0.1%' : `${(p * 100).toFixed(1)}%`);
export const usd = (n: number | null | undefined) =>
  n == null ? '' : `$${Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n)}`;
export const day = (s?: string | null) =>
  s ? new Date(`${s.slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '';
export const dayYear = (s?: string | null) =>
  s ? new Date(`${s.slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
export const when = (s?: string | null) =>
  s ? new Date(s).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
export const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const addDays = (s: string, n: number) => {
  const d = new Date(`${s}T00:00:00`);
  d.setDate(d.getDate() + n);
  return iso(d);
};
export const daysBetween = (from: string, to: string) =>
  Math.round((new Date(`${to}T00:00:00`).getTime() - new Date(`${from}T00:00:00`).getTime()) / 86_400_000);
export const today = () => iso(new Date());
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Visitors per variant for 80% power at 5% significance (two-sided); same rule as the data job. */
export function requiredSample(baseline: number, mde: number) {
  if (baseline <= 0 || mde <= 0) return 0;
  const delta = baseline * mde;
  return Math.ceil((2 * (1.96 + 0.84) ** 2 * baseline * (1 - baseline)) / (delta * delta));
}

/** A design token of the stylesheet as a color string, for the canvas charts. */
export const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

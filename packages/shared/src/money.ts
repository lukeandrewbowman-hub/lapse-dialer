/** "$1,234.50" or 1234.5 → 123450. Null when there is no number in the value. */
export function toCents(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 100) : null;
  const text = String(value ?? '').trim();
  const negative = text.startsWith('-') || /^\(.*\)$/.test(text);
  const clean = text.replace(/[^0-9.]/g, '');
  if (!clean || Number.isNaN(Number(clean))) return null;
  const cents = Math.round(Number(clean) * 100);
  return negative ? -cents : cents;
}

export const formatCents = (cents: number): string =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);

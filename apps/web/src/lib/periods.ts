export const PERIODS = { today: 'Today', week: 'This week', month: 'This month', last: 'Last month', year: 'This year' };
export type Period = keyof typeof PERIODS;

export function range(period: Period): { since: string; until?: string } {
  const d = new Date();
  const [y, m, day] = [d.getFullYear(), d.getMonth(), d.getDate()];
  const since = {
    today: new Date(y, m, day),
    week: new Date(y, m, day - ((d.getDay() + 6) % 7)), // weeks start on Monday
    month: new Date(y, m, 1),
    last: new Date(y, m - 1, 1),
    year: new Date(y, 0, 1),
  }[period];
  return { since: since.toISOString(), ...(period === 'last' && { until: new Date(y, m, 1).toISOString() }) };
}

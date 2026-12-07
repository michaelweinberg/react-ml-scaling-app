import type { DateRange } from 'react-day-picker';

const pad = (n: number) => String(n).padStart(2, '0');

/** YYYY-MM for the month a date falls in, in local time. */
export const monthKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

/** A YYYY-MM-DD string as a local date, so it lands on the right calendar day. */
export function parseDay(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y!, m! - 1, d);
}

/** "Tue 9 Mar", or "Tue 9 Mar 2027" with the year. */
export function formatDay(d: Date, withYear = false): string {
  const part = (options: Intl.DateTimeFormatOptions) => d.toLocaleDateString('en-US', options);
  const text = `${part({ weekday: 'short' })} ${d.getDate()} ${part({ month: 'short' })}`;
  return withYear ? `${text} ${d.getFullYear()}` : text;
}

/** "Tue 9 Mar – Sun 14 Mar"; undefined while no depart date is chosen. */
export function describeDates(range: DateRange | undefined, withYear = false): string | undefined {
  if (!range?.from) return undefined;
  const from = formatDay(range.from, withYear);
  return range.to ? `${from} – ${formatDay(range.to, withYear)}` : `${from} – return not chosen`;
}

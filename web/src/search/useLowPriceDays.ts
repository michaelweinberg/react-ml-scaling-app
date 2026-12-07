import { useEffect, useState } from 'react';
import { getLowPriceDates } from '../api';

/** How long the calendar waits for prices before carrying on without them. */
export const GIVE_UP_MS = 2000;

/**
 * Low-price days for one city and one month (YYYY-MM). Pass null for either
 * to ask for nothing. Each change of city or month makes exactly one request;
 * nothing is kept between requests.
 *
 * Prices are a nicety: a failed request, or one still unanswered after two
 * seconds, ends as "no low-price days" and is never reported as an error.
 * An answer is only ever returned for the city and month it was asked for.
 */
export function useLowPriceDays(
  location: string | null,
  month: string | null,
): { dates: string[]; loading: boolean } {
  const key = location && month ? `${location}|${month}` : null;
  const [answer, setAnswer] = useState<{ key: string; dates: string[] } | null>(null);

  useEffect(() => {
    setAnswer(null);
    if (!location || !month || !key) return;

    const controller = new AbortController();
    let waiting = true;
    const settle = (dates: string[]) => {
      if (!waiting) return;
      waiting = false;
      clearTimeout(timer);
      setAnswer({ key, dates });
    };
    const timer = setTimeout(() => {
      settle([]);
      controller.abort();
    }, GIVE_UP_MS);

    getLowPriceDates(location, month, controller.signal).then(settle, () => settle([]));

    // City or month changed, or the calendar closed: drop this request.
    return () => {
      waiting = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [location, month, key]);

  const current = key !== null && answer?.key === key;
  return { dates: current ? answer.dates : [], loading: key !== null && !current };
}

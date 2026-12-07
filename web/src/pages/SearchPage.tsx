import { ApiCheck } from '../ApiCheck';
import { getLowPriceDates } from '../api';

function nextMonth(): string {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** Placeholder for the search form (location, dates, travelers). */
export function SearchPage() {
  const month = nextMonth();
  return (
    <>
      <h1>Where to next?</h1>
      <p className="lede">The search form goes here: location, dates and travelers.</p>
      <ApiCheck
        title="Pricing service"
        check={async (signal) => {
          const dates = await getLowPriceDates('LIS', month, signal);
          return `Reachable. Lisbon has ${dates.length} low-price days in ${month}.`;
        }}
      />
    </>
  );
}

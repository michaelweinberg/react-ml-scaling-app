import { useRef, useState, type FormEvent } from 'react';
import type { DateRange } from 'react-day-picker';
import { DatesField } from '../search/DatesField';
import { LocationField } from '../search/LocationField';
import { TravelersField } from '../search/TravelersField';
import { describeDates } from '../search/dates';
import { destinationLabel, type Destination } from '../search/destinations';
import { defaultTravelers, describeTravelers, type Travelers } from '../search/travelers';

type Search = { destination: Destination; dates: DateRange | undefined; travelers: Travelers };

/** The search form. Submitting shows a summary; there is no results page. */
export function SearchPage() {
  const [destination, setDestination] = useState<Destination | null>(null);
  const [dates, setDates] = useState<DateRange>();
  const [travelers, setTravelers] = useState<Travelers>(defaultTravelers);
  const [error, setError] = useState<string>();
  const [submitted, setSubmitted] = useState<Search>();
  const locationInput = useRef<HTMLInputElement>(null);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!destination) {
      setError('Choose a city from the list.');
      setSubmitted(undefined);
      locationInput.current?.focus();
      return;
    }
    setSubmitted({ destination, dates, travelers });
  }

  return (
    <>
      <h1>Where to next?</h1>
      <p className="lede">Pick a city, your dates and who is travelling.</p>
      <form className="card search-form" onSubmit={onSubmit} noValidate>
        <LocationField
          value={destination}
          onChange={(d) => {
            setDestination(d);
            if (d) setError(undefined);
          }}
          error={error}
          inputRef={locationInput}
        />
        <DatesField value={dates} onChange={setDates} location={destination?.code ?? null} />
        <TravelersField value={travelers} onChange={setTravelers} />
        <button type="submit" className="action search-submit">
          Search
        </button>
      </form>
      <div role="status">
        {submitted && (
          <section className="card summary">
            <h2>Your search</h2>
            <dl>
              <dt>Destination</dt>
              <dd>
                {destinationLabel(submitted.destination)} ({submitted.destination.code})
              </dd>
              <dt>Dates</dt>
              <dd>{describeDates(submitted.dates, true) ?? 'Not chosen'}</dd>
              <dt>Travelers</dt>
              <dd>{describeTravelers(submitted.travelers)}</dd>
            </dl>
          </section>
        )}
      </div>
    </>
  );
}

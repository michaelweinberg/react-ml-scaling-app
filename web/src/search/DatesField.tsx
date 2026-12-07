import { useId, useMemo, useState } from 'react';
import { DayPicker, labelDayButton, type DateRange } from 'react-day-picker';
import 'react-day-picker/style.css';
import { describeDates, monthKey, parseDay } from './dates';
import { useLowPriceDays } from './useLowPriceDays';
import { usePopover } from './usePopover';

/** Months the calendar can show: this one and the 11 after it. */
const MONTHS_AHEAD = 11;

const startOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);

/**
 * Depart and return dates, picked as a range in one calendar popover. Once a
 * city is chosen, the month on show has its low-price days marked.
 */
export function DatesField({
  value,
  onChange,
  location,
}: {
  value: DateRange | undefined;
  onChange: (value: DateRange | undefined) => void;
  /** The chosen city's code, or null while none is chosen. */
  location: string | null;
}) {
  const id = useId();
  const { open, setOpen, dismiss, trigger, rootProps } = usePopover();
  const today = useMemo(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
    // Read again each time the calendar opens.
  }, [open]);
  const [month, setMonth] = useState(() => startOfMonth(value?.from ?? today));

  // Prices are asked for only while the calendar is open.
  const prices = useLowPriceDays(location, open ? monthKey(month) : null);
  const lowPrice = useMemo(() => prices.dates.map(parseDay), [prices.dates]);

  const text = describeDates(value);

  return (
    <div className="field dates" {...rootProps}>
      <label htmlFor={`${id}-button`}>Dates</label>
      <button
        id={`${id}-button`}
        ref={trigger}
        type="button"
        className="field-box"
        data-empty={text ? undefined : true}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-popover` : undefined}
        onClick={() => {
          if (!open) setMonth(startOfMonth(value?.from ?? new Date()));
          setOpen(!open);
        }}
      >
        {text ?? 'Depart – Return'}
      </button>
      {open && (
        <div className="popover calendar" id={`${id}-popover`} role="dialog" aria-label="Dates">
          <DayPicker
            mode="range"
            selected={value}
            onSelect={onChange}
            resetOnSelect
            month={month}
            onMonthChange={setMonth}
            startMonth={startOfMonth(today)}
            endMonth={new Date(today.getFullYear(), today.getMonth() + MONTHS_AHEAD, 1)}
            disabled={{ before: today }}
            today={today}
            navLayout="around"
            weekStartsOn={1}
            autoFocus
            modifiers={{ lowPrice }}
            modifiersClassNames={{ lowPrice: 'low-price' }}
            labels={{
              labelDayButton: (date, modifiers, options, dateLib) => {
                const label = labelDayButton(date, modifiers, options, dateLib);
                return modifiers.lowPrice ? `${label}, low price` : label;
              },
            }}
          />
          <div className="calendar-foot">
            <span className="hint calendar-prices" role="status">
              {!location ? (
                'Choose a city to see low-price days.'
              ) : prices.loading ? (
                <span className="calendar-checking">Checking prices…</span>
              ) : lowPrice.length > 0 ? (
                <>
                  <span className="low-price-dot" aria-hidden /> Low price
                </>
              ) : null}
            </span>
            <span>
              {value?.from && (
                <button type="button" className="link-button" onClick={() => onChange(undefined)}>
                  Clear
                </button>
              )}
              <button type="button" className="link-button" onClick={dismiss}>
                Done
              </button>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

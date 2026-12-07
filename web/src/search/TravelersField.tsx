import { useId } from 'react';
import { usePopover } from './usePopover';
import {
  MAX_TRAVELERS,
  canChange,
  change,
  describeTravelers,
  type TravelerKind,
  type Travelers,
} from './travelers';

const rows: { kind: TravelerKind; label: string; note: string; one: string }[] = [
  { kind: 'adults', label: 'Adults', note: 'Age 12 and over', one: 'adult' },
  { kind: 'children', label: 'Children', note: 'Age 0 to 11', one: 'child' },
];

/** A button that opens a popover of adult and child counters. Escape closes it. */
export function TravelersField({
  value,
  onChange,
}: {
  value: Travelers;
  onChange: (value: Travelers) => void;
}) {
  const id = useId();
  const { open, setOpen, dismiss, trigger, rootProps } = usePopover();

  return (
    <div className="field travelers" {...rootProps}>
      <label htmlFor={`${id}-button`}>Travelers</label>
      <button
        id={`${id}-button`}
        ref={trigger}
        type="button"
        className="field-box"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-popover` : undefined}
        onClick={() => setOpen(!open)}
      >
        {describeTravelers(value)}
      </button>
      {open && (
        <div className="popover counters" id={`${id}-popover`} role="dialog" aria-label="Travelers">
          {rows.map(({ kind, label, note, one }) => (
            <div className="counter" key={kind}>
              <div>
                <div className="counter-label">{label}</div>
                <div className="hint">{note}</div>
              </div>
              <div className="stepper">
                <button
                  type="button"
                  aria-label={`Remove one ${one}`}
                  disabled={!canChange(value, kind, -1)}
                  onClick={() => onChange(change(value, kind, -1))}
                >
                  −
                </button>
                <span aria-live="polite" aria-label={`${label}: ${value[kind]}`}>
                  {value[kind]}
                </span>
                <button
                  type="button"
                  aria-label={`Add one ${one}`}
                  disabled={!canChange(value, kind, 1)}
                  onClick={() => onChange(change(value, kind, 1))}
                >
                  +
                </button>
              </div>
            </div>
          ))}
          <div className="counters-foot">
            <span className="hint">Up to {MAX_TRAVELERS} travelers</span>
            <button
              type="button"
              className="link-button"
              onClick={dismiss}
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

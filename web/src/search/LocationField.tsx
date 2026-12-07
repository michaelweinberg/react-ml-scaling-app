import { useEffect, useId, useState, type KeyboardEvent, type Ref } from 'react';
import {
  destinationLabel,
  exactDestination,
  matchDestinations,
  type Destination,
} from './destinations';

/**
 * City autocomplete. Typing filters the list; arrow keys move through it,
 * enter picks, escape closes. Only a city from the list counts as chosen:
 * `value` is null while the text is free typing.
 */
export function LocationField({
  value,
  onChange,
  error,
  inputRef,
}: {
  value: Destination | null;
  onChange: (value: Destination | null) => void;
  error?: string;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const id = useId();
  const [text, setText] = useState(value ? destinationLabel(value) : '');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  // With a city chosen the box holds its label, so reopening lists every city.
  const options = matchDestinations(value ? '' : text);
  const optionId = (index: number) => `${id}-option-${index}`;
  const activeId = open && options[active] ? optionId(active) : undefined;

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId]);

  function pick(d: Destination) {
    setText(destinationLabel(d));
    onChange(d);
    setOpen(false);
  }

  function show() {
    if (open) return;
    setOpen(true);
    setActive(value ? Math.max(0, options.indexOf(value)) : 0);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        show();
      } else if (options.length > 0) {
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setActive((active + step + options.length) % options.length);
      }
    } else if (event.key === 'Enter') {
      // With the list closed, enter is left alone and submits the form.
      if (open && options[active]) {
        event.preventDefault();
        pick(options[active]);
      }
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      setOpen(false);
    }
  }

  return (
    <div className="field location">
      <label htmlFor={`${id}-input`}>Where to</label>
      <input
        id={`${id}-input`}
        ref={inputRef}
        className="field-box"
        type="text"
        role="combobox"
        autoComplete="off"
        spellCheck={false}
        placeholder="City or country"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          if (value) onChange(null);
          setOpen(true);
          setActive(0);
        }}
        onFocus={show}
        onClick={show}
        onKeyDown={onKeyDown}
        onBlur={() => {
          setOpen(false);
          // A city typed out in full counts as picked.
          const typed = value ? undefined : exactDestination(text);
          if (typed) pick(typed);
        }}
      />
      {open && (
        // Keep focus in the input while the list is clicked or scrolled.
        <div className="popover options" onMouseDown={(event) => event.preventDefault()}>
          <ul id={`${id}-list`} role="listbox" aria-label="Cities">
            {options.map((d, index) => (
              <li
                key={d.code}
                id={optionId(index)}
                role="option"
                aria-selected={index === active}
                onMouseMove={() => setActive(index)}
                onClick={() => pick(d)}
              >
                <span>
                  <strong>{d.city}</strong>
                  <span className="option-country">{d.country}</span>
                </span>
                <span className="option-code">{d.code}</span>
              </li>
            ))}
          </ul>
          {options.length === 0 && <p className="options-empty">No city matches “{text.trim()}”.</p>}
        </div>
      )}
      {error && (
        <p className="field-error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

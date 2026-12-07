import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';

/**
 * Open and close for a popover under a field's button. It closes on escape
 * (focus goes back to the button), on a click anywhere else, and on tabbing
 * out. Spread `rootProps` on the element that wraps button and popover.
 */
export function usePopover() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  /** Close and put focus back on the button. */
  function dismiss() {
    setOpen(false);
    trigger.current?.focus();
  }

  const rootProps = {
    ref: root,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === 'Escape' && open) {
        event.preventDefault();
        dismiss();
      }
    },
    onBlur: (event: FocusEvent) => {
      // Tabbing out closes it. A null target is a click, handled above.
      if (event.relatedTarget && !root.current?.contains(event.relatedTarget)) setOpen(false);
    },
  };

  return { open, setOpen, dismiss, trigger, rootProps };
}

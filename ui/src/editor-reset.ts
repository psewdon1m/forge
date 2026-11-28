import type { MouseEvent, PointerEvent } from 'react';

export const resetEditorHint = 'Ctrl + click to reset';

export function resetEditorControl<T extends HTMLElement = HTMLElement>(reset?: (control: T) => void) {
  if (!reset) return {};
  const isReset = (event: MouseEvent<T>) => event.ctrlKey && event.button === 0;
  function suppress(event: PointerEvent<T>) {
    if (!isReset(event)) return;
    event.preventDefault();
    event.stopPropagation();
  }
  return {
    title: resetEditorHint,
    onPointerDownCapture: suppress,
    onPointerUpCapture: suppress,
    onClickCapture(event: MouseEvent<T>) {
      if (!isReset(event)) return;
      event.preventDefault();
      event.stopPropagation();
      reset(event.currentTarget);
    },
  };
}

export function resetEditorNumber(value: number, initial: number | undefined, onChange: (value: number) => void, formatted = String(value)) {
  return resetEditorControl<HTMLInputElement>(initial === undefined ? undefined : input => {
    input.value = formatted;
    if (value !== initial) onChange(initial);
  });
}

export function resetEditorRange(value: number, initial: number, onChange: (value: number) => void, clearDraft: () => void) {
  return resetEditorControl<HTMLInputElement>(input => {
    clearDraft();
    const number = input.parentElement?.querySelector('input[type=number]');
    if (number instanceof HTMLInputElement) number.value = String(value);
    if (value !== initial) onChange(initial);
  });
}

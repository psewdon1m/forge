import { useCallback, useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react';

const tapInterval = 320;
const isSpace = (event: KeyboardEvent) => event.code === 'Space' || event.key === ' ';
const interactive = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), button, a[href], [role="button"], [role="menu"], .space-minimap, .inline-checklist, .editor-inspector, .nowheel';

export function useCanvasSpaceKey(canvas: RefObject<HTMLDivElement | null>, enabled: boolean, fit: () => void,
  additionalFocusTarget?: (target: Element) => boolean) {
  const [held, setHeld] = useState(false);
  const pressed = useRef(false);
  const [hand, setHand] = useState(false);
  const start = useRef<number>(undefined);
  const previous = useRef<number>(undefined);
  const cancelTaps = useCallback(() => { start.current = undefined; previous.current = undefined; }, []);

  function onCanvas(event: KeyboardEvent) {
    const root = canvas.current;
    const target = event.target;
    if (!root || !(target instanceof Element)) return false;
    if (target.closest(interactive)) return false;
    if (root.contains(target) || additionalFocusTarget?.(target)) return true;
    return !target.closest('dialog, [role="dialog"]') && root.matches(':hover');
  }

  const eligible = (event: KeyboardEvent) => onCanvas(event) && !event.shiftKey && !event.altKey &&
    !event.ctrlKey && !event.metaKey && !event.isComposing;

  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (hand && event.key === 'Escape' && (onCanvas(event) ||
      event.target instanceof Element && canvas.current?.contains(event.target) && event.target.closest('.tools'))) {
      event.preventDefault();
      event.stopPropagation();
      setHand(false);
      cancelTaps();
      return;
    }
    if (!isSpace(event)) { cancelTaps(); return; }
    if (!pressed.current && !eligible(event)) { cancelTaps(); return; }
    event.preventDefault();
    event.stopPropagation();
    if (pressed.current || event.repeat) return;
    pressed.current = true;
    start.current = event.timeStamp;
    setHeld(true);
  });

  const keyUp = useEffectEvent((event: KeyboardEvent) => {
    if (!isSpace(event) || !pressed.current) return;
    pressed.current = false;
    setHeld(false);
    const down = start.current;
    start.current = undefined;
    if (!eligible(event)) { cancelTaps(); return; }
    event.preventDefault();
    event.stopPropagation();
    const now = event.timeStamp;
    if (down === undefined || now - down > tapInterval) { cancelTaps(); return; }
    if (previous.current !== undefined && now - previous.current <= tapInterval) {
      cancelTaps();
      fit();
    } else previous.current = now;
  });

  useEffect(() => {
    const cancel = () => { pressed.current = false; setHeld(false); cancelTaps(); };
    if (!enabled) { cancel(); return; }
    const down = (event: KeyboardEvent) => keyDown(event);
    const up = (event: KeyboardEvent) => keyUp(event);
    const pointerDown = (event: PointerEvent) => {
      const root = canvas.current;
      if (root && event.target instanceof Element && !event.target.closest(interactive) && root.contains(event.target)) {
        root.focus({ preventScroll: true });
      }
      cancelTaps();
    };
    window.addEventListener('pointerdown', pointerDown, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    return () => {
      window.removeEventListener('pointerdown', pointerDown, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
    };
  }, [canvas, enabled, cancelTaps]);

  return {
    panning: enabled && (held || hand),
    hand,
    cancelTaps,
    toggleHand() {
      cancelTaps();
      setHand(current => !current);
    },
  };
}

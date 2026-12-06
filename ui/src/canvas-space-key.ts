import { useCallback, useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react';

const tapInterval = 320;
const isSpace = (event: KeyboardEvent) => event.code === 'Space' || event.key === ' ';
const interactive = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), button, a[href], [role="button"], [role="menu"], .space-minimap, .inline-checklist, .editor-inspector, .nowheel';

export function useCanvasSpaceKey(canvas: RefObject<HTMLDivElement | null>, enabled: boolean, fit: () => void,
  additionalFocusTarget?: (target: Element) => boolean) {
  const [held, setHeld] = useState(false);
  const [hand, setHand] = useState(false);
  const start = useRef<number>(undefined);
  const previous = useRef<number>(undefined);
  const cancelTaps = useCallback(() => { start.current = undefined; previous.current = undefined; }, []);

  function onCanvas(event: KeyboardEvent) {
    const root = canvas.current;
    const target = event.target;
    if (!root || !(target instanceof Element)) return false;
    if (target === root.ownerDocument.body) return root.matches(':hover');
    return (root.contains(target) || additionalFocusTarget?.(target)) && !target.closest(interactive);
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
    if (!isSpace(event) || !eligible(event)) { cancelTaps(); return; }
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) start.current = event.timeStamp;
    setHeld(true);
  });

  const keyUp = useEffectEvent((event: KeyboardEvent) => {
    if (!isSpace(event)) return;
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
    const cancel = () => { setHeld(false); cancelTaps(); };
    if (!enabled) { cancel(); return; }
    const down = (event: KeyboardEvent) => keyDown(event);
    const up = (event: KeyboardEvent) => keyUp(event);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    return () => {
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
    };
  }, [enabled, cancelTaps]);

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

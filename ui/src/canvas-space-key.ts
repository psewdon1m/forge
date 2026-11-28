import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

const tapInterval = 320;

export function useCanvasSpaceKey(enabled: boolean, fit: () => void) {
  const [held, setHeld] = useState(false);
  const start = useRef<number>(undefined);
  const previous = useRef<number>(undefined);
  const cancelTaps = () => { start.current = undefined; previous.current = undefined; };

  useEffect(() => {
    const cancel = () => { setHeld(false); cancelTaps(); };
    const keyup = (event: globalThis.KeyboardEvent) => { if (event.code === 'Space') setHeld(false); };
    if (!enabled) cancel();
    window.addEventListener('blur', cancel);
    window.addEventListener('keyup', keyup);
    return () => {
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keyup', keyup);
    };
  }, [enabled]);

  const eligible = (event: KeyboardEvent) => enabled && event.code === 'Space' && !event.shiftKey &&
    !event.altKey && !event.ctrlKey && !event.metaKey && !event.nativeEvent.isComposing &&
    event.target instanceof Element && !event.target.closest(
      'input,textarea,select,[contenteditable=true],button,a[href],[role=menu],.space-minimap,.inline-checklist,.editor-inspector,.nowheel',
    );

  return {
    panning: enabled && held,
    cancelTaps,
    blur() { setHeld(false); cancelTaps(); },
    keyDown(event: KeyboardEvent) {
      if (!eligible(event)) { cancelTaps(); return false; }
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) {
        start.current = event.timeStamp;
        setHeld(true);
      }
      return true;
    },
    keyUp(event: KeyboardEvent) {
      if (event.code !== 'Space') return;
      setHeld(false);
      const down = start.current;
      start.current = undefined;
      const now = event.timeStamp;
      if (!eligible(event) || down === undefined || now - down > tapInterval) { cancelTaps(); return; }
      event.preventDefault();
      event.stopPropagation();
      if (previous.current !== undefined && now - previous.current <= tapInterval) {
        cancelTaps();
        fit();
      } else previous.current = now;
    },
  };
}

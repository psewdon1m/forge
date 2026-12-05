import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUpRight, Power } from 'lucide-react';
import '@fontsource-variable/space-grotesk';
import './tray-menu.css';
import { ControlHelp } from './control-help';

declare global {
  interface Window {
    forgeTray?: { choose(action: 'open' | 'quit' | 'dismiss'): void; onShown(callback: () => void): () => void };
  }
}

function TrayMenu() {
  const menu = useRef<HTMLDivElement>(null);
  const [keyboardNavigation, setKeyboardNavigation] = useState(false);
  useEffect(() => {
    const focusFirst = () => {
      setKeyboardNavigation(false);
      menu.current?.querySelector('button')?.focus();
    };
    focusFirst();
    return window.forgeTray?.onShown(focusFirst);
  }, []);

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      window.forgeTray?.choose('dismiss');
      return;
    }
    const items = Array.from(event.currentTarget.querySelectorAll('button'));
    const current = items.findIndex(item => item === document.activeElement);
    const first = event.key === 'Home';
    const last = event.key === 'End';
    const forward = event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey);
    const backward = event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey);
    if (!first && !last && !forward && !backward) return;
    event.preventDefault();
    setKeyboardNavigation(true);
    const next = first ? 0 : last ? items.length - 1 : (current + (forward ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }

  return <>
    <div className="tray-status" role="status"><span className="tray-status-dot" aria-hidden />Forge is running</div>
    <div className="tray-commands" ref={menu} role="menu" aria-label="Forge" data-keyboard-navigation={keyboardNavigation} onKeyDown={handleKeys}>
      <button type="button" role="menuitem" onClick={() => window.forgeTray?.choose('open')}><ArrowUpRight size={15} aria-hidden />Open Forge</button>
      <button type="button" role="menuitem" onClick={() => window.forgeTray?.choose('quit')}><Power size={15} aria-hidden />Quit Forge</button>
    </div>
  </>;
}

createRoot(document.getElementById('root')!).render(<><TrayMenu /><ControlHelp /></>);

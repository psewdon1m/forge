import { useId, useRef, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

type Option = { id: string; label: string; icon: ReactNode; shortcut?: string; disabled?: boolean };

export function LayoutToolMenu({ label, icon, options, value, disabled, onSelect }: {
  label: string; icon: ReactNode; options: Option[]; value?: string; disabled?: boolean; onSelect: (id: string) => void;
}) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const picked = options.find(option => option.id === value);
  return <div className="layout-tool-menu">
    <button ref={trigger} type="button" aria-label={label} title={picked?.label ?? label} aria-haspopup="menu"
      data-picked={!!picked} popoverTarget={id} disabled={disabled}
      onClick={event => {
        const bounds = event.currentTarget.getBoundingClientRect();
        const width = Math.min(224, window.innerWidth - 16);
        Object.assign(menu.current!.style, {
          left: Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8)) + 'px',
          bottom: window.innerHeight - bounds.top + 5 + 'px', width: width + 'px',
        });
      }}>
      {picked?.icon ?? icon}<span>{picked?.label ?? label}</span><ChevronDown size={12}/>
    </button>
    <div id={id} ref={menu} popover="auto" className="command-popup layout-tool-options" role="menu" aria-label={label}
      onToggle={event => {
        if (event.newState !== 'open') return;
        const first = event.currentTarget.querySelector<HTMLButtonElement>('button[aria-checked=true]:not(:disabled)') ??
          event.currentTarget.querySelector<HTMLButtonElement>('button:not(:disabled)');
        first?.focus();
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.hidePopover();
          trigger.current?.focus();
          return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        if (!buttons.length) return;
        event.preventDefault();
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const target = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[target].focus();
      }}>
      {options.map(option => <button key={option.id} role="menuitemradio" type="button" aria-checked={option.id === value}
        disabled={option.disabled} onClick={event => {
          menu.current?.hidePopover();
          onSelect(option.id);
          event.currentTarget.closest<HTMLElement>('.layout-frame-view')?.focus({ preventScroll: true });
        }}>
        <span className="command-icon">{option.icon}</span><span className="layout-tool-option-name">{option.label}</span>
        {option.shortcut && <kbd>{option.shortcut}</kbd>}
      </button>)}
    </div>
  </div>;
}

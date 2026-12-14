import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, Plus, Redo2, Undo2, X } from 'lucide-react';

export type Command = {
  label: string;
  help?: string;
  key?: string;
  run?: () => void;
  icon?: ReactNode;
  shortcut?: string;
  disabled?: boolean;
  checked?: boolean;
  children?: Command[];
};
export type CommandGroup = { heading?: string; items: Command[] };
type Menu = { label: string; groups: CommandGroup[] };
export type ProjectTab = { id: string; title: string; folderName?: string; temporary?: boolean };

export function HistoryCommands({ canUndo, canRedo, onUndo, onRedo, shortcuts }: {
  canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void;
  shortcuts?: { undo: string; redo: string };
}) {
  return <div className="quick-history" aria-label="History commands" role="group">
    <button type="button" title={shortcuts ? 'Undo (' + shortcuts.undo + ')' : 'Undo'}
      aria-label="Undo" disabled={!canUndo} onClick={onUndo}><Undo2 size={16} aria-hidden /></button>
    <button type="button" title={shortcuts ? 'Redo (' + shortcuts.redo + ')' : 'Redo'}
      aria-label="Redo" disabled={!canRedo} onClick={onRedo}><Redo2 size={16} aria-hidden /></button>
  </div>;
}

export function ProjectChrome({ title, plainTitle, onPlainBack, version, sample, tabs, active, locked, canUndo, canRedo, onUndo, onRedo,
  onSelect, onClose, onNew, menus, actions, onMenuOpen, shortcuts }: {
  title: string; plainTitle?: string; onPlainBack: () => void;
  version: string; sample: boolean; tabs: ProjectTab[]; active: string; locked: boolean;
  canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void;
  onSelect: (id: string) => void; onClose: (id: string) => void; onNew: () => void;
  menus: Menu[]; actions?: ReactNode; onMenuOpen: (open: boolean) => void;
  shortcuts: { newProject: string; undo: string; redo: string };
}) {
  const strip = useRef<HTMLDivElement>(null);
  const tab = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    tab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);
  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === 'ArrowLeft' ? index - 1 : event.key === 'ArrowRight' ? index + 1
      : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : index;
    if (next === index || !tabs.length) return;
    event.preventDefault();
    strip.current?.querySelectorAll<HTMLButtonElement>('[data-project-tab]')[(next + tabs.length) % tabs.length]?.focus();
  }
  return <header className="project-chrome">
    <div className="window-caption">
      <h1 className="workspace-heading">{title}</h1>
      <div className="window-title"><span className="brand-mark" aria-hidden="true" />
        <span className="window-product">Forge {version}</span>
        <nav className="window-breadcrumbs" aria-label="Workspace path">
          <span aria-hidden="true">/</span>
          {plainTitle ? <>
            <button className="window-project" type="button" aria-label="Back" title="Back to Space"
              onClick={onPlainBack}>{title}</button>
            <span aria-hidden="true">/</span>
            <span className="window-plain" aria-current="page" title={plainTitle}>{plainTitle}</span>
          </> : <span className="window-project" title={title}>{title}</span>}
        </nav>
      </div>
    </div>
    <div className="project-tabbar">
      <div className="project-tabs" ref={strip} role="group" aria-label="Open projects">
        {sample && <span className="project-tab sample-tab">{title}</span>}
        {tabs.map((item, index) => {
          const duplicate = tabs.some(other => other.id !== item.id && other.title === item.title);
          const label = duplicate && item.folderName ? item.title + ' · ' + item.folderName : item.title;
          return <div className="project-tab" key={item.id} data-active={item.id === active}>
            <button type="button" data-project-tab ref={item.id === active ? tab : undefined} title={label}
              aria-current={item.id === active ? 'page' : undefined} disabled={locked}
              onKeyDown={event => moveTab(event, index)} onClick={() => onSelect(item.id)}>{label}</button>
            <button type="button" className="tab-close" title={'Close ' + label} aria-label={'Close ' + label}
              disabled={locked} onClick={() => onClose(item.id)}><X size={13} aria-hidden /></button>
          </div>;
        })}
      </div>
      <button type="button" className="add-project" aria-label="New project" title={'New project (' + shortcuts.newProject + ')'}
        disabled={locked} onClick={onNew}><Plus size={17} aria-hidden /></button>
    </div>
    <div className="command-row">
      <CommandMenus menus={menus} onOpenChange={onMenuOpen} />
      <HistoryCommands canUndo={canUndo} canRedo={canRedo} onUndo={onUndo} onRedo={onRedo} shortcuts={shortcuts} />
      {actions && <div className="command-actions">{actions}</div>}
    </div>
  </header>;
}

export function CommandMenus({ menus, onOpenChange }: { menus: Menu[]; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState<string>();
  const [sub, setSub] = useState<string>();
  const [placement, setPlacement] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const prefix = useId();
  const focusRequest = useRef<string | undefined>(undefined);
  const menu = menus.find(item => item.label === open);
  const branch = menu?.groups.flatMap(group => group.items).find(item => item.label === sub);
  const groups: CommandGroup[] | undefined = branch?.children ? [{ items: [{ label: 'Back', icon: <ArrowLeft size={14} />, run: returnToRoot }, ...branch.children] }] : menu?.groups;
  function trigger(label?: string) {
    return Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[data-menu-trigger]') ?? [])
      .find(button => button.dataset.menuTrigger === label);
  }
  function returnToRoot() {
    focusRequest.current = sub;
    setSub(undefined);
  }
  function close(focus: boolean) {
    if (focus) trigger(open)?.focus();
    setSub(undefined);
    setOpen(undefined);
  }
  function position(label: string) {
    const anchor = trigger(label)?.getBoundingClientRect();
    const bounds = root.current?.getBoundingClientRect();
    if (anchor && bounds) setPlacement(Math.max(-bounds.left + 6, Math.min(anchor.left, window.innerWidth - 306) - bounds.left));
  }
  function show(label: string, focus: 'first' | 'last' = 'first') {
    position(label);
    focusRequest.current = focus;
    setSub(undefined);
    setOpen(label);
  }
  function options() {
    return Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
  }
  const isOpen = Boolean(open);
  useLayoutEffect(() => {
    if (!isOpen) return;
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [isOpen, onOpenChange]);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) {
        setOpen(undefined);
        setSub(undefined);
      }
    };
    const blur = () => { setOpen(undefined); setSub(undefined); };
    const resize = () => position(open);
    document.addEventListener('pointerdown', dismiss, true);
    window.addEventListener('blur', blur);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      window.removeEventListener('blur', blur);
      window.removeEventListener('resize', resize);
    };
  }, [open]);
  useEffect(() => {
    if (!open || !focusRequest.current) return;
    const request = focusRequest.current;
    focusRequest.current = undefined;
    const items = options();
    (request === 'last' ? items.at(-1) : request === 'first' ? items[0] : items.find(item => item.dataset.command === request))?.focus();
  }, [open, sub]);

  function onPanelKey(event: KeyboardEvent<HTMLDivElement>) {
    const items = options();
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const item = groups?.flatMap(group => group.items).find(entry => entry.label === items[index]?.dataset.command);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    } else if (event.key === 'Escape' || (sub && event.key === 'ArrowLeft')) {
      event.preventDefault();
      event.stopPropagation();
      if (sub) returnToRoot(); else close(true);
    } else if (item?.children && event.key === 'ArrowRight') {
      event.preventDefault();
      focusRequest.current = 'first';
      setSub(item.label);
    } else if (event.key === 'Tab') {
      close(true);
    }
  }
  return <div className="command-menus" ref={root}>
    {menus.map(item => <button key={item.label} type="button" data-menu-trigger={item.label} aria-haspopup="menu"
      aria-controls={open === item.label ? prefix : undefined} aria-expanded={open === item.label}
      onPointerEnter={() => { if (open && open !== item.label) show(item.label); }}
      onClick={() => { if (open === item.label) options()[0]?.focus(); else show(item.label); }}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (open === item.label) (event.key === 'ArrowUp' ? options().at(-1) : options()[0])?.focus();
          else show(item.label, event.key === 'ArrowUp' ? 'last' : 'first');
        }
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          const index = menus.indexOf(item);
          trigger(menus[(index + (event.key === 'ArrowRight' ? 1 : -1) + menus.length) % menus.length]?.label)?.focus();
        }
      }}>{item.label}</button>)}
    {menu && groups && <div className="command-popup" role="menu" aria-label={sub ?? menu.label} id={prefix}
      ref={panel} style={{ left: placement }} onKeyDown={onPanelKey}>
      {groups.map((group, index) => <div className="command-group" role="group" aria-label={group.heading} key={group.heading ?? index}>
        {group.heading && <div className="command-group-title" aria-hidden="true">{group.heading}</div>}
        {group.items.map(item => <button type="button" key={item.key ?? item.label} data-command={item.label} data-help={item.help}
          role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
          aria-checked={item.checked} aria-haspopup={item.children ? 'menu' : undefined}
          tabIndex={-1} disabled={item.disabled} onClick={() => {
            if (item.children) {
              focusRequest.current = 'first';
              setSub(item.label);
            } else if (item.label === 'Back' && sub) returnToRoot();
            else { close(true); item.run?.(); }
          }}>
          {item.icon && <span className="command-icon" aria-hidden="true">{item.icon}</span>}
          <span className="command-label">{item.label}</span>
          {item.children ? <ChevronRight size={14} aria-hidden /> : item.checked && item.icon
            ? <span className="command-check" aria-hidden="true">✓</span>
            : item.shortcut && <kbd aria-hidden="true">{item.shortcut}</kbd>}
        </button>)}
      </div>)}
    </div>}
  </div>;
}

export function ProjectDialog({ title, description, children, onClose }: {
  title: string; description?: string; children: ReactNode; onClose: () => void;
}) {
  const element = useRef<HTMLDialogElement>(null);
  const id = useId();
  const descriptionId = useId();
  useEffect(() => { element.current?.showModal(); }, []);
  return <dialog className="project-dialog" ref={element} aria-labelledby={id} aria-describedby={description ? descriptionId : undefined} onCancel={event => {
    event.preventDefault();
    onClose();
  }}>
    <h2 id={id}>{title}</h2>
    {description && <p id={descriptionId}>{description}</p>}
    {children}
  </dialog>;
}

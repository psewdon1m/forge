import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, Plus, Redo2, Undo2, X } from 'lucide-react';

import type { ProjectPosition } from './project-api';

export type Command = {
  label: string;
  help?: string;
  key?: string;
  run?: (point?: ProjectPosition, impulse?: ProjectPosition) => void;
  dragPreview?: () => ReactNode;
  icon?: ReactNode;
  shortcut?: string;
  disabled?: boolean;
  checked?: boolean;
  children?: Command[];
};
export type CommandGroup = { heading?: string; items: Command[] };
type Menu = { label: string; groups: CommandGroup[] };
export type PathPart = { label: string; run?: () => void; choices?: Command[]; help?: string };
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

export function ProjectChrome({ title, path, onProjectPath, version, sample, tabs, active, locked, canUndo, canRedo, onUndo, onRedo,
  onSelect, onClose, onNew, menus, actions, onMenuOpen, shortcuts }: {
  title: string; path: PathPart[]; onProjectPath: () => void;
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
          {path.length ? <button className="window-project" type="button"
            aria-label={path[0].choices || path[0].run ? 'Return to ' + title : 'Back'} title={title}
            data-help={path[0].choices ? "Return to the canvas or node you left. You can also hold Left Alt and scroll down." : "Return to Space."} onClick={onProjectPath}>{title}</button>
            : <span className="window-project" aria-current="page" title={title}>{title}</span>}
          {path.map((part, index) => <span key={index} className="window-path-part">
            <span aria-hidden="true">/</span>
            {part.choices ? <CommandMenus menus={[{ label: part.label, groups: [{ items: part.choices }] }]}
              pathLabel={part.help ?? 'Choose ' + part.label} current={index === path.length - 1} onOpenChange={onMenuOpen} />
              : part.run ? <button type="button" title={part.label} data-help={part.help} onClick={part.run}
                aria-current={index === path.length - 1 ? 'page' : undefined}>{part.label}</button>
              : <span className="window-plain" aria-current="page" title={part.label}>{part.label}</span>}
          </span>)}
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

export function CommandMenus({ menus, onOpenChange, pathLabel, current }: {
  menus: Menu[]; onOpenChange?: (open: boolean) => void; pathLabel?: string; current?: boolean;
}) {
  const [open, setOpen] = useState<string>();
  const [branch, setBranch] = useState<{ label: string; left: number; top: number }>();
  const [placement, setPlacement] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const submenu = useRef<HTMLDivElement>(null);
  const prefix = useId();
  const focusRequest = useRef<{ panel: 'root' | 'sub'; item: 'first' | 'last' } | undefined>(undefined);
  const menu = menus.find(item => item.label === open);
  const children = menu?.groups.flatMap(group => group.items).find(item => item.label === branch?.label)?.children;
  const options = (element: HTMLElement | null) =>
    Array.from(element?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
  const trigger = (label?: string) => Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[data-menu-trigger]') ?? [])
    .find(button => button.dataset.menuTrigger === label);

  function close(focus: boolean) {
    if (focus) trigger(open)?.focus();
    setBranch(undefined);
    setOpen(undefined);
  }
  function position(label: string) {
    const anchor = trigger(label)?.getBoundingClientRect();
    const bounds = root.current?.getBoundingClientRect();
    if (anchor && bounds) setPlacement(Math.max(-bounds.left + 6, Math.min(anchor.left, window.innerWidth - 306) - bounds.left));
  }
  function show(label: string, focus: 'first' | 'last' = 'first') {
    position(label);
    focusRequest.current = { panel: 'root', item: focus };
    setBranch(undefined);
    setOpen(label);
  }
  function openBranch(item: Command, button: HTMLButtonElement, focus: boolean) {
    const rootBox = root.current?.getBoundingClientRect();
    const panelBox = panel.current?.getBoundingClientRect();
    if (!rootBox || !panelBox || item.disabled) return;
    const box = button.getBoundingClientRect();
    const width = Math.min(300, window.innerWidth - 12);
    const right = panelBox.right - 1;
    const left = right + width + 6 <= window.innerWidth ? right : Math.max(6, panelBox.left - width + 1);
    const height = Math.min(window.innerHeight - 20, (item.children?.length ?? 0) * 27 + 10);
    setBranch({ label: item.label, left: left - rootBox.left,
      top: Math.max(6, Math.min(box.top, window.innerHeight - height - 6)) - rootBox.top });
    if (focus) focusRequest.current = { panel: 'sub', item: 'first' };
  }
  function returnToRoot() {
    options(panel.current).find(button => button.dataset.command === branch?.label)?.focus();
    setBranch(undefined);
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
        setBranch(undefined);
      }
    };
    const blur = () => { setOpen(undefined); setBranch(undefined); };
    const resize = () => { position(open); setBranch(undefined); };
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
    const request = focusRequest.current;
    if (!open || !request) return;
    focusRequest.current = undefined;
    const items = options(request.panel === 'sub' ? submenu.current : panel.current);
    (request.item === 'last' ? items.at(-1) : items[0])?.focus();
  }, [open, branch]);

  function onPanelKey(event: KeyboardEvent<HTMLDivElement>, nested: boolean) {
    const items = options(event.currentTarget);
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const item = menu?.groups.flatMap(group => group.items).find(entry => entry.label === items[index]?.dataset.command);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      if (!nested) setBranch(undefined);
      items[next]?.focus();
    } else if (event.key === 'Escape' || (nested && event.key === 'ArrowLeft')) {
      event.preventDefault();
      event.stopPropagation();
      if (nested || branch) returnToRoot(); else close(true);
    } else if (!nested && item?.children && event.key === 'ArrowRight') {
      event.preventDefault();
      openBranch(item, items[index], true);
    } else if (event.key === 'Tab') {
      close(true);
    }
  }
  function renderGroups(groups: CommandGroup[], nested = false) {
    return groups.map((group, index) => <div className="command-group" role="group" aria-label={group.heading} key={group.heading ?? index}>
      {group.heading && <div className="command-group-title" aria-hidden="true">{group.heading}</div>}
      {group.items.map(item => <button type="button" key={item.key ?? item.label} data-command={item.label} data-help={item.help}
        role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
        aria-checked={item.checked} aria-haspopup={item.children ? 'menu' : undefined}
        aria-expanded={item.children ? branch?.label === item.label : undefined}
        aria-controls={item.children && branch?.label === item.label ? prefix + '-submenu' : undefined}
        tabIndex={-1} disabled={item.disabled} onPointerEnter={event => {
          if (nested || event.pointerType === 'touch') return;
          if (item.children && !item.disabled) openBranch(item, event.currentTarget, false);
          else setBranch(undefined);
        }} onClick={event => {
          if (item.children) openBranch(item, event.currentTarget, true);
          else { close(true); item.run?.(); }
        }}>
        {item.icon && <span className="command-icon" aria-hidden="true">{item.icon}</span>}
        <span className="command-label">{item.label}</span>
        {item.children ? <ChevronRight size={14} aria-hidden /> : item.checked && item.icon
          ? <span className="command-check" aria-hidden="true">✓</span>
          : item.shortcut && <kbd aria-hidden="true">{item.shortcut}</kbd>}
      </button>)}
    </div>);
  }
  return <div className={pathLabel ? 'command-menus path-menu' : 'command-menus'} ref={root}>
    {menus.map(item => <button key={item.label} type="button" data-menu-trigger={item.label} aria-haspopup="menu"
      aria-controls={open === item.label ? prefix : undefined} aria-expanded={open === item.label}
      aria-current={current ? 'page' : undefined} aria-label={pathLabel} data-help={pathLabel} title={pathLabel ? item.label : undefined}
      onPointerEnter={() => { if (open && open !== item.label) show(item.label); }}
      onClick={() => {
        if (open !== item.label) show(item.label);
        else if (pathLabel) close(true);
        else options(panel.current)[0]?.focus();
      }}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const items = options(panel.current);
          if (open === item.label) (event.key === 'ArrowUp' ? items.at(-1) : items[0])?.focus();
          else show(item.label, event.key === 'ArrowUp' ? 'last' : 'first');
        }
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          const index = menus.indexOf(item);
          trigger(menus[(index + (event.key === 'ArrowRight' ? 1 : -1) + menus.length) % menus.length]?.label)?.focus();
        }
      }}>{item.label}</button>)}
    {menu && <div className="command-popup" role="menu" aria-label={pathLabel ?? menu.label} id={prefix} ref={panel}
      style={{ left: placement }} onKeyDown={event => onPanelKey(event, false)}>
      {renderGroups(menu.groups)}
    </div>}
    {branch && children && <div className="command-popup command-submenu" role="menu" aria-label={branch.label} id={prefix + '-submenu'}
      ref={submenu} style={{ left: branch.left, top: branch.top }} onKeyDown={event => onPanelKey(event, true)}>
      {renderGroups([{ items: children }], true)}
    </div>}
  </div>;
}

export function ProjectDialog({ title, description, children, onClose, className }: {
  title: string; description?: string; children: ReactNode; onClose: () => void; className?: string;
}) {
  const element = useRef<HTMLDialogElement>(null);
  const id = useId();
  const descriptionId = useId();
  useEffect(() => { element.current?.showModal(); }, []);
  return <dialog className={className ? 'project-dialog ' + className : 'project-dialog'} ref={element} aria-labelledby={id} aria-describedby={description ? descriptionId : undefined} onCancel={event => {
    event.preventDefault();
    onClose();
  }}>
    <h2 id={id}>{title}</h2>
    {description && <p id={descriptionId}>{description}</p>}
    {children}
  </dialog>;
}

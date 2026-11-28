import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { CalendarDays, Check, ChevronLeft, ChevronRight, Circle, Square, X } from 'lucide-react';
import type { CalendarEntry } from './project-api';
import { ProjectDialog } from './project-chrome';
import { SpaceCommandMenu } from './space-navigation';

const colors: CalendarEntry['color'][] = ['red', 'amber', 'green', 'blue', 'violet'];
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function dateKey(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part, index) => String(part).padStart(index ? 2 : 4, '0')).join('-');
}

const selectedMonths = new Map<string, string>();
const monthChanges = new EventTarget();

function useCalendarMonth(projectId: string, nodeId: string) {
  const key = `forge.calendar-month:${projectId}:${nodeId}`;
  const subscribe = useCallback((listener: () => void) => {
    monthChanges.addEventListener(key, listener);
    return () => monthChanges.removeEventListener(key, listener);
  }, [key]);
  const read = useCallback(() => {
    if (selectedMonths.has(key)) return selectedMonths.get(key);
    try {
      const value = localStorage.getItem(key);
      return value && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(value) ? value : undefined;
    } catch { return undefined; }
  }, [key]);
  const month = useSyncExternalStore(subscribe, read);
  function select(date: Date) {
    const value = dateKey(date).slice(0, 7);
    if (value === month) return;
    selectedMonths.set(key, value);
    try { localStorage.setItem(key, value); }
    catch { /* The month remains selected for this session. */ }
    monthChanges.dispatchEvent(new Event(key));
  }
  return {
    date: month ? new Date(Number(month.slice(0, 4)), Number(month.slice(5)) - 1, 1) : new Date(),
    select,
  };
}

function monthName(date: Date) {
  return date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

function calendarMonth(date: Date, entries: CalendarEntry[]) {
  const year = date.getFullYear();
  const month = date.getMonth();
  const first = new Date(year, month, 1);
  const start = (first.getDay() + 6) % 7;
  const count = new Date(year, month + 1, 0).getDate();
  const entriesByDay = new Map<string, CalendarEntry[]>();
  for (const entry of entries) {
    const items = entriesByDay.get(entry.date);
    if (items) items.push(entry);
    else entriesByDay.set(entry.date, [entry]);
  }
  const days = Array.from({ length: count }, (_, index) => {
    const value = new Date(year, month, index + 1);
    const key = dateKey(value);
    return { key, value, items: entriesByDay.get(key) ?? [] };
  });
  return { start, days };
}

type CalendarViewProps = { projectId: string; nodeId: string; entries: CalendarEntry[]; done?: ReadonlySet<string> };

function CalendarEntryLabel({ entry, complete }: { entry: CalendarEntry; complete: boolean }) {
  const Icon = entry.task ? complete ? Check : Square : Circle;
  return <><Icon size={12} aria-hidden /><span>{entry.label}</span></>;
}

function CalendarWeekdays() {
  return <div className="calendar-weekdays">
    {weekdays.map(day => <strong key={day}>{day}</strong>)}
  </div>;
}

export function CalendarCardPreview({ projectId, nodeId, entries, done }: CalendarViewProps) {
  const { date } = useCalendarMonth(projectId, nodeId);
  const { start, days } = calendarMonth(date, entries);
  const today = dateKey(new Date());
  const label = monthName(date);
  return <section className="calendar-preview" aria-label={label}>
    <h3>{label}</h3>
    <CalendarWeekdays />
    <div className="calendar-grid">
      {days.map(({ key, value, items }, index) => <div key={key} className="calendar-day" data-color={items.at(-1)?.color}
        style={index === 0 ? { gridColumnStart: start + 1 } : undefined}>
        <time dateTime={key} aria-current={key === today ? 'date' : undefined}>{value.getDate()}</time>
        {items.map(entry => <div key={entry.id} className="calendar-entry" data-color={entry.color}>
          <CalendarEntryLabel entry={entry} complete={entry.done ?? done?.has(entry.id) ?? false} />
        </div>)}
      </div>)}
    </div>
  </section>;
}

function CalendarEntryButton({ entry, complete, onEdit }: {
  entry: CalendarEntry; complete: boolean; onEdit: (entry: CalendarEntry, trigger: HTMLButtonElement) => void;
}) {
  const type = entry.task ? complete ? 'Completed task' : 'Task' : 'Mark';
  return <button type="button" className="calendar-entry" data-color={entry.color}
    aria-label={entry.label + ', ' + type} title={entry.label} onClick={event => onEdit(entry, event.currentTarget)}>
    <CalendarEntryLabel entry={entry} complete={complete} />
  </button>;
}

export function CalendarPlain({ projectId, nodeId, entries, done, busy, onSave }: CalendarViewProps & {
  busy: boolean; onSave: (entries: CalendarEntry[]) => void;
}) {
  const { date, select } = useCalendarMonth(projectId, nodeId);
  const [activeDay, setActiveDay] = useState(() => dateKey(new Date()));
  const [draft, setDraft] = useState<CalendarEntry>();
  const [menu, setMenu] = useState<{ day: string; x: number; y: number }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const year = date.getFullYear();
  const month = date.getMonth();
  const { start, days } = calendarMonth(date, entries);
  const monthEntries = days.filter(day => day.items.length);

  const closeMenu = useCallback((restoreFocus: boolean) => {
    setMenu(undefined);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }, []);

  function openMenu(day: string, x: number, y: number, button: HTMLButtonElement | null) {
    if (busy) return;
    button?.focus({ preventScroll: true });
    trigger.current = button;
    setActiveDay(day);
    setMenu({ day, x, y });
  }

  function addEntry(task: boolean) {
    if (!menu || busy) return;
    setDraft({ id: '', date: menu.day, label: '', task, color: task ? 'green' : 'blue' });
    setMenu(undefined);
  }

  function editEntry(entry: CalendarEntry, button: HTMLButtonElement) {
    trigger.current = button;
    setDraft(entry);
  }

  function closeEditor() {
    setDraft(undefined);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }

  function renderEntry(entry: CalendarEntry) {
    return <CalendarEntryButton key={entry.id} entry={entry} complete={entry.done ?? done?.has(entry.id) ?? false} onEdit={editEntry} />;
  }

  return <section className="calendar-workbench" aria-label="Calendar">
    <div className="calendar-surface">
      <header>
        <button type="button" aria-label="Previous month" onClick={() => select(new Date(year, month - 1, 1))}><ChevronLeft size={16} /></button>
        <h2>{monthName(date)}</h2>
        <button type="button" aria-label="Next month" onClick={() => select(new Date(year, month + 1, 1))}><ChevronRight size={16} /></button>
        <button type="button" onClick={() => {
          const today = new Date();
          select(today);
          setActiveDay(dateKey(today));
        }}><CalendarDays size={14} /> Today</button>
      </header>
      <CalendarWeekdays />
      <div className="calendar-grid">
        {Array.from({ length: start }, (_, index) => <div key={'empty' + index} />)}
        {days.map(({ key, value, items }) => <div key={key} className="calendar-day" data-color={items.at(-1)?.color}
          data-active={activeDay === key}
          onContextMenu={event => {
            event.preventDefault();
            openMenu(key, event.clientX, event.clientY, event.currentTarget.querySelector('button'));
          }}>
          <button type="button" aria-label={key} aria-haspopup="menu" aria-expanded={menu?.day === key}
            onClick={() => setActiveDay(key)}
            onKeyDown={event => {
              if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10') &&
                event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              const bounds = event.currentTarget.getBoundingClientRect();
              openMenu(key, bounds.left, bounds.bottom, event.currentTarget);
            }}>{value.getDate()}</button>
          {items.map(renderEntry)}
        </div>)}
      </div>
    </div>
    <aside className="calendar-agenda" aria-label="Month agenda">
      <h3>Marks and tasks</h3>
      {monthEntries.length === 0 && <p>No marks or tasks this month.</p>}
      {monthEntries.map(({ key, value, items }) => <div className="calendar-agenda-day" key={key}>
        <time dateTime={key}>{value.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</time>
        {items.map(renderEntry)}
      </div>)}
    </aside>
    {menu && <div className="calendar-menu-layer">
      <SpaceCommandMenu title={'Calendar ' + menu.day} screen={menu} onClose={closeMenu} commands={[
        { label: 'Add mark', icon: <Circle size={14} />, disabled: busy, run: () => addEntry(false) },
        { label: 'Add task', icon: <Square size={14} />, disabled: busy, run: () => addEntry(true) },
      ]} onSelect={command => command.run?.()} />
    </div>}
    {draft && <ProjectDialog title={draft.id ? 'Edit entry' : draft.task ? 'Add task' : 'Add mark'}
      description={draft.id ? undefined : draft.date} onClose={closeEditor}>
      <form className="calendar-form" onSubmit={event => {
        event.preventDefault();
        if (busy || !draft.label.trim()) return;
        const item = { ...draft, label: draft.label.trim(), id: draft.id || crypto.randomUUID() };
        onSave(draft.id ? entries.map(entry => entry.id === item.id ? item : entry) : [...entries, item]);
        closeEditor();
      }}>
        <label>Title <input autoFocus required maxLength={240} value={draft.label}
          onChange={event => setDraft({ ...draft, label: event.currentTarget.value })} /></label>
        {draft.id && <>
          <label>Date <input type="date" required value={draft.date}
            onChange={event => setDraft({ ...draft, date: event.currentTarget.value })} /></label>
          <label>Type <select value={draft.task ? 'task' : 'mark'} onChange={event => setDraft({ ...draft, task: event.currentTarget.value === 'task' })}>
            <option value="mark">Mark</option><option value="task">Task</option>
          </select></label>
        </>}
        <label>Color <select value={draft.color} onChange={event => setDraft({ ...draft, color: event.currentTarget.value as CalendarEntry['color'] })}>
          {colors.map(color => <option key={color}>{color}</option>)}
        </select></label>
        <div className="dialog-actions">
          {draft.id && <button type="button" disabled={busy} onClick={() => {
            onSave(entries.filter(entry => entry.id !== draft.id));
            closeEditor();
          }}><X size={14} /> Delete</button>}
          <button type="button" onClick={closeEditor}>Cancel</button>
          <button className="primary" disabled={busy || !draft.label.trim()}>{draft.id ? 'Save changes' : 'Add entry'}</button>
        </div>
      </form>
    </ProjectDialog>}
  </section>;
}

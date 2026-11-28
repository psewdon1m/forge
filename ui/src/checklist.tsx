import { useLayoutEffect, useRef, useState } from 'react';
import { GripVertical } from 'lucide-react';
import type { ChecklistItem } from './project-api';

export const checklistType = 'forge.checklist';

export function checklistSummary(items: ChecklistItem[]) {
  return items.filter(item => item.done).length + ' of ' + items.length + ' complete';
}

type ChecklistItems = {
  items: ChecklistItem[];
  busy: boolean;
  onChange: (items: ChecklistItem[], afterSave?: () => void) => void;
};

function TaskCheckbox({ item, items, busy, onChange }: ChecklistItems & { item: ChecklistItem }) {
  return <input type="checkbox" className="checklist-checkbox nodrag nopan nokey" aria-label={item.label}
    checked={item.done} aria-disabled={busy || undefined}
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onChange={event => {
      if (busy) return;
      const done = event.currentTarget.checked;
      onChange(items.map(task => task.id === item.id ? { ...task, done } : task));
    }} />;
}

export function ChecklistPreview({ items, busy, onChange }: ChecklistItems) {
  return <>
    <span>{checklistSummary(items)}</span>
    {items.length > 0 && <ul className="checklist-preview" aria-label="Checklist preview">
      {items.map(item => <li key={item.id}>
        <TaskCheckbox item={item} items={items} busy={busy} onChange={onChange} />
        <span>{item.label}</span>
      </li>)}
    </ul>}
  </>;
}

export function Checklist({ items, busy, ready, label, onDraftChange, onAdd, onChange }: ChecklistItems & {
  ready: boolean;
  label: string;
  onDraftChange: (label: string) => void;
  onAdd: () => void;
}) {
  const taskRows = useRef(new Map<string, HTMLLIElement>());
  const restoreFocus = useRef<string | undefined>(undefined);
  const newTask = useRef<HTMLInputElement>(null);
  const focused = useRef(false);
  const dragged = useRef<string | undefined>(undefined);
  const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean }>();

  useLayoutEffect(() => {
    if (!ready || focused.current) return;
    newTask.current?.focus({ preventScroll: true });
    focused.current = true;
  }, [ready]);
  useLayoutEffect(() => {
    const task = restoreFocus.current;
    if (!ready || busy || !task) return;
    const frame = requestAnimationFrame(() => {
      taskRows.current.get(task)?.focus({ preventScroll: true });
      restoreFocus.current = undefined;
    });
    return () => cancelAnimationFrame(frame);
  }, [items, busy, ready]);

  function move(id: string, neighborId: string, after: boolean) {
    if (busy || id === neighborId) return;
    const item = items.find(candidate => candidate.id === id);
    if (!item) return;
    const moved = items.filter(candidate => candidate.id !== id);
    const destination = moved.findIndex(candidate => candidate.id === neighborId);
    if (destination < 0) return;
    moved.splice(destination + Number(after), 0, item);
    if (moved.every((candidate, index) => candidate === items[index])) return;
    onChange(moved, () => { restoreFocus.current = item.id; });
  }

  function clearDrag() {
    dragged.current = undefined;
    setDropTarget(undefined);
  }

  return <section className="checklist" aria-label="Checklist tasks">
    <span>{checklistSummary(items)}</span>
    {items.length > 0 && <ul className="project-list checklist-list">
      {items.map((item, index) => <li key={item.id} tabIndex={0} ref={node => {
        if (node) taskRows.current.set(item.id, node);
        else taskRows.current.delete(item.id);
      }} data-drop={dropTarget?.id === item.id ? (dropTarget.after ? 'after' : 'before') : undefined} onKeyDown={event => {
        if (!event.altKey) return;
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        const after = event.key === 'ArrowDown';
        const neighbor = items[index + (after ? 1 : -1)];
        if (neighbor) move(item.id, neighbor.id, after);
      }} onDragOver={event => {
        if (!dragged.current || busy) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const bounds = event.currentTarget.getBoundingClientRect();
        const after = event.clientY >= bounds.top + bounds.height / 2;
        setDropTarget(previous => previous?.id === item.id && previous.after === after ? previous : { id: item.id, after });
      }} onDragLeave={event => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDropTarget(previous => previous?.id === item.id ? undefined : previous);
      }} onDrop={event => {
        const id = dragged.current;
        if (!id || busy) return;
        event.preventDefault();
        const bounds = event.currentTarget.getBoundingClientRect();
        move(id, item.id, event.clientY >= bounds.top + bounds.height / 2);
        clearDrag();
      }}>
        <span className="checklist-grip" draggable={!busy} title="Drag to reorder" onDragStart={event => {
          dragged.current = item.id;
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', item.id);
          event.dataTransfer.setDragImage(event.currentTarget.closest('li') ?? event.currentTarget, 0, 0);
        }} onDragEnd={clearDrag}><GripVertical size={15} aria-hidden /></span>
        <div className="checklist-task">
          <label><TaskCheckbox item={item} items={items} busy={busy} onChange={onChange} />{item.label}</label>
          {item.done && <small className="checklist-completion">
            {item.completion
              ? <>Completed <time dateTime={item.completion.occurredAt}>{new Date(item.completion.occurredAt).toLocaleString()}</time> · revision {item.completion.revision}</>
              : 'Completed · time unavailable'}
          </small>}
        </div>
        <button disabled={busy} onClick={() => onChange(items.filter(task => task.id !== item.id))} aria-label={'Remove ' + item.label}>Remove</button>
      </li>)}
    </ul>}
    <form onSubmit={event => {
      event.preventDefault();
      if (label.trim() && items.length < 100 && !busy) onAdd();
    }}>
      <label>New task<input ref={newTask} value={label} maxLength={240} readOnly={busy} onChange={event => onDraftChange(event.currentTarget.value)} /></label>
      <button className="primary" disabled={busy || !label.trim() || items.length >= 100}>Add task</button>
    </form>
  </section>;
}

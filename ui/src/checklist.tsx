import { useLayoutEffect, useRef, useState } from 'react';
import { GripVertical, X } from 'lucide-react';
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

function TaskCompletion({ item }: { item: ChecklistItem }) {
  if (!item.done) return null;
  return <small className="checklist-completion">{item.completion
    ? <>Completed <time dateTime={item.completion.occurredAt}>{new Date(item.completion.occurredAt).toLocaleString()}</time> · revision {item.completion.revision}</>
    : 'Completed · time unavailable'}</small>;
}

export function ChecklistPreview(props: ChecklistItems) {
  return <Checklist {...props} preview />;
}

export function Checklist({ items, busy, ready = false, label = '', onDraftChange, onAdd, onChange, preview = false }: ChecklistItems & {
  ready?: boolean;
  label?: string;
  onDraftChange?: (label: string) => void;
  onAdd?: () => void;
  preview?: boolean;
}) {
  const taskRows = useRef(new Map<string, HTMLLIElement>());
  const restoreFocus = useRef<string | undefined>(undefined);
  const newTask = useRef<HTMLTextAreaElement>(null);
  const focused = useRef(false);
  const dragged = useRef<string | undefined>(undefined);
  const editingLabel = useRef<string | undefined>(undefined);
  const [labelEdit, setLabelEdit] = useState<string>();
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

  function finishLabel(item: ChecklistItem, value?: string) {
    if (editingLabel.current !== item.id) return;
    editingLabel.current = undefined;
    setLabelEdit(undefined);
    const label = value?.trim();
    if (label && label !== item.label && !busy) {
      onChange(items.map(task => task.id === item.id ? { ...task, label } : task));
    }
  }

  return <section className={preview ? 'checklist checklist-preview' : 'checklist'} data-preview={preview || undefined} aria-label={preview ? undefined : 'Checklist tasks'}>
    <span>{checklistSummary(items)}</span>
    {items.length > 0 && <ul className="project-list checklist-list" aria-label={preview ? 'Checklist preview' : undefined}>
      {items.map((item, index) => <li key={item.id} tabIndex={preview ? undefined : 0} ref={node => {
        if (node) taskRows.current.set(item.id, node);
        else taskRows.current.delete(item.id);
      }} data-drop={dropTarget?.id === item.id ? (dropTarget.after ? 'after' : 'before') : undefined} onKeyDown={event => {
        if (preview || !event.altKey) return;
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
        <span className="checklist-grip" draggable={!preview && !busy} title="Drag to reorder" onDragStart={event => {
          dragged.current = item.id;
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', item.id);
          event.dataTransfer.setDragImage(event.currentTarget.closest('li') ?? event.currentTarget, 0, 0);
        }} onDragEnd={clearDrag}><GripVertical size={15} aria-hidden /></span>
        <div className="checklist-task">
          <div className="checklist-label">
            <TaskCheckbox item={item} items={items} busy={busy} onChange={onChange} />
            {preview ? <span className="checklist-task-label">{item.label}</span> : labelEdit === item.id
              ? <textarea className="checklist-task-label checklist-task-edit nodrag nopan nokey" aria-label="Edit task"
                defaultValue={item.label} maxLength={240} rows={1} autoFocus
                onBlur={event => finishLabel(item, event.currentTarget.value)}
                onKeyDown={event => {
                  event.stopPropagation();
                  if (event.key !== 'Enter' && event.key !== 'Escape') return;
                  event.preventDefault();
                  finishLabel(item, event.key === 'Enter' ? event.currentTarget.value : undefined);
                  taskRows.current.get(item.id)?.focus({ preventScroll: true });
                }} />
              : <button type="button" className="checklist-task-label" title="Edit task" disabled={busy} onClick={() => {
                editingLabel.current = item.id;
                setLabelEdit(item.id);
              }}>{item.label}</button>}
          </div>
          <TaskCompletion item={item} />
        </div>
        <button className="checklist-remove" type="button" disabled={busy} title="Remove task"
          onClick={() => onChange(items.filter(task => task.id !== item.id))} aria-label={'Remove ' + item.label}><X size={13} /></button>
      </li>)}
    </ul>}
    <form inert={preview} onSubmit={event => {
      event.preventDefault();
      if (label.trim() && items.length < 100 && !busy) onAdd?.();
    }}>
      <textarea ref={newTask} className="checklist-task-label checklist-task-edit nodrag nopan nokey"
        aria-label="New task" rows={1} value={label} maxLength={240} readOnly={busy}
        onChange={event => onDraftChange?.(event.currentTarget.value.replace(/[\r\n]+/g, ' '))}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }} />
      <button className="primary" disabled={busy || !label.trim() || items.length >= 100}>Add task</button>
    </form>
  </section>;
}

import { createContext, useContext, useLayoutEffect, useRef, type CSSProperties, type ReactNode, type Ref } from 'react';
import { Handle, Position, useNodeConnections } from '@xyflow/react';
import { ListChecks } from 'lucide-react';
import { Checklist, ChecklistPreview } from './checklist';
import { dataPorts, type Port } from './data-links';
import type { ChecklistData, ChecklistItem, SpaceColor } from './project-api';

type InlineEditing = {
  active?: string;
  notes: ReadonlyMap<string, string>;
  checklists: ReadonlyMap<string, string>;
  busy: boolean;
  updateNote: (id: string, saved: string, draft: string) => void;
  updateChecklistDraft: (id: string, draft: string) => void;
  saveChecklistDraft: (id: string, data: ChecklistData) => void;
  updateChecklist: (id: string, items: ChecklistItem[], afterSave?: () => void) => void;
  finish: (id: string) => void;
  blurNote: (id: string, destination: EventTarget | null) => void;
};
export const InlineEditingContext = createContext<InlineEditing | undefined>(undefined);

function NoteBody({ id, text, ready }: { id: string; text: string; ready: boolean }) {
  const editing = useContext(InlineEditingContext);
  const displayed = editing?.notes.get(id) ?? text;
  if (editing?.active !== id) return <span data-final-line={displayed.endsWith('\n') || undefined}>{displayed}</span>;
  return <InlineNoteEditor id={id} text={text} editing={editing} ready={ready} />;
}

function InlineNoteEditor({ id, text, editing, ready }: { id: string; text: string; editing: InlineEditing; ready: boolean }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const draft = editing.notes.get(id);
  const focused = useRef(false);
  useLayoutEffect(() => {
    if (!ready || focused.current || !field.current) return;
    field.current.focus({ preventScroll: true });
    focused.current = document.activeElement === field.current;
  }, [ready]);

  return <div className="inline-note-draft nodrag nopan nowheel nokey" onClick={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()}
    onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); editing.finish(id); }
    }}>
    <textarea ref={field} aria-label="Note text" value={draft ?? text}
      readOnly={editing.busy} onChange={event => editing.updateNote(id, text, event.currentTarget.value)}
      onBlur={event => editing.blurNote(id, event.relatedTarget)} />
  </div>;
}

function ChecklistBody({ id, data, ready }: { id: string; data: ChecklistData; ready: boolean }) {
  const editing = useContext(InlineEditingContext);
  if (editing?.active !== id) return <ChecklistPreview items={data.items} busy={!editing || editing.busy}
    onChange={items => editing?.updateChecklist(id, items)} />;
  return <div className="inline-checklist nodrag nopan nowheel nokey" onClick={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()} onKeyDown={event => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        editing.finish(id);
      } else if (event.key.startsWith('Arrow') || event.code === 'Space' || event.key === 'Enter') {
        event.stopPropagation();
      }
    }}>
    <Checklist items={data.items} busy={editing.busy} ready={ready}
      label={editing.checklists.get(id) ?? ''}
      onDraftChange={draft => editing.updateChecklistDraft(id, draft)}
      onAdd={() => editing.saveChecklistDraft(id, data)}
      onChange={(items, afterSave) => editing.updateChecklist(id, items, afterSave)} />
  </div>;
}

export function outputLabel(port: Port) {
  return port.label ?? (port.id.charAt(0).toUpperCase() + port.id.slice(1));
}

export function SpacePort({ type, port, connectable, top, name }: {
  type: 'source' | 'target'; port?: Port; connectable?: boolean; top?: string; name?: string;
}) {
  const connected = useNodeConnections({ handleType: type, handleId: port?.id }).length > 0;
  const required = type === 'target' && port?.required;
  const types = port?.types.join(', ');
  const help = port?.description ?? (type === 'source'
    ? (types ? 'Provides ' + types + '. ' : '') + 'Drag to a compatible input.'
    : (types ? 'Accepts ' + types + '. ' : '') + 'Connect a compatible output here.');
  const direction = type === 'source' ? 'Output' : 'Input';
  return <Handle id={port?.id} type={type} position={type === 'source' ? Position.Right : Position.Left}
    className="space-port" isConnectable={port?.occupied ? false : connectable} style={top ? { top } : undefined}
    data-connected={connected} data-required={required || undefined} title={port?.description ?? types}
    data-help={help}
    aria-label={(name ?? (types ? direction + ' · ' + types : direction)) + (connected ? ', connected' : ', unconnected')}>
    {required && <svg className="space-port-circle" viewBox="0 0 10 10" aria-hidden="true">
      <circle cx="5" cy="5" r="3.7" />
    </svg>}
  </Handle>;
}

export function CardOutputs({ outputs, inline = false, connectable, firstInput, labeledInputs }: {
  outputs: (Port | undefined)[]; inline?: boolean; connectable?: boolean; firstInput?: Port; labeledInputs?: Port[];
}) {
  if (inline) return outputs.map(port => <InlineOutput key={port?.id} port={port} connectable={connectable} />);
  const rowCount = Math.max(outputs.length, labeledInputs?.length ?? 0);
  if (!rowCount) return null;
  return <div className="card-output-list">
    {Array.from({ length: rowCount }, (_, index) => {
      const input = labeledInputs?.[index];
      const output = outputs[index];
      const hasOutput = index < outputs.length;
      return <div className="card-output-row" key={hasOutput ? 'output-' + (output?.id ?? 'images') : 'input-' + input?.id}>
        {input && <>
          <SpacePort type="target" port={input} name={'Input · ' + outputLabel(input)} connectable={connectable} />
          <span className="card-output-label card-input-label">{outputLabel(input)}</span>
        </>}
        {index === 0 && firstInput && <SpacePort type="target" port={firstInput} connectable={connectable} />}
        {hasOutput && <>
          <span className="card-output-label">{output ? outputLabel(output) : 'Images'}</span>
          <SpacePort type="source" port={output} connectable={connectable} />
        </>}
      </div>;
    })}
  </div>;
}

function InlineOutput({ port, connectable }: { port?: Port; connectable?: boolean }) {
  return <>
    <span className="card-output-label note-output-label">{port && outputLabel(port)}</span>
    <SpacePort type="source" port={port} connectable={connectable} />
  </>;
}

export function CanvasTextCard({ id, title, text, checklist, selected, ready, cardRef, bodyRef, size, resizeHandle, noteValues, connectable, legacyHandles, textOutputOnly, hidePorts, spaceColor }: {
  id: string; title: string; text: string; checklist?: ChecklistData; selected: boolean; ready: boolean;
  cardRef?: Ref<HTMLElement>; bodyRef?: Ref<HTMLDivElement>; size?: CSSProperties; resizeHandle?: ReactNode; noteValues?: ReactNode;
  connectable?: boolean; legacyHandles?: ReactNode; textOutputOnly?: boolean; hidePorts?: boolean;
  spaceColor?: SpaceColor;
}) {
  const note = !checklist;
  const ports = dataPorts(note ? 'notes' : 'checklist');
  const outputs = textOutputOnly ? ports.outputs.filter(port => port.id === 'text') : ports.outputs;
  return <article ref={cardRef} className={'card ' + (note ? 'note-card' : 'checklist-card card-with-output-list') + (selected ? ' selected' : '')}
    style={size} aria-label={note ? title : undefined} data-space-color={spaceColor}>
    {checklist && <div className="card-head">
      <ListChecks size={14} aria-hidden />
      <strong className="card-title">{title}</strong>
    </div>}
    <div className="card-body" ref={bodyRef}>
      {checklist ? <ChecklistBody id={id} data={checklist} ready={ready} /> : <><NoteBody id={id} text={text} ready={ready} />{noteValues}</>}
    </div>
    {resizeHandle}
    {!hidePorts && <>
      <CardOutputs outputs={outputs} inline={note} connectable={connectable} />
      {ports.inputs.filter(port => !textOutputOnly || port.id !== 'tasks').map((port, index) => <SpacePort key={port.id} type="target" port={port} connectable={connectable}
        top={(index + 1) * 100 / (ports.inputs.length + 1) + '%'} />)}
    </>}
    {legacyHandles}
  </article>;
}

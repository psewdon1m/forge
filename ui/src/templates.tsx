import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { ProjectDialog, type Command } from './project-chrome';
import type { GroupTemplate, ProjectPosition, PipelineComponentId, SchemeGraph, TemplateCanvas, TemplateSnapshot } from './project-api';
import type { Notify } from './notifications';
import { GraphPreview } from './welcome';
import './templates.css';

export const modelNames: Record<PipelineComponentId, string> = {
  sam3: 'SAM 3', owlVit: 'OWL-ViT', whisper: 'Whisper', openUsd: 'OpenUSD',
  biRefNetV2: 'BiRefNet v2', parallax: 'Depth Anything V2',
};
export const templateNames = { space: 'Space', pipeline: 'Pipeline' };
const bundled = (id: PipelineComponentId) => id === 'biRefNetV2' || id === 'parallax';

type SavedGroup = { graph?: SchemeGraph; inputs: string[]; missing: PipelineComponentId[] };
type Dialog = { kind: 'save'; snapshot: TemplateSnapshot } | { kind: 'delete'; item: GroupTemplate } |
  { kind: 'connections'; result: SavedGroup };

export function useTemplates(notify: Notify) {
  const [items, setItems] = useState<GroupTemplate[]>([]);
  const [generation, setGeneration] = useState(0);
  const [dialog, setDialog] = useState<Dialog>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const api = window.forge?.project;
  useEffect(() => {
    if (!api) return;
    let active = true;
    api.listTemplates().then(reply => {
      if (active && reply.ok) setItems(reply.value);
      else if (active && !reply.ok) notify('Templates', 'failed', reply.error.message);
    }).catch(() => { if (active) notify('Templates', 'failed', 'Could not open the template library.'); });
    return () => { active = false; };
  }, [api, notify, generation]);

  async function confirm(name: string) {
    if (!dialog || !api || busy || dialog.kind === 'connections') return;
    setError(undefined);
    setBusy(true);
    const action = dialog.kind === 'save' ? 'Save as template' : 'Delete template';
    try {
      if (dialog.kind === 'save') {
        const reply = await api.saveTemplate({ ...dialog.snapshot, name });
        if (!reply.ok) throw new Error(reply.error.message);
        setItems(previous => [...previous, reply.value].sort((a, b) => a.name.localeCompare(b.name)));
      } else {
        const { id, canvas } = dialog.item;
        const reply = await api.removeTemplate({ id, canvas });
        if (!reply.ok) throw new Error(reply.error.message);
        setItems(previous => previous.filter(item => item.id !== id));
      }
      setDialog(undefined);
      notify(action, 'success');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not update the library.');
    } finally {
      setBusy(false);
    }
  }

  function commands(canvas: TemplateCanvas, insert: (id: string, graph?: SchemeGraph, point?: ProjectPosition, impulse?: ProjectPosition) => Promise<boolean>): Command[] {
    return items.filter(item => item.canvas === canvas).map(({ id, name, preview }) => ({
      key: id, label: name, icon: <GraphPreview graph={preview} label="Template fit all" />,
      dragPreview: () => <GraphPreview graph={preview} atScale />,
      help: 'Insert a separate copy of the group with its nodes, settings and internal links.',
      run: async (point, impulse) => {
        try {
          const reply = await api!.loadTemplate({ id, canvas });
          if (!reply.ok) throw new Error(reply.error.message);
          const result = reply.value;
          if (await insert(id, result.graph, point, impulse) && (result.inputs.length || result.missing.length)) {
            setDialog({ kind: 'connections', result });
          }
        } catch (error) {
          notify('Insert template', 'failed', error instanceof Error ? error.message : 'Could not insert the template.');
        }
      },
    }));
  }

  return { items, dialog, busy, error, commands, confirm, refresh: () => setGeneration(value => value + 1), close: () => {
    if (!busy) { setError(undefined); setDialog(undefined); }
  },
    save: (snapshot: TemplateSnapshot) => setDialog({ kind: 'save', snapshot }),
    remove: (item: GroupTemplate) => setDialog({ kind: 'delete', item }) };
}

export type TemplateLibrary = ReturnType<typeof useTemplates>;
export type PipelineTemplates = {
  save: (graph: SchemeGraph, inputs: string[]) => void;
  commands: (insert: (id: string, graph?: SchemeGraph, point?: ProjectPosition) => Promise<boolean>) => Command[];
};

export function TemplatesWorkspace({ library, canvas, onCanvas, onComponent }: {
  library: TemplateLibrary; canvas: TemplateCanvas; onCanvas: (canvas: TemplateCanvas) => void; onComponent: (id: PipelineComponentId) => void;
}) {
  const names = templateNames;
  const items = library.items.filter(item => item.canvas === canvas);
  return <main className="secondary templates-workspace" tabIndex={0} aria-label="Templates">
    <h1>Templates</h1>
    <div className="template-tabs" role="group" aria-label="Template library">
      {(['space', 'pipeline'] as const).map(key => <button key={key} type="button" data-help="Show the templates available on this canvas." aria-pressed={key === canvas}
        onClick={() => onCanvas(key)}>{names[key]}</button>)}
    </div>
    {items.length === 0 ? <p>Right-click a group in {names[canvas]} and choose Save as template.</p> :
      <section className="template-cards" aria-label={names[canvas] + ' templates'}>
        {items.map(item => <article key={item.id}>
          <GraphPreview graph={item.preview} label="Template fit all" />
          <header><strong>{item.name}</strong>
            <button type="button" aria-label={'Delete ' + item.name} data-help="Remove this template from your library."
              onClick={() => library.remove(item)}><Trash2 size={15} /></button>
          </header>
          <small>{item.preview.nodes.length} nodes{item.files > 0 && ' · ' + item.files + ' files'}</small>
          {item.components.length > 0 && <div className="template-models">{item.components.map(id =>
            bundled(id) ? <small key={id}>{modelNames[id]} · Built in</small>
              : <button type="button" key={id} data-help="Open this required component in Settings." onClick={() => onComponent(id)}>{modelNames[id]}</button>)}</div>}
          {item.inputs.length > 0 && <small>Reconnect {item.inputs.length} external ports</small>}
        </article>)}
      </section>}
  </main>;
}

export function TemplateDialog({ library, onComponent }: {
  library: TemplateLibrary; onComponent: (id: PipelineComponentId) => void;
}) {
  const { dialog, close, confirm, busy } = library;
  if (!dialog) return null;
  if (dialog.kind === 'connections') {
    const { inputs, missing } = dialog.result;
    return <ProjectDialog className="template-dialog" title="Template inserted" onClose={close}>
      {inputs.length > 0 && <><p>Reconnect these ports</p><ul>{inputs.map((value, index) => <li key={index}>{value}</li>)}</ul></>}
      {missing.length > 0 && <><p>These operations need additional components.</p>
        <div className="template-models">{missing.map(id => bundled(id)
          ? <p key={id}>{modelNames[id]} is built in. Repair the Forge installation to restore it.</p>
          : <button type="button" key={id} onClick={() => {
          close();
          onComponent(id);
        }}>{modelNames[id]} · Settings</button>)}</div></>}
      <div className="dialog-actions"><button type="button" className="primary" onClick={close}>Done</button></div>
    </ProjectDialog>;
  }
  const names = templateNames;
  const saving = dialog.kind === 'save';
  const title = saving ? 'Save as template' : 'Delete template';
  const description = saving ? 'Save a copy of this group and its files in your ' + names[dialog.snapshot.canvas] + ' library.'
    : 'Remove “' + dialog.item.name + '” from your library? Groups already inserted in projects will stay.';
  return <ProjectDialog className="template-dialog" title={title} description={description} onClose={close}>
    <form onSubmit={event => {
      event.preventDefault();
      const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
      if (!saving || name) void confirm(name);
    }}>
      {saving && <label>Template name<input autoFocus required maxLength={240} pattern=".*\S.*" name="name" disabled={busy}
        defaultValue={dialog.snapshot.graph.groups?.[0]?.label || names[dialog.snapshot.canvas] + ' group'} /></label>}
      {library.error && <p role="alert">{library.error}</p>}
      <div className="dialog-actions"><button type="button" disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" className="primary" disabled={busy}>{saving ? 'Save' : 'Delete'}</button></div>
    </form>
  </ProjectDialog>;
}

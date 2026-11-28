import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { Frame, ImagePlus, Play, Save, Square, Trash2, Type } from 'lucide-react';
import type { AssetRef } from './project-api';
import type { WorkflowConfig, WorkflowStatus } from './workflow-controls';

type Item = { id: string; kind: 'image' | 'text' | 'rectangle'; x: number; y: number; width: number; height: number; fill: string; text: string; source?: string };
type FrameModel = { id: string; name: string; width: number; height: number; fill: string; items: Item[] };
type Source = { id: string; asset: AssetRef };
function newFrame(): FrameModel {
  return { id: crypto.randomUUID(), name: 'Frame', width: 1920, height: 1080, fill: '#ffffff', items: [] };
}

function readCanvas(value: WorkflowConfig): FrameModel[] {
  try {
    const frames = JSON.parse(String(value.canvas ?? '[]')) as FrameModel[];
    return Array.isArray(frames) && frames.length ? frames : [newFrame()];
  } catch { return [newFrame()]; }
}

export function LayoutPlain({ projectId, config, sources, busy, status, onSave, onRun, onDirty }: {
  projectId: string; config: WorkflowConfig; sources: Source[]; busy: boolean; status?: WorkflowStatus;
  onSave: (settings: WorkflowConfig) => Promise<boolean>; onRun: () => void; onDirty: (dirty: boolean) => void;
}) {
  const [frames, setFrames] = useState(() => readCanvas(config));
  const [active, setActive] = useState(0);
  const [selected, setSelected] = useState<string>();
  const [source, setSource] = useState('');
  const [previews, setPreviews] = useState(new Map<string, string>());
  const [dirty, setDirty] = useState(false);
  const drawing = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: string; pointer: number; start: DOMPoint; x: number; y: number } | undefined>(undefined);
  const frame = frames[active] ?? frames[0];
  const item = frame.items.find(item => item.id === selected);
  const key = JSON.stringify(sources);
  useEffect(() => {
    let live = true;
    const lookup = new Map<string, string>();
    for (const { id, asset } of JSON.parse(key) as Source[]) {
      void window.forge?.project.previewAsset({ projectId, nodeId: id, versionId: asset.versionId }).then(reply => {
        if (!live || !reply.ok || reply.value.kind !== 'image') return;
        lookup.set(id, reply.value.src);
        setPreviews(new Map(lookup));
      });
    }
    return () => { live = false; };
  }, [key, projectId]);
  useEffect(() => { onDirty(dirty); return () => onDirty(false); }, [dirty, onDirty]);

  function updateFrame(change: (frame: FrameModel) => FrameModel) {
    setFrames(current => current.map((value, index) => index === active ? change(value) : value));
    setDirty(true);
  }
  function updateItem(id: string, settings: Partial<Item>) {
    updateFrame(value => ({ ...value, items: value.items.map(item => item.id === id ? { ...item, ...settings } : item) }));
  }
  function add(kind: Item['kind']) {
    if (frame.items.length >= 100 || (kind === 'image' && !source)) return;
    const id = crypto.randomUUID();
    updateFrame(value => ({ ...value, items: [...value.items, { id, kind, x: value.width * .2, y: value.height * .2,
      width: value.width * .35, height: value.height * .35, fill: kind === 'text' ? '#151515' : '#d9e2e5',
      text: 'Text', source: kind === 'image' ? source : undefined }] }));
    setSelected(id);
  }
  function local(event: PointerEvent) {
    const matrix = drawing.current?.getScreenCTM();
    return matrix && new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
  }
  async function save() {
    if (await onSave({ ...config, canvas: JSON.stringify(frames) })) setDirty(false);
  }
  const locked = busy || status?.state === 'running';
  return <section className="layout-plain" aria-label="Layout">
    <aside aria-label="Frames">
      {frames.map((value, index) => <button key={value.id} type="button" aria-pressed={index === active}
        onClick={() => { setActive(index); setSelected(undefined); }}>{value.name}</button>)}
      <button type="button" disabled={locked || frames.length >= 20} onClick={() => {
        setFrames([...frames, { ...newFrame(), name: 'Frame ' + (frames.length + 1) }]);
        setActive(frames.length); setSelected(undefined); setDirty(true);
      }}><Frame size={14} /> Add frame</button>
    </aside>
    <div className="layout-stage">
      <div className="layout-tools">
        <button type="button" disabled={locked} onClick={() => add('text')}><Type size={14} /> Text</button>
        <button type="button" disabled={locked} onClick={() => add('rectangle')}><Square size={14} /> Rectangle</button>
        <select aria-label="Linked image" value={source} onChange={event => setSource(event.currentTarget.value)}>
          <option value="">Linked image</option>{sources.map(source => <option value={source.id} key={source.id}>{source.asset.name}</option>)}
        </select>
        <button type="button" disabled={locked || !source} onClick={() => add('image')}><ImagePlus size={14} /> Image</button>
      </div>
      <div className="layout-frame-view">
        <svg ref={drawing} viewBox={`0 0 ${frame.width} ${frame.height}`} role="img" aria-label={frame.name}
          onPointerDown={event => { if (event.target === event.currentTarget) setSelected(undefined); }}
          onPointerMove={event => {
            const gesture = drag.current;
            if (gesture?.pointer !== event.pointerId) return;
            const point = local(event);
            if (point) updateItem(gesture.id, { x: Math.round(gesture.x + point.x - gesture.start.x), y: Math.round(gesture.y + point.y - gesture.start.y) });
          }} onLostPointerCapture={() => { drag.current = undefined; }}>
          <rect width={frame.width} height={frame.height} fill={frame.fill} style={{ pointerEvents: 'none' }} />
          {frame.items.map(item => <g key={item.id} onPointerDown={event => {
            if (locked || event.button !== 0) return;
            const start = local(event);
            if (!start) return;
            setSelected(item.id);
            drag.current = { id: item.id, pointer: event.pointerId, start, x: item.x, y: item.y };
            drawing.current?.setPointerCapture(event.pointerId);
          }}>
            {item.kind === 'image' && previews.has(item.source ?? '') ? <image href={previews.get(item.source ?? '')} {...bounds(item)} />
              : item.kind === 'text' ? <><rect {...bounds(item)} fill="transparent" /><text x={item.x} y={item.y + Math.max(12, item.height * .18)}
                fontSize={Math.max(12, item.height * .18)} fill={item.fill}>{item.text}</text></>
              : <rect {...bounds(item)} fill={item.fill} />}
            {item.id === selected && <rect {...bounds(item)} fill="none" stroke="#227c58" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
          </g>)}
        </svg>
      </div>
    </div>
    <aside aria-label="Frame properties"><fieldset disabled={locked}>
      <label>Frame name<input value={frame.name} maxLength={100} onChange={event => { const name = event.currentTarget.value; updateFrame(frame => ({ ...frame, name })); }} /></label>
      {(['width', 'height'] as const).map(field => <label key={field}>Frame {field}<input type="number" min={1} max={8192} value={frame[field]} onChange={event => {
        const number = event.currentTarget.valueAsNumber;
        if (Number.isFinite(number)) updateFrame(frame => ({ ...frame, [field]: Math.max(1, Math.min(8192, number)) }));
      }} /></label>)}
      <label>Frame color <input type="color" value={frame.fill} onChange={event => { const fill = event.currentTarget.value; updateFrame(frame => ({ ...frame, fill })); }} /></label>
      {item && <div className="layout-item-fields">
        {(['x', 'y', 'width', 'height'] as const).map(field => <label key={field}>{field}<input type="number" value={item[field]} onChange={event => {
          const number = event.currentTarget.valueAsNumber;
          if (Number.isFinite(number)) updateItem(item.id, { [field]: (field === 'width' || field === 'height') ? Math.max(1, Math.min(8192, number)) : number });
        }} /></label>)}
        {item.kind === 'text' && <label>Text<input value={item.text} maxLength={240} onChange={event => updateItem(item.id, { text: event.currentTarget.value })} /></label>}
        {item.kind !== 'image' && <label>Color<input type="color" value={item.fill} onChange={event => updateItem(item.id, { fill: event.currentTarget.value })} /></label>}
        <button type="button" onClick={() => { updateFrame(frame => ({ ...frame, items: frame.items.filter(value => value.id !== item.id) })); setSelected(undefined); }}><Trash2 size={14} /> Remove layer</button>
      </div>}
      <button type="button" disabled={!dirty} onClick={() => void save()}><Save size={14} /> Save layout</button>
      <button type="button" disabled={dirty} onClick={onRun}><Play size={14} /> Render frames</button>
      {status && <output className="workflow-status" data-state={status.state}>{status.detail ?? status.state}</output>}
    </fieldset></aside>
  </section>;
}

function bounds({ x, y, width, height }: Item) { return { x, y, width, height }; }

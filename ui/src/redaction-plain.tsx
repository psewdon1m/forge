import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { RedactionInput, RedactionPreview, RedactionRegion } from './project-api';
import type { WorkflowStatus } from './workflow-controls';
import './redaction-plain.css';

type Point = { x: number; y: number };
type Mode = 'edit' | 'final' | 'difference';
type Rotation = 0 | 90 | 180 | 270;

const pngSource = (preview: RedactionPreview) => `data:image/png;base64,${preview.png}`;

export function RedactionPlain({ projectId, targetId, inputRevision, status, disabled, onApprovalChanged, onRun }: {
  projectId: string;
  targetId: string;
  inputRevision: string;
  status?: WorkflowStatus;
  disabled: boolean;
  onApprovalChanged: () => void;
  onRun: () => void;
}) {
  const [inputs, setInputs] = useState<{ revision: string; files: RedactionInput[]; unavailable: number }>();
  const [picked, setPicked] = useState<string>();
  const [failure, setFailure] = useState('');
  const [outdated, setOutdated] = useState<string[]>([]);
  const api = window.forge?.project;
  useEffect(() => {
    if (!api) return;
    let current = true;
    setFailure('');
    api.redactionInputs({ projectId, targetId }).then(reply => {
      if (!current) return;
      if (reply.ok) setInputs({ revision: inputRevision, ...reply.value });
      else setFailure(reply.error.message);
    }).catch(() => { if (current) setFailure('Could not read the connected files.'); });
    return () => { current = false; };
  }, [api, projectId, targetId, inputRevision]);

  if (failure) return <p role="alert">{failure}</p>;
  if (!api || !inputs || inputs.revision !== inputRevision) return <p role="status">Reading connected files…</p>;
  const { files, unavailable } = inputs;
  const file = files.find(input => input.sourceVersion === picked) ?? files[0];
  const allApproved = files.length > 0 && !unavailable && files.every(input =>
    input.supported && input.regions !== null && !outdated.includes(input.sourceVersion));
  return <section className="redaction-plain" aria-label="Content Redaction review">
    <aside className="redaction-sources" aria-label="Source images">
      {files.map((input, index) => <button key={input.sourceVersion} type="button" disabled={disabled}
        aria-pressed={file?.sourceVersion === input.sourceVersion} onClick={() => setPicked(input.sourceVersion)}>
        <strong>Source {index + 1}{input.format ? ` · ${input.format.toUpperCase()}` : ''}</strong>
        <span>{!input.supported ? 'Unsupported' : outdated.includes(input.sourceVersion) ? 'Outdated'
          : input.regions === null ? 'Needs review' : 'Approved'}</span>
      </button>)}
      {unavailable > 0 && <p role="alert">{unavailable} connected files are unavailable.</p>}
      {!files.length && <p>Connect a static PNG or JPEG to review it.</p>}
      <button type="button" disabled={disabled || !allApproved} onClick={onRun}>Run verified redaction</button>
      {status?.state === 'running' && <progress aria-label="Verifying redaction" max={1} value={status.redaction?.fraction} />}
      {status?.detail && <p role={status.state === 'error' ? 'alert' : 'status'}>{status.detail}</p>}
    </aside>
    {file && (file.supported ? <RedactionReview key={`${inputRevision}:${file.sourceVersion}`} input={file}
      projectId={projectId} targetId={targetId} disabled={disabled}
      onOutdated={setOutdated} onApproval={regions => {
        setOutdated(previous => previous.filter(version => version !== file.sourceVersion));
        setInputs(previous => previous && ({ ...previous,
          files: previous.files.map(value => value.sourceVersion === file.sourceVersion ? { ...value, regions } : value),
        }));
        onApprovalChanged();
      }} /> : <p role="status">This format requires another rendering profile before it can be reviewed.</p>)}
  </section>;
}

function RedactionReview({ input, projectId, targetId, disabled, onOutdated, onApproval }: {
  input: RedactionInput;
  projectId: string;
  targetId: string;
  disabled: boolean;
  onOutdated: (update: (versions: string[]) => string[]) => void;
  onApproval: (regions: RedactionRegion[] | null) => void;
}) {
  const api = window.forge!.project;
  const { sourceVersion } = input;
  const [original, setOriginal] = useState<RedactionPreview>();
  const [final, setFinal] = useState<RedactionPreview>();
  const [loaded, setLoaded] = useState('');
  const [previewVersion, setPreviewVersion] = useState(0);
  const [regions, setRegions] = useState(input.regions ?? []);
  const [mode, setMode] = useState<Mode>('edit');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState<Rotation>(0);
  const [grid, setGrid] = useState(false);
  const [fit, setFit] = useState(1);
  const [dragRegion, setDragRegion] = useState<RedactionRegion>();
  const anchor = useRef<{ point: Point; pointerId: number }>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLDivElement>(null);
  const active = useRef(false);

  useEffect(() => {
    active.current = true;
    let current = true;
    api.redactionPreview({ projectId, targetId, sourceVersion, regions: [] }).then(reply => {
      if (!current) return;
      if (reply.ok) {
        setOriginal(reply.value);
        if (reply.value.approvalOutdated) onOutdated(current => [...new Set([...current, sourceVersion])]);
      }
      else setFailure(reply.error.message);
    }).catch(() => { if (current) setFailure('Could not render the source.'); });
    return () => { current = false; active.current = false; };
  }, [api, projectId, targetId, sourceVersion, onOutdated]);

  useEffect(() => {
    if (!viewport.current || !original) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      const turned = rotation % 180 !== 0;
      setFit(Math.max(0.01, Math.min(1, width / (turned ? original.height : original.width), height / (turned ? original.width : original.height))));
    });
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, [original, rotation]);

  async function review(nextMode: 'final' | 'difference') {
    setBusy(true);
    setFailure('');
    try {
      const reply = await api.redactionPreview({ projectId, targetId, sourceVersion, regions });
      if (!active.current) return;
      if (!reply.ok) { setFailure(reply.error.message); return; }
      if (reply.value.approvalOutdated) onOutdated(current => [...new Set([...current, sourceVersion])]);
      setLoaded('');
      setPreviewVersion(value => value + 1);
      setFinal(reply.value);
      setMode(nextMode);
    } catch { if (active.current) setFailure('Could not render the final preview.'); }
    finally { if (active.current) setBusy(false); }
  }

  async function changeApproval(approve: boolean) {
    if (approve && (!final || final.approvalToken !== loaded || mode !== 'final')) return;
    setBusy(true);
    setFailure('');
    const request = { projectId, targetId, sourceVersion };
    try {
      const reply = approve && final ? await api.redactionApprove({ ...request, regions, approvalToken: final.approvalToken })
        : await api.redactionRevoke(request);
      if (!active.current) return;
      if (!reply.ok) { setFailure(reply.error.message); return; }
      onApproval(approve ? regions : null);
      if (!approve) setMode('edit');
    } catch { if (active.current) setFailure('Could not save the review.'); }
    finally { if (active.current) setBusy(false); }
  }

  function pixel(event: PointerEvent): Point | undefined {
    if (!original || !image.current) return;
    const bounds = image.current.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const a = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
    const b = Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height));
    const [x, y] = rotation === 90 ? [b, 1 - a] : rotation === 180 ? [1 - a, 1 - b] : rotation === 270 ? [1 - b, a] : [a, b];
    return { x: x * original.width, y: y * original.height };
  }

  function selection(event: PointerEvent) {
    const to = pixel(event);
    const from = anchor.current?.point;
    if (!to || !from || !original || anchor.current?.pointerId !== event.pointerId ||
        (Math.abs(to.x - from.x) < 0.001 && Math.abs(to.y - from.y) < 0.001)) return;
    const region = {
      x0: Math.floor(Math.min(from.x, to.x)), x1: Math.ceil(Math.max(from.x, to.x)),
      y0: Math.floor(Math.min(from.y, to.y)), y1: Math.ceil(Math.max(from.y, to.y)),
    };
    if (region.x1 > region.x0 && region.y1 > region.y0) return region;
  }

  const canEdit = mode === 'edit' && !busy && !disabled && input.regions === null;
  const width = (original?.width ?? 0) * fit * zoom;
  const height = (original?.height ?? 0) * fit * zoom;
  const turned = rotation % 180 !== 0;
  const transform = rotation === 90 ? `translateX(${height}px) rotate(90deg)`
    : rotation === 180 ? `translate(${width}px, ${height}px) rotate(180deg)`
    : rotation === 270 ? `translateY(${width}px) rotate(270deg)` : undefined;
  return <>
    <div className="redaction-center">
      <div className="redaction-tools" aria-label="Review display">
        <button type="button" disabled={!original || busy} aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>Edit selection</button>
        <button type="button" disabled={!original || busy || disabled} aria-pressed={mode === 'final'} onClick={() => void review('final')}>Preview final</button>
        <button type="button" disabled={!original || busy || disabled} aria-pressed={mode === 'difference'} onClick={() => void review('difference')}>Difference (private)</button>
        <button type="button" onClick={() => setZoom(value => Math.max(0.5, value / 1.25))} aria-label="Zoom out">−</button>
        <button type="button" onClick={() => setZoom(value => Math.min(8, value * 1.25))} aria-label="Zoom in">+</button>
        <button type="button" onClick={() => setRotation(value => ((value + 90) % 360) as Rotation)}>Rotate view</button>
        <button type="button" aria-pressed={grid} onClick={() => setGrid(value => !value)}>Grid</button>
      </div>
      <div className="redaction-viewport" ref={viewport}>
        {original && <div className="redaction-stage" style={{ width: turned ? height : width, height: turned ? width : height }}>
          <div className={'redaction-image' + (canEdit ? ' editable' : '')} ref={image} style={{ width, height, transform }}
            data-testid="redaction-canvas"
            onPointerDown={event => {
              if (!canEdit || anchor.current || !event.isPrimary || event.button !== 0 || regions.length >= 256) return;
              const point = pixel(event);
              if (!point) return;
              anchor.current = { point, pointerId: event.pointerId };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={event => { if (anchor.current?.pointerId === event.pointerId) setDragRegion(selection(event)); }}
            onPointerCancel={event => { if (anchor.current?.pointerId === event.pointerId) { anchor.current = null; setDragRegion(undefined); } }}
            onPointerUp={event => {
              if (anchor.current?.pointerId !== event.pointerId) return;
              const region = selection(event);
              anchor.current = null;
              setDragRegion(undefined);
              if (region && canEdit) setRegions(items => [...items, region]);
            }}>
            {(mode !== 'final' || !final) && <img alt="Canonical source preview" src={pngSource(original)} draggable={false} />}
            {mode !== 'edit' && final && <img key={mode + previewVersion} alt="Final redaction preview" src={pngSource(final)} draggable={false}
              className={mode === 'difference' ? 'redaction-difference' : undefined} onLoad={() => setLoaded(final.approvalToken)} />}
            {mode === 'edit' && [...regions, ...(dragRegion ? [dragRegion] : [])].map((region, index) => <div key={index} className="redaction-region"
              style={{ left: region.x0 / original.width * 100 + '%', top: region.y0 / original.height * 100 + '%',
                width: (region.x1 - region.x0) / original.width * 100 + '%', height: (region.y1 - region.y0) / original.height * 100 + '%' }} />)}
            {grid && mode === 'edit' && <div className="redaction-grid" />}
          </div>
        </div>}
      </div>
      {busy && <p role="status">Updating review…</p>}
      {failure && <p role="alert">{failure}</p>}
    </div>
    <aside className="redaction-masks" aria-label="Masks and approval">
      <h3>{regions.length} {regions.length === 1 ? 'mask' : 'masks'}</h3>
      {input.regions === null && <p>Draw rectangles over the entire sensitive area. Review surrounding pixels, including blur, reflections and partially visible text or codes.</p>}
      {regions.length > 0 && <ol>{regions.map((region, index) => <li key={index}>
        <span>{region.x1 - region.x0} × {region.y1 - region.y0} px</span>
        {input.regions === null && <button type="button" disabled={!canEdit} aria-label={`Remove mask ${index + 1}`}
          onClick={() => setRegions(items => items.filter((_, i) => i !== index))}>Remove</button>}
      </li>)}</ol>}
      {input.regions === null ? <button type="button" onClick={() => void changeApproval(true)}
        disabled={disabled || busy || mode !== 'final' || !final || loaded !== final.approvalToken}>Approve final preview</button>
        : <button type="button" disabled={disabled || busy} onClick={() => void changeApproval(false)}>Reopen approval</button>}
    </aside>
  </>;
}

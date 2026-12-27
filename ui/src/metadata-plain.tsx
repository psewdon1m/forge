import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AudioLines, Database, FileText, Film, Image as ImageIcon } from 'lucide-react';
import { imageFormat } from './data-links';
import { vectorFormat } from './vector-preview';
import { fileThumbnail, type FileThumbnail } from './file-thumbnail';
import { formatBytes } from './byte-size';
import { ImportedOrigin, RawMetadata } from './metadata-evidence';
import { ForensicEvidence } from './metadata-forensic';
import { IntelligenceEvidence } from './metadata-intelligence';
import { StructureEvidence } from './metadata-structure';
import { MetadataAutoCoverage, MetadataPassStatus, useAutoStatus } from './metadata-coverage';
import { PrivatePathValue } from './metadata-private-value';
import type { AnalysisTarget, ExifLocation, MetadataArchiveEntry, MetadataAutoPass, MetadataCollection, MetadataDistribution, MetadataField, MetadataFile, MetadataSummary } from './project-api';

type ResultSelection = AnalysisTarget & { resultId: string };
const pageSize = 24;

function LocationField({ projectId, targetId, resultId, versionId }: ResultSelection & { versionId: string }) {
  const [location, setLocation] = useState<ExifLocation>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');

  async function toggle() {
    if (location) {
      setLocation(undefined);
      return;
    }
    const api = window.forge?.project;
    if (!api || pending) return;
    setPending(true);
    setMessage('');
    try {
      const reply = await api.metadataLocation({ projectId, targetId, resultId, versionId });
      if (!reply.ok) setMessage(reply.error.message);
      else if (reply.value) setLocation(reply.value);
      else setMessage('No EXIF location is available.');
    } catch {
      setMessage('Forge Core could not read the EXIF location.');
    } finally {
      setPending(false);
    }
  }

  return <section aria-label="EXIF location">
    <button aria-expanded={!!location} disabled={pending} onClick={() => void toggle()}>
      {location ? 'Hide EXIF location' : pending ? 'Reading EXIF location…' : 'Show EXIF location'}
    </button>
    {message && <p role="status">{message}</p>}
    {location && <dl className="analysis-provenance">
      <dt>Latitude</dt><dd>{location.latitude.toFixed(6)}°</dd>
      <dt>Longitude</dt><dd>{location.longitude.toFixed(6)}°</dd>
      {location.altitude !== undefined && <><dt>Altitude</dt><dd>{location.altitude.toLocaleString()} m</dd></>}
      {location.direction !== undefined && <><dt>Camera direction</dt><dd>{location.direction.toLocaleString()}° {location.directionReference}</dd></>}
    </dl>}
  </section>;
}

const originLabels = { embedded: 'Embedded', filesystem: 'Filesystem', derived: 'Derived' };

function dimensionsOf(file: MetadataFile) {
  return file.inspection?.dimensions ?? (file.image ? [file.image.width, file.image.height] as const : undefined);
}

function formatOf(file: MetadataFile) {
  return file.inspection?.format ?? file.asset.format?.toUpperCase() ?? 'Unknown';
}


function MetadataHero({ file, selection, compact, count }: { file: MetadataFile; selection: ResultSelection; compact?: boolean; count?: number }) {
  const [preview, setPreview] = useState<FileThumbnail>();
  const { projectId, targetId, resultId } = selection;
  const { versionId, format } = file.asset;
  const visual = (format && (imageFormat(format) || vectorFormat(format))) || file.inspection?.mime.startsWith('video/');
  useEffect(() => {
    setPreview(undefined);
    if (compact && !visual) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const reply = await window.forge?.project.metadataPreview({ projectId, targetId, resultId, versionId });
        if (controller.signal.aborted || !reply?.ok || !reply.value) return;
        const thumbnail = await fileThumbnail(reply.value, controller.signal);
        if (!controller.signal.aborted) setPreview(thumbnail);
      } catch {
        // The inspector can still display properties when a thumbnail is unavailable.
      }
    }, compact ? 0 : 120);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [compact, projectId, resultId, targetId, versionId, visual]);

  const dimensions = dimensionsOf(file);
  const ratio = file.inspection?.fields.find(field => field.label === 'Aspect ratio')?.value;
  const application = file.inspection?.fields.find(field => field.label === 'Created with')?.value;
  const MediaIcon = file.inspection?.mime.startsWith('video/') ? Film : file.inspection?.mime.startsWith('audio/') ? AudioLines : FileText;
  const suffix = file.asset.name.match(/\.([a-z0-9]{1,8})$/i)?.[1];
  return <div className={'metadata-hero' + (compact ? ' metadata-hero-compact' : '')} aria-label="Metadata hero">
    <div className="metadata-hero-media">
      {preview?.kind === 'image' ? <img src={preview.src} alt={compact ? '' : preview.label} draggable={false} onError={() => setPreview(undefined)} /> :
        preview?.kind === 'text' ? <pre className="metadata-thumbnail-text" aria-label="File contents preview">{preview.text}</pre> :
        preview?.kind === 'table' ? <div className="metadata-thumbnail-table"><table aria-label="Table contents preview"><tbody>
          {preview.rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column}>{cell}</td>)}</tr>)}
        </tbody></table></div> :
        <MediaIcon size={compact ? 20 : 30} aria-hidden />}
    </div>
    <div className="metadata-hero-body">
      <strong className="metadata-hero-name" title={file.asset.name}>{file.asset.name}</strong>
      <span className="metadata-hero-format">{formatOf(file)}</span>
      {!compact && application && <span className="metadata-creator">Created with <b>{application}</b></span>}
      <strong className="metadata-hero-size">{formatBytes(file.asset.bytes)}</strong>
      {dimensions && <span>{dimensions[0]} × {dimensions[1]} px</span>}
      {(suffix || ratio) && <div className="metadata-hero-tags">
        {suffix && <span>{suffix.toUpperCase()}</span>}
        {ratio && <span>{ratio}</span>}
      </div>}
      {count && count > 1 ? <span className="metadata-hero-count">{count.toLocaleString()} files</span> : null}
    </div>
  </div>;
}

export function MetadataCardPreview({ projectId, targetId, active, result }: AnalysisTarget & {
  active: boolean; result?: LiveResult;
}) {
  const summary = result?.pending || result?.error ? undefined : result?.summary;
  const resultId = summary?.itemCount ? summary.id : undefined;
  const [representative, setRepresentative] = useState<{ resultId: string; file?: MetadataFile }>();
  useEffect(() => {
    if (!active || !resultId || representative?.resultId === resultId) return;
    const api = window.forge?.project;
    if (!api) return;
    let current = true;
    void api.metadataFiles({ projectId, targetId, resultId, offset: 0, limit: 1 }).then(rows => {
      if (current && rows.ok) setRepresentative({ resultId, file: rows.value.files[0] });
    }).catch(() => {});
    return () => { current = false; };
  }, [active, projectId, targetId, resultId, representative?.resultId]);

  const file = representative?.resultId === resultId ? representative?.file : undefined;
  if (!file || !summary) return <div className="card-preview">
    {result?.pending ? 'Updating metadata…' : result?.error || result?.empty ? 'Source unavailable' :
      summary?.itemCount === 0 ? 'No files in source' : 'File inspector'}
  </div>;
  return <div className="metadata-card-preview">
    <MetadataHero key={summary.id + file.asset.versionId} file={file}
      selection={{ projectId, targetId, resultId: summary.id }} compact count={summary.itemCount} />
  </div>;
}

function generalFields(file: MetadataFile): MetadataField[] {
  const { asset, image, inspection } = file;
  const data: MetadataField[] = [
    { group: 'General', origin: 'filesystem', label: 'Name', value: asset.name },
    { group: 'General', origin: 'derived', label: 'Format', value: formatOf(file) },
    { group: 'General', origin: 'filesystem', label: 'Size', value: formatBytes(asset.bytes) },
  ];
  if (inspection) data.push({ group: 'General', origin: 'derived', label: 'MIME type', value: inspection.mime });
  if (asset.sha256) data.push({ group: 'General', origin: 'derived', label: 'File SHA-256', value: asset.sha256 });
  if (image) {
    data.push({ group: 'General', origin: 'embedded', label: 'EXIF', value: { absent: 'None found', available: 'Available', unreadable: 'Unreadable' }[image.exif] });
    if (!inspection) data.push(
      { group: 'General', origin: 'embedded', label: 'Dimensions', value: image.width + ' × ' + image.height + ' px' },
      ...image.fields.map(field => ({ ...field, group: 'Camera', origin: 'embedded' as const })),
    );
  }
  return [...data, ...(inspection?.fields ?? []).filter(field => field.origin !== 'filesystem').map(field => field.label.endsWith(' bytes') && /^\d+$/.test(field.value)
    ? { ...field, label: field.label.replace(/ bytes$/, ' size'), value: formatBytes(BigInt(field.value)) }
    : field)];
}

function EmbeddedImage({ projectId, targetId, resultId, versionId, label }: ResultSelection & { versionId: string; label: string }) {
  const [src, setSrc] = useState<string>();
  const [status, setStatus] = useState('Loading embedded image…');
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const result = await window.forge?.project.metadataPreview({ projectId, targetId, resultId, versionId, embedded: true });
        if (controller.signal.aborted) return;
        if (result?.ok && result.value?.kind === 'image') setSrc(result.value.src);
        else setStatus('Embedded image could not be displayed.');
      } catch {
        if (!controller.signal.aborted) setStatus('Embedded image could not be displayed.');
      }
    })();
    return () => controller.abort();
  }, [projectId, resultId, targetId, versionId]);
  return <figure className="metadata-embedded">
    {src ? <img src={src} alt={label} draggable={false} /> : <p role="status">{status}</p>}
    <figcaption>{label}</figcaption>
  </figure>;
}

function ArchiveContents({ entries, total }: { entries: MetadataArchiveEntry[]; total: number }) {
  const [limit, setLimit] = useState(50);
  return <section className="metadata-archive" aria-label="Archive contents">
    <h3>Archive contents</h3>
    <table>
      <thead><tr><th scope="col">Path</th><th scope="col">Size</th><th scope="col">Compressed size</th><th scope="col">Encrypted</th></tr></thead>
      <tbody>{entries.slice(0, limit).map((entry, index) => <tr key={index}>
        <td><PrivatePathValue value={entry.name} /></td>
        <td>{entry.bytes === null ? '—' : formatBytes(entry.bytes)}</td>
        <td>{entry.packedBytes === null ? '—' : formatBytes(entry.packedBytes)}</td>
        <td>{entry.encrypted ? 'Yes' : 'No'}</td>
      </tr>)}</tbody>
    </table>
    {entries.length > limit && <button type="button" onClick={() => setLimit(current => current + 50)}>Show more entries</button>}
    {total > entries.length && <p>{entries.length.toLocaleString()} of {total.toLocaleString()} entries listed.</p>}
  </section>;
}

const metadataGroupHelp: Record<string, string> = {
  'Raw tags': 'Read original values from local metadata extractors for the selected version.',
  Origin: 'Show the original file dates, sidecars and Windows download-zone information recorded by Forge.',
  Structure: 'Inspect the format’s internal blocks, streams or parts.',
  'Embedded assets': 'Browse and export supported resources inside the selected file.',
  Coverage: 'Check which readers completed, reached a limit, or could not analyze this format.',
  'Privacy Risks': 'Review observed risks and the steps available before sharing.',
  Forensic: 'Verify the selected version and inspect forensic findings, C2PA and recoverable resources.',
  Intelligence: 'Analyze text, objects and supported media tracks locally.',
};

const metadataGroupPass: Partial<Record<string, MetadataAutoPass>> = {
  General: 'basic', 'Raw tags': 'rawTags', Structure: 'structure', 'Embedded assets': 'embeddedAssets',
  Origin: 'origin', Forensic: 'forensic', Intelligence: 'intelligence',
};

function FileFields({ file, selection, canReveal, collection, group, setGroup, dataControl }: {
  file: MetadataFile; selection: ResultSelection; canReveal: boolean; collection?: MetadataCollection; dataControl: ReactNode;
  group: string; setGroup: (name: string) => void;
}) {
  const fields = generalFields(file);
  const [focusedTag, setFocusedTag] = useState<{ key: string; tag: string }>();
  const groups = [...new Set(fields.map(field => field.group))];
  if (collection) groups.push('Collection');
  if (canReveal) groups.push('Raw tags', 'Structure', 'Embedded assets', 'Coverage', 'Origin', 'Forensic', 'Intelligence', 'Privacy Risks');
  const active = groups.includes(group) ? group : 'General';
  const captureDate = fields.find(field => field.label === 'Capture date');
  const generalOrder = ['Format', 'Dimensions', 'Aspect ratio', 'Size', 'Capture date'];
  const displayed = active === 'General'
    ? [
      ...generalOrder.flatMap(label => label === 'Capture date' ? captureDate ? [captureDate] : []
        : fields.filter(field => field.group === 'General' && field.label === label)),
      ...fields.filter(field => field.group === 'General' && !generalOrder.includes(field.label)),
    ]
    : fields.filter(field => field.group === active &&
      !(active === 'Archive' && file.inspection?.archiveEntries?.length && field.label === 'First entries'));
  const location = file.inspection?.location || file.image?.locationAvailable;
  const embedded = file.inspection?.embeddedImage;
  const entries = file.inspection?.archiveEntries;
  const archiveCount = Number(fields.find(field => field.group === 'Archive' && field.label === 'Archive entries')?.value ?? 0);
  const key = selection.resultId + file.asset.versionId;
  const evidenceSelection = { ...selection, versionId: file.asset.versionId };
  const auto = useAutoStatus(evidenceSelection, canReveal);
  const pass = metadataGroupPass[active];
  const canRerun = (kind: MetadataAutoPass) => {
    const status = auto?.stages[kind].status;
    return status !== undefined && status !== 'queued' && status !== 'running';
  };
  return <section aria-label="Selected file fields" className="metadata-fields">
    <div className="metadata-overview">
      <MetadataHero key={key} file={file} selection={selection} />
      {embedded && canReveal && <EmbeddedImage key={key} {...selection} versionId={file.asset.versionId}
        label={embedded === 'Audio cover' ? 'Embedded cover' : embedded === 'PreviewImage' && file.inspection?.mime === 'image/x-fuji-raf'
          ? 'Embedded JPEG' : 'Embedded image'} />}
      {dataControl}
    </div>
    <div className="metadata-tabs" role="group" aria-label="Metadata groups">
      {groups.map(name => <button key={name} type="button" aria-pressed={name === active} data-help={metadataGroupHelp[name]} onClick={() => {
        setFocusedTag(undefined);
        setGroup(name);
      }}>{name}</button>)}
    </div>
    {canReveal && pass && <MetadataPassStatus pass={pass} status={auto} />}
    {active === 'Raw tags' ? <RawMetadata key={key} {...evidenceSelection} canRerun={canRerun('deep')}
      sourceTag={focusedTag?.key === key ? focusedTag.tag : undefined} />
      : active === 'Origin' ? <ImportedOrigin key={key} {...evidenceSelection} />
      : active === 'Forensic' ? <ForensicEvidence key={key} {...evidenceSelection} canRerun={canRerun('forensic')}
        visual={file.asset.format === 'pdf' || Boolean(file.asset.format && imageFormat(file.asset.format))} />
      : active === 'Intelligence' ? <IntelligenceEvidence key={key} {...evidenceSelection} canRerun={canRerun('intelligence')}
        automaticRunning={auto?.stages.intelligence.status === 'running'}
        video={file.inspection?.mime?.startsWith('video/') === true}
        image={file.inspection?.mime?.startsWith('image/') === true} />
      : active === 'Privacy Risks' ? <MetadataAutoCoverage key={key} risks status={auto} openForensic={() => setGroup('Forensic')} />
      : active === 'Coverage' ? <div key={key} className="metadata-report">
        <MetadataAutoCoverage status={auto} />
        <StructureEvidence view={active} {...evidenceSelection} />
      </div>
      : active === 'Structure' || active === 'Embedded assets'
        ? <StructureEvidence key={key} view={active} {...evidenceSelection} />
      : active === 'Collection' && collection ? <CollectionOverview data={collection} /> : <dl className="metadata-properties">
      {displayed.map(field => <div key={field.label}>
        <dt>{field.label}</dt>
        <dd>{field.label === 'File SHA-256' ? <code>{field.value}</code>
          : <PrivatePathValue value={field.value} protection={field.protection} />}</dd>
        <dd className="metadata-origin" data-origin={field.origin}>{originLabels[field.origin]}
          {field.sourceTag && canReveal && <button type="button" title={field.sourceTag}
            data-help="Open this field’s original value in Raw tags." onClick={() => {
            if (field.sourceTag) setFocusedTag({ key, tag: field.sourceTag });
            setGroup('Raw tags');
          }}>Raw tag</button>}
        </dd>
      </div>)}
    </dl>}
    {active === 'Archive' && entries?.length ? <ArchiveContents key={key} entries={entries} total={archiveCount} /> : null}
    {file.issue && active !== 'Collection' && <p className="metadata-issue">{file.issue}</p>}
    {location && active === 'General' && (canReveal
      ? <LocationField key={selection.resultId + file.asset.versionId} {...selection} versionId={file.asset.versionId} />
      : <p>EXIF location is hidden. Open the current result to view it.</p>)}
  </section>;
}

function Distribution({ name, values }: { name: string; values: MetadataDistribution }) {
  const rows = Object.entries(values).sort(([left, a], [right, b]) => b - a || left.localeCompare(right));
  if (!rows.length) return null;
  return <section className="metadata-distribution">
    <h4>{name}</h4>
    <ul>{rows.slice(0, 10).map(([label, count]) => <li key={label}>
      <span title={label}>{label}</span><strong>{count.toLocaleString()}</strong>
      <i aria-hidden style={{ width: 100 * count / rows[0][1] + '%' }} />
    </li>)}</ul>
    {rows.length > 10 && <p>+{rows.length - 10} more</p>}
  </section>;
}

function CollectionOverview({ data }: { data: MetadataCollection }) {
  return <section className="metadata-collection" aria-label="Collection overview">
    <div className="metadata-collection-summary">
      <span>{formatBytes(data.totalBytes)} total</span>
      <span>{data.issueCount} with inspection issues</span>
      <span>{data.missingCaptureCount} images without capture date</span>
      <span>{data.gpsCount} with location</span>
      <span>{data.duplicateCount} in matching SHA-256 groups</span>
    </div>
    <div className="metadata-distributions">
      {([
        ['Formats', data.formats], ['File sizes', data.sizeRanges], ['Resolutions', data.dimensions], ['Orientations', data.orientations],
        ['Cameras', data.cameras], ['Lenses', data.lenses], ['Focal lengths', data.focalLengths],
        ['Capture months', data.captureMonths], ['ICC profiles', data.profiles],
      ] as const).map(([name, values]) => <Distribution key={name} name={name} values={values} />)}
    </div>
    {!!data.gpsFiles.length && <details>
      <summary>Files with location ({data.gpsCount})</summary>
      <ul>{data.gpsFiles.map((name, index) => <li key={name + index}>{name}</li>)}</ul>
    </details>}
    {!!data.duplicates.length && <details>
      <summary>Matching files ({data.duplicateCount})</summary>
      <ul className="metadata-duplicates">{data.duplicates.map(group => <li key={group.sha256}>
        <code>{group.sha256}</code><strong>{group.count.toLocaleString()} files</strong><span>{group.names.join(', ')}</span>
      </li>)}</ul>
    </details>}
  </section>;
}

type LiveResult = { summary?: MetadataSummary; pending?: boolean; error?: string; empty?: string };
export type MetadataInput = { id: string; source: string; directory: boolean };
type CachedResult = { source: string; result: LiveResult };
const metadataPending: LiveResult = { pending: true };
const retryable = new Set(['PROJECT_BUSY', 'REVISION_CONFLICT', 'SOURCE_CHANGED']);

export function useLiveMetadata(projectId: string, inputs: MetadataInput[], revision: RefObject<number>, paused: boolean) {
  const [cache, setCache] = useState<{ projectId: string; values: ReadonlyMap<string, CachedResult> }>();
  const key = JSON.stringify(inputs);

  useEffect(() => {
    const api = window.forge?.project;
    if (!api || !projectId || paused) return;
    const inputs: MetadataInput[] = JSON.parse(key);
    if (!inputs.length) return;
    const directories = inputs.filter(input => input.directory);
    const queued = new Map<string, MetadataInput>();
    let active = true;
    let operationId: string | undefined;
    let timer: number | undefined;
    let running = false;

    function publish(input: MetadataInput, result: LiveResult) {
      if (!active) return;
      setCache(previous => {
        const cached = previous?.projectId === projectId ? previous.values : undefined;
        const earlier = cached?.get(input.id);
        if (earlier?.source === input.source && earlier.result.summary?.id === result.summary?.id &&
          earlier.result.pending === result.pending && earlier.result.error === result.error && earlier.result.empty === result.empty) return previous;
        const values = new Map(cached);
        values.set(input.id, { source: input.source, result });
        return { projectId, values };
      });
    }

    async function refresh(input: MetadataInput) {
      const target = { projectId, targetId: input.id };
      try {
        while (active) {
          const response = await api!.metadataStatus(target);
          if (!active) return;
          if (!response.ok) {
            if (!retryable.has(response.error.code)) { publish(input, { error: response.error.message }); return; }
          } else {
            const { latest, state, message } = response.value;
            if (state === 'current' && latest) { publish(input, { summary: latest }); return; }
            if (state === 'sourceUnavailable' || message) {
              publish(input, { empty: message ?? 'Source unavailable.' });
              return;
            }
            publish(input, { summary: latest ?? undefined, pending: true });
            operationId = crypto.randomUUID();
            const result = await api!.runMetadata({ ...target, operationId, baseRevision: revision.current });
            operationId = undefined;
            if (!active) return;
            if (result.ok) { publish(input, { summary: result.value }); return; }
            if (!retryable.has(result.error.code)) {
              publish(input, { error: result.error.message });
              return;
            }
          }
          await new Promise(resolve => window.setTimeout(resolve, 250));
        }
      } catch {
        operationId = undefined;
        publish(input, { error: 'Forge Core could not update the inspector.' });
      }
    }

    async function drain() {
      timer = undefined;
      running = true;
      for (const [id, input] of queued) {
        if (!active) break;
        queued.delete(id);
        await refresh(input);
      }
      running = false;
    }

    function schedule(inputs: MetadataInput[]) {
      for (const input of inputs) queued.set(input.id, input);
      if (queued.size && !running && timer === undefined) timer = window.setTimeout(drain, 120);
    }

    schedule(inputs);
    const refreshDirectories = () => schedule(directories);
    const unsubscribe = directories.length ? api.onDirectoryChanged?.(id => { if (id === projectId) refreshDirectories(); }) : undefined;
    const unsubscribeEditor = api.onLiveEditorChanged?.(id => {
      if (id === projectId) schedule(inputs.filter(input => !input.directory));
    });
    const poll = directories.length ? window.setInterval(refreshDirectories, 8000) : undefined;
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.clearInterval(poll);
      unsubscribe?.();
      unsubscribeEditor?.();
      if (operationId) void api.cancelAnalysis({ projectId, operationId }).catch(() => {});
    };
  }, [projectId, key, revision, paused]);

  return useMemo(() => new Map((JSON.parse(key) as MetadataInput[]).map(input => {
    const saved = cache?.projectId === projectId ? cache.values.get(input.id) : undefined;
    return [input.id, saved?.source === input.source ? saved.result : metadataPending];
  })), [cache, key, projectId]);
}

type LoadedRows = { resultId: string; files: MetadataFile[]; nextOffset: number | null; error?: string };

function MetadataFiles({ projectId, targetId, result, canReveal, status, group, setGroup, dataControl }: AnalysisTarget & {
  result: MetadataSummary; canReveal: boolean; status?: string; dataControl: ReactNode;
  group: string; setGroup: (name: string) => void;
}) {
  const [selection, setSelection] = useState<{ assetId: string; index: number }>();
  const [rows, setRows] = useState<LoadedRows>();
  const [offset, setOffset] = useState(0);
  const sidebar = useRef<HTMLElement>(null);
  const tail = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const resultId = result.id;
  const current = rows?.resultId === resultId ? rows : undefined;

  useEffect(() => {
    let active = true;
    setOffset(0);
    void window.forge?.project.metadataFiles({ projectId, targetId, resultId, offset: 0, limit: pageSize }).then(reply => {
      if (!active) return;
      if (reply.ok) setRows({ resultId, files: reply.value.files, nextOffset: reply.value.nextOffset });
      else setRows({ resultId, files: [], nextOffset: null, error: reply.error.message });
    }).catch(() => { if (active) setRows({ resultId, files: [], nextOffset: null, error: 'Could not load the files.' }); });
    return () => { active = false; };
  }, [projectId, targetId, resultId]);

  useEffect(() => {
    if (offset === 0 || !current || current.nextOffset !== offset) return;
    let active = true;
    void window.forge?.project.metadataFiles({ projectId, targetId, resultId, offset, limit: pageSize }).then(reply => {
      if (!active) return;
      setRows(previous => {
        if (previous?.resultId !== resultId || previous.nextOffset !== offset) return previous;
        if (!reply.ok) return { ...previous, nextOffset: null, error: reply.error.message };
        return { resultId, files: [...previous.files, ...reply.value.files], nextOffset: reply.value.nextOffset };
      });
    }).catch(() => {
      if (active) setRows(previous => previous?.resultId === resultId
        ? { ...previous, nextOffset: null, error: 'Could not load the remaining files.' } : previous);
    });
    return () => { active = false; };
  }, [projectId, targetId, resultId, offset]);

  const next = current?.nextOffset;
  const files = current?.files;
  const selected = files?.find(row => row.asset.assetId === selection?.assetId);
  const file = selected ?? files?.[0];

  useEffect(() => {
    if (next == null || !sidebar.current || !tail.current) return;
    if (selection && !selected && selection.index >= next) {
      setOffset(next);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setOffset(next);
    }, { root: sidebar.current, rootMargin: '148px 0px' });
    observer.observe(tail.current);
    return () => observer.disconnect();
  }, [next, selected, selection]);

  return <section aria-label="Metadata result" className={'metadata-result' + (result.itemCount > 1 ? ' metadata-has-sidebar' : '')}>
    {result.itemCount > 1 && <nav ref={sidebar} aria-label="Metadata files" className="metadata-sidebar" tabIndex={0}>
      <h3>{result.itemCount.toLocaleString()} files</h3>
      <ul>{files?.map((row, index) => <li key={row.asset.versionId}>
        <button type="button" aria-pressed={row.asset.versionId === file?.asset.versionId} title={row.asset.name} onClick={() => {
          setSelection({ assetId: row.asset.assetId, index });
          content.current?.scrollTo({ top: 0 });
        }}>
          {row.inspection?.mime.startsWith('image/') ? <ImageIcon size={14} aria-hidden /> : <FileText size={14} aria-hidden />}
          <span>{row.asset.name}</span>
        </button>
      </li>)}</ul>
      {next != null && <div ref={tail} className="metadata-list-tail" aria-hidden />}
      {current?.error && <p role="alert">{current.error}</p>}
    </nav>}
    <div className="metadata-inspector" ref={content} tabIndex={0} role="region" aria-label="Metadata inspector">
      {status && <p className="metadata-message" role="status">{status}</p>}
      {!!result.unavailableCount && <p className="metadata-message">{result.unavailableCount} entries unavailable in the source.</p>}
      {file && <FileFields file={file} collection={result.collection} selection={{ projectId, targetId, resultId }}
        canReveal={canReveal} group={group} setGroup={setGroup} dataControl={dataControl} />}
      {!file && dataControl}
      {!file && (current?.error ? <p role="alert">{current.error}</p>
        : <p role="status">{current ? 'The source contains no files.' : 'Loading file information…'}</p>)}
    </div>
  </section>;
}

export function readMetadataPrivateData(payload: string) {
  try {
    return JSON.parse(payload)?.privateData === true;
  } catch {
    return false;
  }
}

export function MetadataPlain({ projectId, targetId, result, privateData, dataBusy, onPrivateData }: AnalysisTarget & {
  result?: LiveResult;
  privateData: boolean;
  dataBusy: boolean;
  onPrivateData: (enabled: boolean) => Promise<boolean>;
}) {
  const [group, setGroup] = useState('General');
  const dataControl = <section className="metadata-data-settings" data-private={privateData} aria-label="Data output">
    <h3><Database size={14} aria-hidden /> Data → Dataset</h3>
    <label>
      <input type="checkbox" checked={privateData} disabled={dataBusy} aria-describedby="metadata-data-note"
        data-help="Send filenames, tags and extracted evidence to connected Dataset sheets and their exports. Turn this off to use the public Inspection results sheet again."
        onChange={event => void onPrivateData(event.currentTarget.checked)} />
      <span>Include private details in Data</span>
    </label>
    <span id="metadata-data-note">{privateData
      ? 'Linked sheets and their exports can include file names, extracted text and evidence.'
      : 'Linked sheets receive a public inspection summary.'}</span>
  </section>;
  return <section className="metadata-panel" aria-label="Metadata analysis" aria-busy={result?.pending || undefined}>
    {result?.summary ? <MetadataFiles projectId={projectId} targetId={targetId} result={result.summary} dataControl={dataControl}
      group={group} setGroup={setGroup} canReveal={!result.pending && !result.error} status={result.pending ? 'Updating metadata…' : result.error} />
      : <div className="metadata-inspector">
        <p className="metadata-message" role={result?.error ? 'alert' : 'status'}>
          {result?.error ?? result?.empty ?? (result?.pending ? 'Reading metadata…' : 'Connect a file, Gallery or Directory in Space.')}
        </p>
        {dataControl}
      </div>}
  </section>;
}

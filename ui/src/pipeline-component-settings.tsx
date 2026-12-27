import { useEffect, useState } from 'react';
import { formatBytes } from './byte-size';
import { componentsLogQuery } from './diagnostics-logs';
import type { PipelineComponentId, PipelineComponentsStatus } from './project-api';

const labels = {
  available: 'Ready to install', unavailable: 'Unavailable', preparing: 'Preparing runtime',
  downloading: 'Downloading', verifying: 'Verifying component', finishing: 'Finishing installation',
  canceling: 'Canceling installation', removing: 'Removing component', failed: 'Installation failed', installed: 'Installed',
} satisfies Record<PipelineComponentsStatus['state'], string>;
const cancelable = (state: PipelineComponentsStatus['state']) =>
  state === 'preparing' || state === 'downloading' || state === 'verifying';
const inProgress = (state: PipelineComponentsStatus['state']) =>
  cancelable(state) || state === 'finishing' || state === 'canceling' || state === 'removing';

export function PipelineComponentSettings({ selected, back, onOpenLogs }: {
  selected?: PipelineComponentId; back?: { label: string; open: () => void }; onOpenLogs: (reference?: string) => void;
}) {
  const api = window.forge?.project;
  const [entries, setEntries] = useState<PipelineComponentsStatus[]>([]);
  const [confirmation, setConfirmation] = useState<{ id: PipelineComponentId; action: 'install' | 'remove' }>();
  const [working, setWorking] = useState<Partial<Record<PipelineComponentId, 'install' | 'cancel' | 'remove'>>>({});
  const [notice, setNotice] = useState<Partial<Record<PipelineComponentId, { message: string; correlationId?: string; error?: boolean }>>>({});
  const [statusError, setStatusError] = useState<string>();
  const busy = Object.keys(working).length > 0 || entries.some(entry => inProgress(entry.state));

  useEffect(() => {
    if (!api) return;
    let mounted = true;
    let timer: number | undefined;
    async function refresh() {
      try {
        const reply = await api!.pipelineComponentsStatus();
        if (!mounted) return;
        if (reply.ok) {
          setEntries(reply.value);
          setStatusError(undefined);
        } else setStatusError(reply.error.message);
      } catch {
        if (mounted) setStatusError('Could not check this computer’s components.');
      } finally {
        if (busy && mounted) timer = window.setTimeout(() => void refresh(), 500);
      }
    }
    void refresh();
    return () => { mounted = false; window.clearTimeout(timer); };
  }, [api, busy]);

  async function act(id: PipelineComponentId, action: 'install' | 'cancel' | 'remove') {
    if (!api) return;
    setConfirmation(undefined);
    setWorking(current => ({ ...current, [id]: action }));
    setNotice(current => ({ ...current, [id]: undefined }));
    try {
      const reply = await (action === 'install' ? api.installPipelineComponent(id)
        : action === 'cancel' ? api.cancelPipelineComponent(id) : api.removePipelineComponent(id));
      if (reply.ok) {
        setEntries(reply.value);
        if (action === 'remove') setNotice(current => ({ ...current, [id]: { message: 'Removed from this computer.' } }));
      } else {
        setNotice(current => ({ ...current, [id]: {
          ...reply.error, error: reply.error.code !== 'PIPELINE_COMPONENT_CANCELED',
        } }));
      }
    } catch {
      setNotice(current => ({ ...current, [id]: { message: 'Could not ' + action + ' this component.', error: true } }));
    } finally {
      setWorking(current => {
        if (current[id] !== action) return current;
        const next = { ...current };
        delete next[id];
        return next;
      });
    }
  }

  if (!api) return <p>Components are available in the Windows desktop app.</p>;
  return <div className="settings-component-grid">
    <div className="backup-actions">
      {back && <button type="button" onClick={back.open}>Back to {back.label}</button>}
      <button type="button" onClick={() => onOpenLogs(componentsLogQuery)}
        data-help="Find download, cancellation, removal and built-in preparation events in Logs.">View component logs</button>
    </div>
    <p>Downloaded components stay installed when Forge updates the same profile. Templates reuse these installations. After inserting a group, you can install any missing components here.</p>
    {!entries.length && !statusError && <p role="status">Checking this computer…</p>}
    {entries.filter(entry => !entry.builtIn).map(entry => {
      const confirm = confirmation?.id === entry.id ? confirmation.action : undefined;
      const pending = working[entry.id] || inProgress(entry.state);
      const result = notice[entry.id];
      const canInstall = entry.state === 'available' || entry.state === 'failed';
      const canRemove = entry.state === 'installed' || entry.hasDownload;
      return <section className="panel settings-component" key={entry.id}
        aria-label={entry.title} data-selected={entry.id === selected || undefined}
        ref={element => {
          if (element && entry.id === selected && !element.dataset.revealed) {
            element.dataset.revealed = '1';
            element.scrollIntoView({ block: 'nearest' });
          } else if (element && entry.id !== selected) delete element.dataset.revealed;
        }}>
        <strong>{entry.title}</strong>
        <p>{entry.detail}</p>
        <p>{formatBytes(entry.bytes)} download
          {entry.runtimeDiskReserve ? ' · ' + formatBytes(entry.runtimeDiskReserve) + ' extra disk space for runtime setup' : ''}</p>
        <p role="status">{labels[entry.state]}{entry.message && ' · ' + entry.message}</p>
        {entry.state === 'downloading' && <progress value={entry.received ?? 0} max={entry.bytes}
          aria-label={entry.title + ' download'} />}
        {confirm === 'remove' && <p>Remove the local files for this component? Project settings will be retained.</p>}
        {result && <p role={result.error ? 'alert' : 'status'}>{result.message}</p>}
        <div className="panel-actions">
          <button type="button" data-help="Open the component license or publisher’s terms."
            onClick={() => { void api.openPipelineComponentTerms(entry.id); }}>License</button>
          {confirm ? <>
            <button type="button" disabled={Boolean(pending)} onClick={() => { void act(entry.id, confirm); }}>
              {confirm === 'install' ? 'Accept terms and install' : 'Confirm removal'}
            </button>
            <button type="button" onClick={() => setConfirmation(undefined)}>Cancel</button>
          </> : <>
            {canInstall && <button type="button" disabled={Boolean(pending)}
              data-help="Review the terms and install this component. A retry reuses retained files that pass verification."
              onClick={() => setConfirmation({ id: entry.id, action: 'install' })}>
              {entry.state === 'failed' ? 'Retry' : 'Install'}
            </button>}
            {cancelable(entry.state) && <button type="button" disabled={working[entry.id] === 'cancel'}
              data-help="Stop this component’s installation. Verified files can be reused when you retry."
              onClick={() => { void act(entry.id, 'cancel'); }}>Cancel download</button>}
            {canRemove && <button type="button" disabled={Boolean(pending)}
              data-help={entry.state === 'installed' ? 'Remove this component from your Forge profile.' : 'Discard files retained from this component’s download.'}
              onClick={() => setConfirmation({ id: entry.id, action: 'remove' })}>
              {entry.state === 'installed' ? 'Remove' : 'Clear download'}
            </button>}
          </>}
          {result?.correlationId && <button type="button" onClick={() => onOpenLogs(result.correlationId)}>View event</button>}
        </div>
      </section>;
    })}
    {statusError && <p role="alert">{statusError}</p>}
  </div>;
}

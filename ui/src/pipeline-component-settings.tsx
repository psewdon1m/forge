import { useEffect, useState } from 'react';
import { formatBytes } from './byte-size';
import type { PipelineComponentId, PipelineComponentsStatus } from './project-api';

const labels = {
  available: 'Ready to install', unavailable: 'Unavailable', preparing: 'Preparing runtime',
  downloading: 'Downloading', verifying: 'Testing the model', failed: 'Installation failed', installed: 'Installed',
} satisfies Record<PipelineComponentsStatus['state'], string>;

export function PipelineComponentSettings({ selected, onBack }: {
  selected?: PipelineComponentId; onBack?: () => void;
}) {
  const [entries, setEntries] = useState<PipelineComponentsStatus[]>([]);
  const [confirmed, setConfirmed] = useState<PipelineComponentId>();
  const [working, setWorking] = useState<PipelineComponentId>();
  const [error, setError] = useState<string>();
  const installing = Boolean(working) || entries.some(entry =>
    entry.state === 'preparing' || entry.state === 'downloading' || entry.state === 'verifying');
  useEffect(() => {
    let mounted = true;
    const refresh = async () => {
      try {
        const result = await window.forge?.project.pipelineComponentsStatus();
        if (mounted && result?.ok) setEntries(result.value);
        if (mounted && result && !result.ok) setError(result.error.message);
      } catch {
        if (mounted) setError('Could not check Pipeline components.');
      }
    };
    void refresh();
    const timer = installing ? window.setInterval(() => { void refresh(); }, 1000) : undefined;
    return () => { mounted = false; window.clearInterval(timer); };
  }, [installing]);

  async function install(id: PipelineComponentId) {
    setWorking(id);
    setError(undefined);
    setConfirmed(undefined);
    try {
      const result = await window.forge?.project.installPipelineComponent(id);
      if (result?.ok) setEntries(result.value);
      else if (result) setError(result.error.message);
    } catch {
      setError('Could not install the Pipeline component.');
    } finally {
      setWorking(undefined);
    }
  }

  return <div className="settings-rows">
    {onBack && <button type="button" onClick={onBack}>Back to Pipeline</button>}
    {!entries.length && !error && <p role="status">Checking this computer…</p>}
    {entries.map(entry => <section className="panel settings-component" key={entry.id}
      aria-label={entry.title} data-selected={entry.id === selected || undefined}
      ref={element => { if (entry.id === selected && element && !element.dataset.revealed) {
        element.dataset.revealed = '1';
        element.scrollIntoView({ block: 'nearest' });
      } }}>
      <strong>{entry.title}</strong>
      <p>{entry.detail} · {formatBytes(entry.bytes)} model files{entry.runtimeNeeded && ' plus local runtime'}</p>
      {entry.runtimeDiskReserve && <p>{formatBytes(entry.runtimeDiskReserve)} reserved for runtime setup.</p>}
      <p role="status">{labels[entry.state]}{entry.message && ' · ' + entry.message}</p>
      {entry.state === 'downloading' && <progress value={entry.received ?? 0} max={entry.bytes} aria-label={entry.title + ' download'} />}
      <div className="panel-actions">
        <button type="button" onClick={() => { void window.forge?.project.openPipelineComponentTerms(entry.id); }}>License</button>
        {confirmed === entry.id ? <>
          <button type="button" disabled={installing} onClick={() => { void install(entry.id); }}>Accept terms and install</button>
          <button type="button" onClick={() => setConfirmed(undefined)}>Cancel</button>
        </> : (entry.state === 'available' || entry.state === 'failed') &&
          <button type="button" disabled={installing} onClick={() => setConfirmed(entry.id)}>
            {entry.state === 'failed' ? 'Retry' : 'Install'}
          </button>}
      </div>
    </section>)}
    {error && <p role="alert">{error}</p>}
  </div>;
}

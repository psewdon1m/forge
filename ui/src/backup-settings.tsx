import { useState } from 'react';
import { formatBytes } from './byte-size';
import { Archive, ArrowDownToLine, FolderOpen } from 'lucide-react';
import type { Notify } from './notifications';
import type { BackupInfo, Reply, SettingsBackupInfo, SettingsState } from './project-api';

type Selection =
  | { scope: 'project'; token: string; info: BackupInfo }
  | { scope: 'settings'; token: string; info: SettingsBackupInfo };

export function BackupSettings({ project, disabled, onSettingsRestored, notify }: {
  project?: { projectId: string; baseRevision: number };
  disabled: boolean;
  onSettingsRestored: (state: SettingsState) => void;
  notify: Notify;
}) {
  const api = window.forge?.project;
  const [selection, setSelection] = useState<Selection>();
  const [running, setRunning] = useState(false);
  const locked = disabled || running || !api;

  async function run<T>(action: string, request: () => Promise<Reply<T | null>>,
    receive: (value: T, warning?: string) => string | void) {
    setRunning(true);
    notify(action, 'running');
    try {
      const reply = await request();
      if (!reply.ok) {
        notify(action, 'failed', reply.error.message);
        if (action === 'Restore settings' && selection?.scope === 'settings') setSelection(undefined);
      } else if (reply.value !== null) {
        const detail = receive(reply.value, reply.warning);
        notify(action, reply.warning ? 'warning' : 'success', detail || reply.warning);
      } else notify(action, 'canceled');
    } catch {
      notify(action, 'failed', 'Could not confirm the backup operation.');
    } finally {
      setRunning(false);
    }
  }

  const info = selection?.scope === 'project' ? selection.info : undefined;
  return <section className="panel backup-settings" aria-labelledby="backup-heading" aria-busy={running}>
    <h2 id="backup-heading"><Archive size={17} aria-hidden /> Project archives</h2>
    <p>{project ? 'Save a copy of this project and its history.' : 'Open a project to export it. You can inspect and restore an archive here.'}</p>
    <div className="backup-actions">
      <button id="export-project-backup" disabled={locked || !project} onClick={() => {
        if (api && project) void run('Export project', () => api.exportBackup(project), value => {
          return `Exported and verified revision ${value.revision} of ${value.title}.`;
        });
      }}><ArrowDownToLine size={15} aria-hidden /> Export project</button>
      <button disabled={locked} onClick={() => {
        setSelection(undefined);
        if (api) void run('Inspect archive', api.inspectBackup, value => setSelection({ scope: 'project', ...value }));
      }}><FolderOpen size={15} aria-hidden /> Inspect archive</button>
    </div>
    <div className="backup-inspection">
      <h3>Application settings</h3>
      <p>Save or restore startup, canvas, preview and playback preferences. Editor adjustments and video timelines are stored with their projects.</p>
      <div className="backup-actions">
        <button disabled={locked} onClick={() => {
          if (api) void run('Export settings', api.exportSettingsBackup, value => {
            return 'Settings archive saved as ' + value.name + '.';
          });
        }}><ArrowDownToLine size={15} aria-hidden /> Export settings</button>
        <button disabled={locked} onClick={() => {
          setSelection(undefined);
          if (api) void run('Inspect settings archive', api.inspectSettingsBackup, value => setSelection({ scope: 'settings', ...value }));
        }}><FolderOpen size={15} aria-hidden /> Inspect settings archive</button>
      </div>
    </div>
    {info && selection && <div className="backup-inspection">
      <strong>{info.title}</strong>
      <p>Revision {info.revision} · {info.files} files · {info.revisions} revisions · {info.analyses} analyses</p>
      <ArchiveDetails info={info} />
      <button disabled={locked} onClick={() => {
        if (api) void run('Restore project', () => api.restoreBackup(selection.token), (value, warning) => {
          setSelection(undefined);
          return [`Created ${value.folder} in the selected folder.`, warning || 'Open the copy from Projects.'].join(' ');
        });
      }}>Restore as copy</button>
    </div>}
    {selection?.scope === 'settings' && <div className="backup-inspection">
      <strong>{selection.info.name}</strong>
      <p>Settings schema {selection.info.schemaVersion} · Snap to grid {selection.info.snapToGrid ? 'on' : 'off'}</p>
      {selection.info.desktop && <p>Grid {selection.info.desktop.gridStep} px · Pipeline preview {selection.info.desktop.previewQuality}
        {' · '}Volume {selection.info.desktop.playbackVolume}%
        {' · '}Imported file auto-refresh {selection.info.desktop.refreshImportedFiles === false ? 'off' : 'on'}</p>}
      <ArchiveDetails info={selection.info} />
      <button disabled={locked} onClick={() => {
        if (api) void run('Restore settings', () => api.restoreSettingsBackup(selection.token), value => {
          setSelection(undefined);
          onSettingsRestored(value);
          return 'Application settings restored.';
        });
      }}>Restore settings</button>
    </div>}
  </section>;
}

function ArchiveDetails({ info }: { info: Pick<BackupInfo, 'createdAt' | 'sourceVersion' | 'archiveBytes'> }) {
  return <p><time dateTime={info.createdAt}>{new Date(info.createdAt).toLocaleString()}</time> · Forge {info.sourceVersion} · {formatBytes(info.archiveBytes)}</p>;
}

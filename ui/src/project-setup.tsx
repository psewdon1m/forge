import { useState } from 'react';
import { createPortal } from 'react-dom';
import { ProjectDialog } from './project-chrome';

export const projectSetupType = 'forge.project-setup';

export function ProjectSetupIcon({ size = 16 }: { size?: number | string }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M5 2h9l5 5v15H5zM14 2v5h5" />
    <path d="M9 11h1m4 0h1M9 16h1m4 0h1" strokeWidth="2.5" />
  </svg>;
}

const actions = [
  ['history', 'History example'],
  ['readme', 'README example'],
  ['agents', 'Agent instructions'],
  ['ssh', 'SSH key pair'],
] as const;

export function ProjectSetupCard({ projectId, nodeId, disabled }: {
  projectId?: string; nodeId: string; disabled: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState(false);
  const [status, setStatus] = useState<{ message: string; error: boolean }>();

  async function create(action: typeof actions[number][0], name?: string) {
    if (!window.forge || !projectId || disabled || busy) return;
    setPrompt(false);
    setBusy(true);
    setStatus(undefined);
    try {
      const reply = await window.forge.project.projectSetup({ projectId, nodeId, action, name });
      setStatus(reply.ok ? { message: reply.warning ? reply.value + ' — ' + reply.warning : reply.value, error: false } : { message: reply.error.message, error: true });
    } catch {
      setStatus({ message: 'Project Setup is unavailable. Try again.', error: true });
    } finally {
      setBusy(false);
    }
  }

  return <div className="project-setup nodrag nopan nokey" onDoubleClick={event => event.stopPropagation()}>
    {actions.map(([action, label]) => <button key={action} disabled={!projectId || busy || disabled}
      onClick={() => action === 'ssh' ? setPrompt(true) : void create(action)}>{label}</button>)}
    <output role="status" data-error={status?.error}>{busy ? 'Creating…' : status?.message}</output>
    {prompt && createPortal(<ProjectDialog title="SSH key pair" onClose={() => setPrompt(false)}
      description="Create an Ed25519 pair in the project’s .ssh folder. The private key has no passphrase. Project archives include it. Keep it out of version control.">
      <form onSubmit={event => {
        event.preventDefault();
        void create('ssh', String(new FormData(event.currentTarget).get('name')));
      }}>
        <label>Key name<input name="name" required autoFocus autoComplete="off" maxLength={64}
          pattern="[a-zA-Z0-9][a-zA-Z0-9_\x2d]{0,63}" placeholder="project_deploy" /></label>
        <div className="dialog-actions">
          <button type="button" onClick={() => setPrompt(false)}>Cancel</button>
          <button type="submit" disabled={disabled}>Create key pair</button>
        </div>
      </form>
    </ProjectDialog>, document.body)}
  </div>;
}

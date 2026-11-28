import { useState } from 'react';
import type { Notify } from './notifications';

export function UninstallSettings({ busy, notify }: { busy: boolean; notify: Notify }) {
  const [pending, setPending] = useState(false);
  const forge = window.forge;
  if (!forge?.build.managed) return null;

  async function uninstall() {
    if (!forge) return;
    setPending(true);
    try {
      const reply = await forge.uninstall();
      if (!reply.ok) notify('Uninstall', 'failed', reply.error.message);
    } catch {
      notify('Uninstall', 'failed', 'Forge could not start the uninstaller.');
    } finally {
      setPending(false);
    }
  }

  return <section className="panel uninstall-settings" aria-labelledby="uninstall-heading">
    <h2 id="uninstall-heading">Uninstall</h2>
    <p>Remove Forge and its local settings, logs and shortcuts. Your projects and backups will stay where they are.</p>
    <button disabled={busy || pending} onClick={() => void uninstall()}>Uninstall Forge</button>
  </section>;
}

import { useEffect, useState } from 'react';
import type { DataLink, FileFilterPorts } from './project-api';

export const fileFilterTypes = {
  fileTypeFilter: 'forge.file-type-filter', fileExtensionFilter: 'forge.file-extension-filter',
} as const;
export type FileFilterKind = keyof typeof fileFilterTypes;

export function isFileFilterKind(kind: string): kind is FileFilterKind {
  return Object.hasOwn(fileFilterTypes, kind);
}

const empty: FileFilterPorts = {};

export function useFileFilterPorts(projectId: string, active: boolean, links: DataLink[], directoryEpoch: number) {
  const [snapshot, setSnapshot] = useState<{ projectId: string; signature: string; ports: FileFilterPorts }>();
  useEffect(() => {
    const api = window.forge?.project;
    if (!api || !active || !projectId) return;
    let subscribed = true;
    let reading = false;
    async function refresh() {
      if (reading) return;
      reading = true;
      try {
        const reply = await api!.fileFilterPorts({ projectId });
        if (!subscribed || !reply.ok) return;
        const signature = JSON.stringify(reply.value);
        setSnapshot(previous => previous?.projectId === projectId && previous.signature === signature
          ? previous : { projectId, signature, ports: reply.value });
      } catch { /* The next refresh reads the current source. */ }
      finally { reading = false; }
    }
    void refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => { subscribed = false; window.clearInterval(timer); };
  }, [projectId, active, links, directoryEpoch]);
  return active && snapshot?.projectId === projectId ? snapshot.ports : empty;
}

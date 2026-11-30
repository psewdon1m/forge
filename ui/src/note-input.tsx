import { createContext, useContext, useEffect, useState } from 'react';
import { useNodeConnections } from '@xyflow/react';
import { dataPorts } from './data-links';
import type { DataLink } from './project-api';

export const NoteInputContext = createContext({
  projectId: '', revision: 0, enabled: false, liveLinks: new Set<string>(),
});
const directoryTextPorts = dataPorts('directory').outputs.filter(port => port.types.includes('TextContent'));
const galleryTextPorts = dataPorts('gallery').outputs.filter(port => port.types.includes('TextContent'));
const sourceCount = dataPorts('sources').outputs.filter(port => port.types.includes('TextContent'));
const metricPorts = [...directoryTextPorts, ...galleryTextPorts, ...sourceCount];
const refreshDelay = 2000;
let pendingReads = Promise.resolve();

export function liveNoteLinks(links: DataLink[]) {
  const noteOutputs = new Map<string, DataLink[]>();
  const queue: DataLink[] = [];
  for (const link of links) {
    if (link.dataType !== 'TextContent' || link.target.portId !== 'text') continue;
    if (directoryTextPorts.some(port => port.id === link.source.portId) || link.source.portId === 'totalSize') queue.push(link);
    else if (link.source.portId === 'text') {
      const outputs = noteOutputs.get(link.source.nodeId) ?? [];
      outputs.push(link);
      noteOutputs.set(link.source.nodeId, outputs);
    }
  }
  const live = new Set<string>();
  const visitedNotes = new Set<string>();
  for (const link of queue) {
    live.add(link.id);
    const note = link.target.nodeId;
    if (visitedNotes.has(note)) continue;
    visitedNotes.add(note);
    queue.push(...(noteOutputs.get(note) ?? []));
  }
  return live;
}

export function LinkedNoteValues({ nodeId, active }: { nodeId: string; active: boolean }) {
  const scope = useContext(NoteInputContext);
  const connections = useNodeConnections({ handleType: 'target', handleId: 'text' });
  return connections.map(connection => <LinkedNoteValue
    key={scope.projectId + ':' + connection.edgeId} nodeId={nodeId} linkId={connection.edgeId}
    sourcePort={connection.sourceHandle} live={scope.liveLinks.has(connection.edgeId)}
    projectId={scope.projectId} revision={scope.revision} enabled={scope.enabled && active} />);
}

function LinkedNoteValue({ nodeId, linkId, sourcePort, projectId, revision, enabled, live }: {
  nodeId: string; linkId: string; sourcePort: string | null; projectId: string; revision: number; enabled: boolean; live: boolean;
}) {
  const metricPort = metricPorts.find(port => port.id === sourcePort);
  const [value, setValue] = useState<{ text: string; displayText?: string }>();
  const [problem, setProblem] = useState('');

  useEffect(() => {
    const api = window.forge?.project;
    if (!api || !enabled) return;
    let disposed = false;
    let timer: number;

    const refresh = () => {
      if (document.hidden) {
        timer = window.setTimeout(refresh, refreshDelay);
        return;
      }
      const request = pendingReads.then(async () => {
        if (disposed) return;
        const reply = await api.linkedText({ projectId, targetId: nodeId, linkId });
        if (disposed) return;
        if (reply.ok) {
          setValue(reply.value);
          setProblem('');
        } else {
          setProblem(reply.error.message);
        }
      }).catch(() => { if (!disposed) setProblem('Could not read the linked value.'); });
      pendingReads = request;
      void request.then(() => {
        if (!disposed && live) timer = window.setTimeout(refresh, refreshDelay);
      });
    };

    refresh();
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [projectId, nodeId, linkId, revision, enabled, live]);

  if (problem) return <span className="note-linked-value" title={problem}>Source unavailable</span>;
  if (!value?.text) return null;
  const text = value.displayText ?? (metricPort ? metricPort.label + ' ' + value.text : value.text);
  return <span className="note-linked-value" data-final-line={text.endsWith('\n') || undefined}>{text}</span>;
}

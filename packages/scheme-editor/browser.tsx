import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import '../../ui/src/style.css';
import { HistoryCommands } from '../../ui/src/project-chrome';
import SchemeEditor from './editor';
import { schemeProtocol } from './model';
import type { ProjectViewport, SchemeDocument } from '../../ui/src/project-api';
import './browser.css';

const root = createRoot(document.getElementById('scheme-root')!);
const noOp = () => {};
const hotkey = (event: {key: string}) => event.key === 'Delete' || event.key === 'Backspace' ? 'delete' : undefined;

function BrowserScheme({ initial, port }: { initial: SchemeDocument; port: MessagePort }) {
  const [seed, setSeed] = useState({ document: initial, revision: 0 });
  const [history, setHistory] = useState({ past: [] as SchemeDocument[], current: initial, future: [] as SchemeDocument[] });
  const current = useRef(initial);

  useEffect(() => {
    function forwardEscape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !event.repeat) {
        port.postMessage({ type: 'escape' });
      }
    }
    window.addEventListener('keydown', forwardEscape);
    return () => window.removeEventListener('keydown', forwardEscape);
  }, [port]);

  function report(document: SchemeDocument) {
    port.postMessage({ type: 'document', document });
  }

  function save(next: SchemeDocument) {
    const before = current.current;
    const saved = { ...next, viewport: before.viewport };
    current.current = saved;
    setHistory(({ past }) => ({ past: [...past.slice(-39), before], current: saved, future: [] }));
    report(saved);
    return Promise.resolve(saved);
  }

  function saveViewport(viewport: ProjectViewport) {
    const next = { ...current.current, viewport };
    current.current = next;
    setHistory(state => ({ ...state, current: next }));
    report(next);
  }

  function travel(direction: 'undo' | 'redo') {
    const { past, current: previous, future } = history;
    const document = direction === 'undo' ? past.at(-1) : future[0];
    if (!document) return;
    setHistory(direction === 'undo'
      ? { current: document, past: past.slice(0, -1), future: [previous, ...future] }
      : { current: document, past: [...past, previous], future: future.slice(1) });
    current.current = document;
    setSeed({ document, revision: seed.revision + 1 });
    report(document);
  }

  return <div className="browser-scheme">
    <div className="browser-scheme-history">
      <HistoryCommands canUndo={history.past.length > 0} canRedo={history.future.length > 0}
        onUndo={() => travel('undo')} onRedo={() => travel('redo')} />
    </div>
    <SchemeEditor key={seed.revision} document={seed.document} projectId="" canvasId="topology"
      busy={false} actions={null} snap={false} matchHotkey={hotkey} onMenuOpen={noOp}
      onSave={save} portable savePortableViewport={saveViewport} />
  </div>;
}

function connect(event: MessageEvent) {
  const port = event.ports[0];
  if (event.source !== window.parent || !port || event.data?.protocol !== schemeProtocol) return;
  window.removeEventListener('message', connect);
  let initialized = false;
  port.onmessage = ({ data }) => {
    if (initialized || data?.type !== 'initialize') return;
    initialized = true;
    root.render(<BrowserScheme initial={data.document} port={port} />);
    port.postMessage({ type: 'document', document: data.document });
  };
  port.postMessage({ type: 'ready', protocol: schemeProtocol });
}

window.addEventListener('message', connect);

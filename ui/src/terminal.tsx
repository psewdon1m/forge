import { useEffect, useRef, useState } from 'react';
import { Square } from 'lucide-react';
import type { WorkflowStatus } from './workflow-controls';
import './terminal.css';

export function TerminalView({ projectId, nodeId, name, status, preview = false }: {
  projectId: string; nodeId: string; name?: string; status?: WorkflowStatus; preview?: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  const consoleRef = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const run = status?.terminal;
  const running = status?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [running]);
  useEffect(() => { follow.current = true; }, [status?.pulse]);
  useEffect(() => {
    const element = consoleRef.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [run?.output]);
  const elapsed = run && Math.max(0, (run.finishedAt ?? now) - run.startedAt) / 1000;
  const detail = status?.detail ?? (running ? 'Preparing…' : name ? 'Waiting for Signal' : 'Connect a .py file');
  const output = run?.output ?? '';
  return <section className={preview ? 'terminal-console terminal-preview' : 'terminal-console'} aria-label="Terminal">
    <header>
      <strong title={name}>{name ?? 'Python'}</strong>
      {running && <button type="button" className="nodrag nopan" data-help="Stop this Python process. No Signal will be sent."
        onClick={event => { event.stopPropagation(); void window.forge?.project.stopTerminal({ projectId, nodeId }); }}>
        <Square size={11} /> Stop
      </button>}
    </header>
    <pre className="nowheel" ref={consoleRef} onScroll={event => {
      const el = event.currentTarget;
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
    }}>{preview ? output.slice(-1024).split('\n').slice(-6).join('\n') : output}</pre>
    <footer data-state={status?.state} role="status">
      <span>{detail}</span>{elapsed !== undefined && <time>{elapsed.toFixed(1)} s</time>}
    </footer>
  </section>;
}

export function TerminalSettings() {
  const [python, setPython] = useState('Checking…');
  useEffect(() => {
    void window.forge?.project.terminalSettings().then(reply => setPython(reply.ok && reply.value.executable
      ? reply.value.executable : 'Install Python 3 and restart Forge.'));
  }, []);
  return <div className="settings-behavior">
    <strong>Terminal · Python</strong>
    <p style={{ overflowWrap: 'anywhere' }}>{python}</p>
    <p>Terminal runs a saved .py file on Signal. Approve each script per node and session. Changing the code requires new approval.</p>
  </div>;
}

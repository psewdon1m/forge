import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';

export type Outcome = 'running' | 'success' | 'failed' | 'warning' | 'partial' | 'canceled';
export type Notify = (action: string, outcome: Outcome, detail?: string) => void;
type Notice = { id: number; action: string; outcome: Exclude<Outcome, 'running' | 'canceled'>; detail?: string };
const lifetime = 5000;
const timing = { '--notice-lifetime': lifetime + 'ms' } as CSSProperties;

export function useOperationNotices() {
  const [notices, setNotices] = useState<Notice[]>([]);
  const sequence = useRef(0);
  const notify = useCallback<Notify>((action, outcome, detail) => {
    if (outcome === 'running' || outcome === 'canceled') return;
    const notice = { id: ++sequence.current, action, outcome, detail };
    setNotices(current => [notice, ...current.filter(item => item.action !== action).slice(0, 2)]);
  }, []);
  const remove = useCallback((id: number) => setNotices(current => current.filter(item => item.id !== id)), []);
  return { notices, notify, remove };
}

export function OperationNotice({ notice, expire }: { notice: Notice; expire: (id: number) => void }) {
  const { id, action, outcome, detail } = notice;
  useEffect(() => {
    const timer = window.setTimeout(() => expire(id), lifetime);
    return () => window.clearTimeout(timer);
  }, [expire, id]);
  const result = outcome === 'success' ? 'done' : 'error';
  return <div className="operation-notice" data-action={action} data-outcome={outcome} data-result={result}
    role={result === 'done' ? 'status' : 'alert'} title={detail} style={timing}>
    {action} <strong>{result}</strong>
  </div>;
}

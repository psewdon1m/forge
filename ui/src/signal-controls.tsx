import { useEffect, useState, type CSSProperties } from 'react';
import { CalendarClock, Save, Zap } from 'lucide-react';
import type { WorkflowConfig, WorkflowStatus } from './workflow-controls';

export const signalTypes = {
  signalButton: 'forge.signal-button',
  signalSchedule: 'forge.signal-schedule',
  signalTimer: 'forge.signal-timer',
} as const;
export type SignalKind = keyof typeof signalTypes;
export function isSignalKind(kind: string): kind is SignalKind {
  return Object.hasOwn(signalTypes, kind);
}

export function legacySignalKind(config: WorkflowConfig): SignalKind {
  return config.mode === 'date' ? 'signalSchedule' : config.mode === 'interval' ? 'signalTimer' : 'signalButton';
}

type SignalControlsProps = {
  kind: SignalKind;
  settings: WorkflowConfig;
  status?: WorkflowStatus;
  nextAt?: number;
  disabled: boolean;
  onSave: (settings: WorkflowConfig) => Promise<boolean>;
  onRun: () => void;
};

function Countdown({ nextAt, interval }: { nextAt?: number; interval: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (nextAt === undefined) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [nextAt]);
  const seconds = Math.max(0, Math.ceil(((nextAt ?? now) - now) / 1000));
  const days = Math.floor(seconds / 86400);
  const time = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
  const remaining = nextAt !== undefined && interval > 0 ? Math.min(1, seconds / (interval * 60)) : 0;
  return <div className="signal-timer-face" style={{ '--signal-remaining': remaining * 100 + '%' } as CSSProperties}>
    <div className="signal-timer-screen">
      <span className="signal-timer-label">Next pulse</span>
      <time aria-label="Time until next pulse">
        {days > 0 && <small>{days}d</small>}
        {nextAt !== undefined ? time : '--:--:--'}
      </time>
    </div>
  </div>;
}

function localDate(value: string | number | undefined) {
  const date = new Date(String(value ?? ''));
  return Number.isFinite(date.valueOf()) ? new Date(date.valueOf() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '';
}

function ScheduleFace({ value }: { value: string | number | undefined }) {
  const date = new Date(String(value ?? ''));
  const configured = Number.isFinite(date.valueOf());
  return <div className="signal-schedule-face">
    {configured ? <time dateTime={date.toISOString()}>
      <strong>{date.getDate()}</strong>
      <span className="signal-schedule-details">
        <span>{date.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}</span>
        <span>{date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span>
      </span>
    </time> : <div className="signal-schedule-empty"><CalendarClock size={20} aria-hidden /><span>No date</span></div>}
  </div>;
}

export function SignalControls({ kind, settings, status, nextAt, disabled, onSave, onRun }: SignalControlsProps) {
  const scheduled = kind === 'signalSchedule';
  const saved = scheduled ? localDate(settings.date) : String(settings.minutes ?? '');
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  useEffect(() => { setDraft(saved); }, [saved, kind]);
  const busy = disabled || saving || status?.state === 'running';
  const timestamp = Date.parse(draft);
  const minutes = Number(draft);
  const valid = !draft || (scheduled ? Number.isFinite(timestamp) : Number.isInteger(minutes) && minutes >= 1 && minutes <= 525600);
  const statusText = status?.state === 'running' ? 'Running…' : status?.state === 'error' ? status.detail || 'Failed'
    : status?.state === 'done' ? 'Pulse sent' : '';

  return <div className="signal-controls" data-kind={kind}>
    <div className="signal-instrument" data-active={status?.state === 'running' || nextAt !== undefined}>
      {kind === 'signalButton' ? <button type="button" className="signal-button nodrag nopan nokey"
        disabled={busy} aria-label="Send signal" onClick={onRun}>
        <span className="signal-button-cap"><Zap size={22} aria-hidden /><span>Pulse</span></span>
      </button> : scheduled ? <ScheduleFace value={settings.date} />
        : <Countdown nextAt={nextAt} interval={Number(settings.minutes)} />}
    </div>
    {kind !== 'signalButton' && <form className="signal-settings nodrag nopan nowheel nokey" onSubmit={event => {
        event.preventDefault();
        if (busy || draft === saved || !valid) return;
        const config = scheduled
          ? { ...settings, date: draft ? new Date(timestamp).toISOString() : '' }
          : { ...settings, minutes: draft ? minutes : '' };
        setSaving(true);
        void onSave(config).finally(() => setSaving(false));
      }}>
        <label>{scheduled ? 'Date and time' : 'Every (minutes)'}
          {scheduled ? <input type="datetime-local" value={draft} disabled={busy}
            onChange={event => setDraft(event.currentTarget.value)} />
            : <input type="number" min={1} max={525600} step={1} value={draft} disabled={busy}
              onChange={event => setDraft(event.currentTarget.value)} />}
        </label>
        <button type="submit" disabled={busy || draft === saved || !valid} aria-label="Save signal settings"><Save size={14} aria-hidden /></button>
      </form>}
    {statusText && <output className="workflow-status" data-state={status?.state}>{statusText}</output>}
  </div>;
}

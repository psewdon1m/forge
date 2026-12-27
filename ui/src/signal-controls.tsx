import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CalendarDays } from 'lucide-react';
import { CalendarDatePicker, localScheduleDate } from './calendar-plain';
import type { CalendarEntry, SpaceColor } from './project-api';
import type { WorkflowConfig, WorkflowStatus } from './workflow-controls';

export const signalTypes = {
  signalButton: 'forge.signal-button',
  signalSchedule: 'forge.signal-schedule',
  signalTimer: 'forge.signal-timer',
  signalDelay: 'forge.signal-delay',
} as const;
export type SignalKind = keyof typeof signalTypes;
export const signalInstrumentSize = { width: 232, height: 232 };
export const indicatorType = 'forge.indicator';
export const indicatorSize = { width: 84, height: 66 };
const flashDuration = 450;

function IndicatorFlash({ signalAt }: { signalAt: number }) {
  const [elapsed] = useState(() => Math.max(0, Date.now() - signalAt));
  const [expired, setExpired] = useState(false);
  const flash = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = flash.current;
    if (expired || !element) return;
    const finish = () => setExpired(true);
    const timer = window.setTimeout(finish, flashDuration - elapsed);
    element.addEventListener('animationcancel', finish);
    return () => {
      window.clearTimeout(timer);
      element.removeEventListener('animationcancel', finish);
    };
  }, [elapsed, expired]);
  if (expired || elapsed >= flashDuration) return null;
  return <span ref={flash} className="signal-indicator-flash" onAnimationEnd={() => setExpired(true)}
    style={{ animationDuration: flashDuration + 'ms', animationDelay: -elapsed + 'ms' }} />;
}

export function SignalIndicator({ title, color, selected, status, input }: {
  title: string; color?: SpaceColor; selected?: boolean; status?: WorkflowStatus; input: ReactNode;
}) {
  return <article className="card signal-indicator" aria-label={title} data-kind="indicator"
    data-space-color={color} data-selected={selected} style={indicatorSize}>
    <span className="signal-indicator-input">Signal</span>
    <div className="signal-indicator-bulb" aria-hidden="true">
      <div className="signal-indicator-lens">
        {status?.pulse && status.signalAt !== undefined && <IndicatorFlash key={status.pulse} signalAt={status.signalAt} />}
      </div>
      <div className="signal-indicator-base" />
    </div>
    {input}
  </article>;
}

export function isSignalKind(kind: string): kind is SignalKind {
  return Object.hasOwn(signalTypes, kind);
}

export function legacySignalKind(config: WorkflowConfig): SignalKind {
  return config.mode === 'date' ? 'signalSchedule' : config.mode === 'interval' ? 'signalTimer' : 'signalButton';
}

type SignalControlsProps = {
  kind: SignalKind;
  title: string;
  color?: SpaceColor;
  selected?: boolean;
  input?: ReactNode;
  output: ReactNode;
  schedules?: readonly CalendarEntry[];
  settings: WorkflowConfig;
  status?: WorkflowStatus;
  nextAt?: number;
  disabled: boolean;
  onSave: (settings: WorkflowConfig) => Promise<boolean>;
  onRun: () => void;
};

function Countdown({ nextAt }: { nextAt?: number }) {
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
  return <div className="signal-surface signal-timer-face">
    <span className="signal-timer-label">Next pulse</span>
    <time aria-label="Time until next pulse" data-help="Shows the time remaining until the timer sends its next pulse.">
      {days > 0 && <small>{days}d</small>}
      {nextAt !== undefined ? time : '--:--:--'}
    </time>
  </div>;
}

function localDate(value: string | number | undefined) {
  const date = new Date(String(value ?? ''));
  return Number.isFinite(date.valueOf())
    ? new Date(date.valueOf() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace('T', ' ') : '';
}

function ScheduleFace({ date, waiting }: { date?: Date; waiting: boolean }) {
  return <div className="signal-surface signal-schedule-face" aria-label="Schedule display"
    data-help="Shows the saved date and time in your local time zone.">
    {date ? <time dateTime={date.toISOString()}>
      <span>{date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
      <span>{date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: false })}</span>
    </time> : <span className="signal-schedule-empty">{waiting ? 'Select mark' : 'No date'}</span>}
  </div>;
}

export function SignalControls({ kind, title, color, selected, input, output, schedules, settings, status, nextAt, disabled, onSave, onRun }: SignalControlsProps) {
  const scheduled = kind === 'signalSchedule';
  const delayed = kind === 'signalDelay';
  const repeat = settings.timerMode === 'repeat';
  const linked = scheduled && schedules !== undefined;
  const date = typeof settings.date === 'boolean' ? undefined : settings.date;
  const saved = scheduled ? linked ? String(settings.scheduleEntryId ?? '') : localDate(date) : String(delayed ? settings.seconds ?? 1 : settings.minutes ?? '');
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [pickingDate, setPickingDate] = useState(false);
  useEffect(() => { setDraft(saved); setPickingDate(false); }, [saved, kind, linked]);
  const busy = disabled || saving || status?.state === 'running';
  const [day = '', time = ''] = draft.split(' ');
  const typedDate = scheduled && !linked ? localScheduleDate(day, time) : undefined;
  const chosen = schedules?.find(entry => entry.id === settings.scheduleEntryId);
  const liveDate = linked ? chosen && localScheduleDate(chosen.date, chosen.scheduleTime ?? '')
    : settings.scheduleEntryId ? undefined : new Date(String(settings.date ?? ''));
  const displayDate = liveDate && Number.isFinite(liveDate.valueOf()) ? liveDate : undefined;
  const interval = Number(draft);
  const valid = scheduled ? !draft || (linked ? schedules.some(entry => entry.id === draft) : Boolean(typedDate))
    : (!draft && !delayed) || (/^\d+$/.test(draft) && interval >= 1 && interval <= (delayed ? 86400 : 525600));
  const canSave = valid && (draft !== saved || (kind === 'signalTimer' && Boolean(draft) && nextAt === undefined));
  const statusText = status?.state === 'running' ? 'Running…' : status?.state === 'error' ? status.detail || 'Failed' : '';
  function save(config: WorkflowConfig) {
    setSaving(true);
    void onSave(config).finally(() => setSaving(false));
  }

  return <article className={'card signal-instrument' + (selected ? ' selected' : '')} data-kind={kind} data-space-color={color}
    data-state={status?.state}
    aria-label={title} style={signalInstrumentSize}>
    <div className="signal-face">
      {kind === 'signalButton' ? <button type="button" className="signal-surface signal-button nodrag nopan nokey"
        disabled={busy} aria-label="Send signal" onClick={event => { event.stopPropagation(); onRun(); }}>
        Pulse
      </button> : scheduled ? <ScheduleFace date={displayDate} waiting={linked} />
        : <Countdown nextAt={delayed ? status?.delayUntil : nextAt} />}
    </div>
    {kind !== 'signalButton' && <form className="signal-settings nodrag nopan nowheel nokey"
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onSubmit={event => {
        event.preventDefault();
        if (busy || !canSave) return;
        save(scheduled
          ? { ...settings, date: typedDate?.toISOString() ?? '', scheduleEntryId: linked ? draft : '' }
          : delayed ? { ...settings, seconds: interval }
            : { ...settings, minutes: draft ? interval : '', timerDueAt: draft ? Date.now() + interval * 60_000 : '' });
      }}>
        {linked ? <label>Calendar mark
          <select aria-label="Calendar mark" value={draft} disabled={saving}
            data-help="Choose a mark from the connected Calendar, then press Save. The mark’s date and time control the pulse."
            onChange={event => setDraft(event.currentTarget.value)}>
            <option value="">{schedules.length ? 'Select mark' : 'No schedule marks'}</option>
            {saved && !chosen && <option value={saved} disabled>Mark unavailable</option>}
            {schedules.map(entry => <option key={entry.id} value={entry.id}>{entry.label} · {entry.date} {entry.scheduleTime}</option>)}
          </select>
        </label> : <div className="signal-settings-field">
          <label>{scheduled ? 'Date and time' : delayed ? 'Delay (seconds)' : 'Delay (minutes)'}
            <input type="text" inputMode={scheduled ? undefined : 'numeric'} maxLength={scheduled ? 16 : 6}
              placeholder={scheduled ? 'YYYY-MM-DD HH:mm' : undefined} value={draft} disabled={saving}
              onChange={event => setDraft(event.currentTarget.value)} />
          </label>
          {scheduled && <button type="button" className="signal-picker-trigger" aria-label="Open date picker"
            aria-haspopup="dialog" disabled={saving} onClick={() => setPickingDate(true)}><CalendarDays size={13} /></button>}
        </div>}
        {kind === 'signalTimer' && <label className="signal-timer-repeat"
          data-help="Repeat the pulse at the saved interval. Clear the checkbox to stop after the next pulse.">
          <input type="checkbox" checked={repeat} disabled={busy} onChange={event => {
            const enabled = event.currentTarget.checked;
            const interval = Number(saved);
            const dueAt = nextAt ?? (enabled && interval > 0 ? Date.now() + interval * 60_000 : settings.timerDueAt ?? '');
            save({ ...settings, timerMode: enabled ? 'repeat' : 'once', timerDueAt: dueAt });
          }} />
          Repeat
        </label>}
        <button type="submit" disabled={busy || !canSave} aria-label="Save signal settings">Save</button>
      </form>}
    <div className="signal-footer">
      {input && <span>{delayed ? 'Signal' : 'Schedule'}</span>}
      <output className="signal-status" title={statusText}>{statusText}</output>
      <span>Signal</span>
    </div>
    {input}
    {output}
    {pickingDate && !linked && <CalendarDatePicker initial={draft} onSelect={value => {
      setDraft(value);
      setPickingDate(false);
    }} onClose={() => setPickingDate(false)} />}
  </article>;
}

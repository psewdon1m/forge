import { useEffect, useRef, useState } from 'react';
import type { FormEvent, MouseEvent } from 'react';
import type { CinemaAction, CinemaCapture, CinemaClock, CinemaEntry, CinemaJournal } from './project-api';

export type CinemaControls = {
  journal: CinemaJournal;
  linkId?: string;
  revision: number;
  edit: (lease: string, action: CinemaAction) => Promise<{ journal?: CinemaJournal; error?: string }>;
};

const clockLabels: Record<CinemaClock, string> = {
  htmlVideo: 'HTML video clock', playerApi: 'Player API', accessibleClock: 'Accessible playback clock',
};
const captureLabels: Record<CinemaCapture, string> = {
  videoRegion: 'Visible video region', videoFrame: 'Decoded video frame', pageRegion: 'Visible website',
};

export function cinemaTimecode(milliseconds: number | null) {
  if (milliseconds === null) return 'No timecode';
  const seconds = Math.floor(milliseconds / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
}

function parseTimecode(value: string) {
  const parts = value.trim().match(/^(\d{1,3}):([0-5]\d):([0-5]\d)$/);
  return parts && (Number(parts[1]) * 3600 + Number(parts[2]) * 60 + Number(parts[3])) * 1000;
}

type Props = {
  journal: CinemaJournal;
  url?: string;
  open: boolean;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  edit: (action: CinemaAction) => Promise<boolean>;
  onOpen: (address: string) => void;
};

export function CinemaJournalPanel({ journal, url, open, inputRef, edit, onOpen }: Props) {
  const entries = journal.sessions.find(session => session.url === url)?.entries ?? [];
  const list = useRef<HTMLOListElement>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number }>();
  const [timeEdit, setTimeEdit] = useState<{ id: string; value: string }>();
  const target = entries.find(entry => entry.id === menu?.id);
  useEffect(() => { if (open && list.current) list.current.scrollTop = list.current.scrollHeight; }, [entries.length, open]);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(undefined);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', escape, true);
    };
  }, [menu]);

  function context(event: MouseEvent, entry: CinemaEntry) {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ id: entry.id, x: Math.max(0, Math.min(event.clientX, innerWidth - 155)),
      y: Math.max(0, Math.min(event.clientY, innerHeight - 100)) });
  }
  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (!draft.trim() || sending) return;
    setSending(true);
    try {
      if (await edit({ kind: 'note', text: draft })) setDraft('');
    } finally { setSending(false); }
  }

  return <aside className="cinema-journal" aria-label="Viewing journal">
    <header className="cinema-journal-head">
      <strong>Journal</strong>
      {journal.sessions.length > 1 && <select aria-label="Video session" value={url ?? ''} onChange={event => onOpen(event.currentTarget.value)}>
        {journal.sessions.map(session => <option key={session.url} value={session.url} title={session.url}>{session.url}</option>)}
      </select>}
    </header>
    <ol className="cinema-entries" ref={list} aria-label="Journal entries">
      {entries.map(entry => <li key={entry.id} className="cinema-entry" onContextMenu={event => context(event, entry)}>
        {entry.kind === 'test' ? <>
          <span className="cinema-timestamp">Test</span>
          <p>{entry.clock ? clockLabels[entry.clock] : 'Manual timecode'} · {
            entry.protected ? 'Protected video' : entry.capture ? captureLabels[entry.capture] : 'Capture unavailable'}</p>
        </> : <>
          <span className="cinema-timestamp">{cinemaTimecode(entry.timeMs)}</span>
          <p>{entry.kind === 'capture' ? entry.name : entry.text}</p>
        </>}
        {timeEdit?.id === entry.id && <form className="cinema-time-edit" onSubmit={event => {
          event.preventDefault();
          const timeMs = parseTimecode(timeEdit.value);
          if (timeMs !== null) void edit({ kind: 'setTime', id: entry.id, timeMs }).then(ok => { if (ok) setTimeEdit(undefined); });
        }}>
          <input aria-label="Timecode" placeholder="00:00:00" autoFocus value={timeEdit.value} required
            pattern="[0-9]{1,3}:[0-5][0-9]:[0-5][0-9]" onChange={event => setTimeEdit({ id: entry.id, value: event.currentTarget.value })} />
          <button type="submit">Apply</button>
          <button type="button" onClick={() => setTimeEdit(undefined)}>Cancel</button>
        </form>}
      </li>)}
    </ol>
    <form className="cinema-compose" onSubmit={send}>
      <textarea ref={inputRef} aria-label="Journal note" placeholder="Write a note…" rows={2} maxLength={16 * 1024}
        value={draft} onChange={event => setDraft(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void send();
          }
        }} />
      <button type="submit" disabled={sending || !draft.trim()}>Send</button>
    </form>
    {menu && target && <div className="cinema-entry-menu" role="menu" aria-label="Journal entry actions" style={{ left: menu.x, top: menu.y }}>
      {target.kind !== 'test' && <button type="button" role="menuitem" onClick={() => {
        setTimeEdit({ id: target.id, value: target.timeMs === null ? '' : cinemaTimecode(target.timeMs) });
        setMenu(undefined);
      }}>Set timecode</button>}
      <button type="button" role="menuitem" onClick={() => {
        setMenu(undefined);
        void edit({ kind: 'delete', id: target.id });
      }}>Delete</button>
    </div>}
  </aside>;
}

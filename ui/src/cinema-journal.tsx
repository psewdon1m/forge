import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Image, Send } from 'lucide-react';
import { ColorCard, PaletteDistribution } from './palette-plain';
import { galleryReads } from './gallery-mosaic';
import type { FormEvent, MouseEvent } from 'react';
import type { CinemaAction, CinemaCapture, CinemaClock, CinemaEntry, CinemaJournal, Swatch } from './project-api';

export type CinemaControls = {
  journal: CinemaJournal;
  linkId?: string;
  revision: number;
  exporting: boolean;
  exportPatch: () => void;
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
  projectId: string;
  nodeId: string;
  journal: CinemaJournal;
  url?: string;
  open: boolean;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  edit: (action: CinemaAction) => Promise<boolean>;
  onOpen: (address: string) => void;
};

function CapturePreview({ projectId, nodeId, entry }: { projectId: string; nodeId: string; entry: CinemaEntry & { kind: 'capture' } }) {
  const host = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [src, setSource] = useState<string>();
  useEffect(() => {
    if (!host.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setNear(true); observer.disconnect(); }
    }, { root: host.current.closest('.cinema-entries'), rootMargin: '160px' });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!near) return;
    let active = true;
    void galleryReads(async () => active ? window.forge?.project.previewAsset({ projectId, nodeId, versionId: entry.image.versionId }) : undefined)
      .then(reply => { if (active && reply?.ok && reply.value.kind === 'image') setSource(reply.value.src); }).catch(() => {});
    return () => { active = false; };
  }, [near, projectId, nodeId, entry.image.versionId]);
  return <div ref={host}>
    {src ? <img className="cinema-capture" src={src} alt={'Frame at ' + cinemaTimecode(entry.timeMs)} />
      : <Image size={15} aria-hidden />}
    <p>{entry.name}</p>
  </div>;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export function CinemaJournalPanel({ projectId, nodeId, journal, url, open, inputRef, edit, onOpen }: Props) {
  const entries = journal.sessions.find(session => session.url === url)?.entries ?? [];
  const list = useRef<HTMLOListElement>(null);
  const panel = useRef<HTMLElement>(null);
  const entryMenu = useRef<HTMLDivElement>(null);
  const [showPalette, setShowPalette] = useState(false);
  const [palette, setPalette] = useState<{ key: string; colors?: Swatch[]; error?: string }>();
  const frameKey = JSON.stringify(journal.sessions.flatMap(session => session.entries.flatMap(entry =>
    entry.kind === 'capture' ? [entry.image.versionId] : [])));
  const paletteResult = palette?.key === frameKey ? palette : undefined;
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number }>();
  const [timeEdit, setTimeEdit] = useState<{ id: string; value: string }>();
  const target = entries.find(entry => entry.id === menu?.id);
  useEffect(() => { if (open && list.current) list.current.scrollTop = list.current.scrollHeight; }, [entries.length, open, showPalette, url]);
  useEffect(() => {
    if (!open || !showPalette || paletteResult || frameKey === '[]') return;
    let active = true;
    const api = window.forge?.project;
    if (!api) return;
    void api.cinemaPalette({ projectId, nodeId }).then(reply => {
      if (active) setPalette(reply.ok ? { key: frameKey, colors: reply.value } : { key: frameKey, error: reply.error.message });
    }).catch(() => { if (active) setPalette({ key: frameKey, error: 'Could not read the Cinema palette.' }); });
    return () => { active = false; };
  }, [open, showPalette, paletteResult, projectId, nodeId, frameKey]);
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

  useLayoutEffect(() => {
    const element = entryMenu.current;
    const bounds = panel.current?.getBoundingClientRect();
    if (!menu || !element || !bounds) return;
    const { width, height } = element.getBoundingClientRect();
    element.style.left = Math.max(bounds.left + 4, Math.min(menu.x, bounds.right - width - 4)) + 'px';
    element.style.top = Math.max(bounds.top + 4, Math.min(menu.y, bounds.bottom - height - 4)) + 'px';
  }, [menu, target]);

  function context(event: MouseEvent, entry: CinemaEntry) {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ id: entry.id, x: event.clientX, y: event.clientY });
  }
  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (!draft.trim() || sending) return;
    setSending(true);
    try {
      if (await edit({ kind: 'note', text: draft })) setDraft('');
    } finally { setSending(false); }
  }

  return <aside className="cinema-journal" aria-label="Cinema chat" ref={panel}>
    <header className="cinema-journal-head">
      <div className="cinema-chat-tabs" role="group" aria-label="Cinema panels">
        <button type="button" aria-pressed={!showPalette} onClick={() => setShowPalette(false)}>Messages</button>
        <button type="button" aria-pressed={showPalette} onClick={() => setShowPalette(true)}>Palette</button>
      </div>
      {journal.sessions.length > 1 && <select aria-label="Video session" value={url ?? ''} onChange={event => onOpen(event.currentTarget.value)}>
        {journal.sessions.map(session => <option key={session.url} value={session.url} title={session.url}>{session.url}</option>)}
      </select>}
    </header>
    {showPalette ? <section className="cinema-palette" aria-label="Cinema palette">
      {frameKey === '[]' ? <p>Capture a frame to build a palette.</p>
        : paletteResult?.error ? <p role="alert">{paletteResult.error} <button type="button" onClick={() => setPalette(undefined)}>Retry</button></p>
        : paletteResult?.colors?.length ? <><PaletteDistribution colors={paletteResult.colors} tooltips />
          <ul>{paletteResult.colors.map(swatch => <ColorCard key={swatch.hex} swatch={swatch} />)}</ul></>
        : <p role="status">{paletteResult ? 'No visible colors' : 'Calculating palette…'}</p>}
    </section> : <>
    <ol className="cinema-entries" ref={list} aria-label="Chat messages" aria-live="polite">
      {entries.map(entry => <li key={entry.id} className="cinema-entry" data-kind={entry.kind} onContextMenu={event => context(event, entry)}>
        <div className="cinema-message-meta">
          <span className="cinema-timestamp">{entry.kind === 'test' ? 'Playback test' : cinemaTimecode(entry.timeMs)}</span>
          {entry.occurredAt && <time dateTime={entry.occurredAt} title={entry.occurredAt}>{dateFormat.format(new Date(entry.occurredAt))}</time>}
        </div>
        {entry.kind === 'test' ? <>
          <p>{entry.clock ? clockLabels[entry.clock] : 'Manual timecode'} · {
            entry.protected ? 'Protected video' : entry.capture ? captureLabels[entry.capture] : 'Capture unavailable'}</p>
        </> : entry.kind === 'capture'
          ? <CapturePreview key={entry.image.versionId} projectId={projectId} nodeId={nodeId} entry={entry} /> : <p>{entry.text}</p>}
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
      <textarea ref={inputRef} aria-label="Cinema message" placeholder="Write a message…" rows={2} maxLength={16 * 1024}
        value={draft} onChange={event => setDraft(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void send();
          }
        }} />
      <button type="submit" disabled={sending || !draft.trim()} aria-label="Send message" title="Send message"><Send size={17} /></button>
    </form>
    </>}
    {menu && target && <div className="cinema-entry-menu" role="menu" aria-label="Journal entry actions" ref={entryMenu}>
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

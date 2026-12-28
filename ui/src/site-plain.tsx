import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { formatBytes } from './byte-size';
import { ArrowLeft, ArrowRight, Camera, Download, Flame, Maximize, Network, Pause, Play, Search, Volume2, VolumeX } from 'lucide-react';
import type { CinemaAction, LinkOrigin, SiteBounds, SiteCommand, SiteState } from './project-api';
import { ProjectDialog } from './project-chrome';
import { LinkDecision } from './link-inspection';
import { CinemaJournalPanel, cinemaTimecode, type CinemaControls } from './cinema-journal';

type Props = {
  projectId: string;
  nodeId: string;
  savedUrl: string;
  sourceUrl?: string;
  sourceId?: string;
  sourceDraft?: string;
  onInspect?: (address: string, origin?: LinkOrigin) => void;
  inheritedProxy?: boolean;
  busy: boolean;
  visible: boolean;
  onEscape: () => void;
  onWheelBack: () => void;
  onSaveUrl?: (url: string) => void;
  cinema?: CinemaControls;
};

function clippedBounds(host: HTMLElement, fullscreen: boolean): SiteBounds | null {
  const stage = host.getBoundingClientRect();
  const container = host.closest(fullscreen ? '.cinema-stage' : '.site-shell')?.getBoundingClientRect();
  if (!container) return null;
  const x = Math.ceil(Math.max(0, container.left, stage.left));
  const y = Math.ceil(Math.max(0, container.top, stage.top));
  const width = Math.floor(Math.min(window.innerWidth, container.right, stage.right)) - x;
  const height = Math.floor(Math.min(window.innerHeight, container.bottom, stage.bottom)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function fullscreenNotice(message: string) {
  // Native site views sit above the renderer, so paint the same notice into a small native overlay.
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return;
  const font = '12px "IBM Plex Mono", monospace';
  context.font = font;
  canvas.width = Math.min(480, Math.ceil(context.measureText(message).width) + 24);
  canvas.height = 28;
  context.fillStyle = '#151514';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#fff';
  context.font = font;
  context.textBaseline = 'middle';
  context.fillText(message, 12, 14, canvas.width - 24);
  return canvas.toDataURL('image/png');
}

export default function SitePlain({ projectId, nodeId, savedUrl, sourceUrl, sourceId, sourceDraft, onInspect, inheritedProxy, busy, visible, onEscape, onWheelBack, onSaveUrl, cinema }: Props) {
  const api = window.forge?.project;
  const [lease] = useState(() => crypto.randomUUID());
  const [connected, setConnected] = useState(false);
  const [state, setState] = useState<SiteState>();
  const [address, setAddress] = useState(savedUrl);
  const [error, setError] = useState('');
  const [proxyOpen, setProxyOpen] = useState(false);
  const [proxyLink, setProxyLink] = useState('');
  const [proxyBusy, setProxyBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [journalOpen, setJournalOpen] = useState(Boolean(cinema));
  const [fullscreenChatOpen, setFullscreenChatOpen] = useState(false);
  const fullscreen = state?.cinemaFullscreen === true;
  const chatOpen = fullscreen ? fullscreenChatOpen : journalOpen;
  const [testing, setTesting] = useState(false);
  const [notice, setNotice] = useState<{ message: string }>();
  const note = useRef<HTMLTextAreaElement>(null);
  const cinemaNotice = useRef<number>(undefined);
  const openedAddress = useRef<string>(undefined);
  const queuedSession = useRef<string>(undefined);
  const incomingAddress = useRef<string | undefined>(undefined);
  const stage = useRef<HTMLDivElement>(null);
  const lastAddress = useRef(savedUrl);
  const publishedUrl = useRef(savedUrl);
  const lastBounds = useRef('');
  const backOnEscape = useEffectEvent(onEscape);
  const backOnWheel = useEffectEvent(onWheelBack);
  const saveUrl = useEffectEvent((url: string) => onSaveUrl?.(url));
  const cinemaEnabled = Boolean(cinema);
  const videoAddress = state?.publicUrl || cinema?.journal.url || undefined;
  const cinemaAvailable = Boolean(connected && state?.publicUrl && state.level === 'ready' && state.hasPage);
  const showNotice = (message: string) => {
    window.clearTimeout(cinemaNotice.current);
    setNotice({ message });
    cinemaNotice.current = window.setTimeout(() => setNotice(undefined), 1900);
  };
  useEffect(() => () => window.clearTimeout(cinemaNotice.current), []);
  useEffect(() => {
    if (!fullscreen || !notice) return;
    const png = fullscreenNotice(notice.message);
    if (png) void api?.siteCommand({ lease, action: 'cinema-notice', png }).catch(() => {});
  }, [api, fullscreen, lease, notice]);

  async function editJournal(action: CinemaAction) {
    if (!cinema) return false;
    if (!cinemaAvailable && action.kind !== 'open') {
      showNotice('Open a video site first.');
      return false;
    }
    const result = await cinema.edit(lease, action);
    if (result.error) {
      if (action.kind !== 'open') showNotice(result.error);
      return false;
    }
    if (action.kind === 'capture' && result.journal) {
      const latest = result.journal.sessions.find(session => session.url === result.journal?.url)?.entries.at(-1);
      if (latest?.kind === 'capture') showNotice(latest.timeMs === null ? 'Frame captured' : 'Frame captured · ' + cinemaTimecode(latest.timeMs));
    } else if (action.kind === 'test') showNotice('Playback test recorded in the chat');
    return Boolean(result.journal);
  }

  function toggleJournal(focusComposer: boolean) {
    if (!cinema || !api) return;
    const next = !chatOpen;
    if (fullscreen) setFullscreenChatOpen(next);
    else setJournalOpen(next);
    if (focusComposer) {
      void api.siteCommand({ lease, action: 'cinema-focus', journal: next }).catch(() => {}).finally(() => {
        if (next) note.current?.focus({ preventScroll: true });
      });
    }
  }

  const shortcut = useEffectEvent((action: 'capture' | 'toggle' | 'compose') => {
    if (!visible || confirmClear || state?.loginOpen) return;
    if (action === 'capture') void editJournal({ kind: 'capture' });
    else toggleJournal(action === 'compose');
  });
  const rememberCinema = useEffectEvent((address: string) => {
    if (!cinema || openedAddress.current === address) return;
    openedAddress.current = address;
    void editJournal({ kind: 'open' }).then(ok => {
      if (!ok && openedAddress.current === address) openedAddress.current = undefined;
    });
  });

  useEffect(() => {
    if (!cinemaEnabled || !api) return;
    const unsubscribe = api.onCinemaShortcut(event => { if (event.lease === lease) shortcut(event.action); });
    const keydown = (event: KeyboardEvent) => {
      if (!visible || confirmClear || state?.loginOpen || event.altKey || event.metaKey || event.isComposing) return;
      if (fullscreen && event.key === 'Escape' && !event.ctrlKey && !event.shiftKey &&
          !document.querySelector('.cinema-journal-host:not([hidden]) .cinema-entry-menu')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) void api.siteCommand({ lease, action: 'cinema-restore' }).catch(() => {});
        return;
      }
      const tab = event.key === 'Tab' && !event.shiftKey;
      const compose = event.ctrlKey && event.code === 'KeyJ' && event.shiftKey;
      const editing = event.target instanceof Element &&
        event.target.closest('input, textarea, select, [contenteditable="true"], [role="menu"]');
      if (!compose && (!tab || (!event.ctrlKey && editing))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) shortcut(compose ? 'compose' : event.ctrlKey ? 'capture' : 'toggle');
    };
    window.addEventListener('keydown', keydown, true);
    return () => { unsubscribe(); window.removeEventListener('keydown', keydown, true); };
  }, [api, lease, cinemaEnabled, visible, confirmClear, state?.loginOpen, fullscreen]);

  useEffect(() => {
    if (cinemaEnabled && visible && cinemaAvailable && state?.publicUrl) rememberCinema(state.publicUrl);
  }, [cinemaEnabled, visible, cinemaAvailable, state?.publicUrl]);

  useEffect(() => {
    if (!cinema?.linkId) { incomingAddress.current = undefined; return; }
    if (!api || !connected || !visible) return;
    let current = true;
    void api.linkedText({ projectId, targetId: nodeId, linkId: cinema.linkId }).then(reply => {
      if (!current) return;
      if (!reply.ok) { setError(reply.error.message); return; }
      const link = reply.value.text;
      try {
        if (incomingAddress.current === link) return;
        incomingAddress.current = link;
        setError('');
        if (lastAddress.current !== link) void api.siteCommand({ lease, action: 'go', address: link });
      } catch { setError('The URL input needs one HTTPS address.'); }
    }).catch(() => { if (current) setError('The linked address could not be read.'); });
    return () => { current = false; };
  }, [api, cinema?.linkId, cinema?.revision, connected, lease, nodeId, projectId, visible]);

  useEffect(() => {
    if (!api) return;
    let mounted = true;
    const unsubscribe = api.onSiteState(event => {
      if (!mounted || event.lease !== lease) return;
      setState(event.state);
      if (!event.state.cinemaFullscreen) setFullscreenChatOpen(false);
      const next = event.state.address;
      if (next && next !== lastAddress.current) {
        lastAddress.current = next;
        setAddress(next);
      }
      if (!next) lastAddress.current = '';
      const publicUrl = event.state.publicUrl;
      if (publicUrl && publicUrl !== publishedUrl.current) {
        publishedUrl.current = publicUrl;
        saveUrl(publicUrl);
      }
    });
    const unsubscribeEscape = api.onSiteEscape?.(eventLease => {
      if (mounted && eventLease === lease) backOnEscape();
    });
    const unsubscribeWheel = api.onSiteWheelBack(eventLease => {
      if (mounted && eventLease === lease) backOnWheel();
    });
    void api.siteAttach({ projectId, nodeId, lease, sourceUrl, sourceId, sourceDraft }).then(reply => {
      if (!mounted) return;
      if (reply.ok) setConnected(true);
      else setError(reply.error.message);
    }).catch(() => { if (mounted) setError('The Web browser could not open.'); });
    return () => {
      mounted = false;
      unsubscribe();
      unsubscribeEscape?.();
      unsubscribeWheel();
      void api.siteDetach(lease).catch(() => {});
    };
  }, [api, lease, nodeId, projectId, sourceUrl, sourceId, sourceDraft]);

  useLayoutEffect(() => {
    const host = stage.current;
    if (!api || !host || !connected) return;
    const publishBounds = () => {
      // The embedded browser is a native view above the Forge renderer.
      const bounds = visible && !confirmClear && !state?.confirmation ? clippedBounds(host, fullscreen) : null;
      const cinemaChat = fullscreen && chatOpen;
      const serialized = JSON.stringify({ bounds, cinemaChat });
      if (serialized === lastBounds.current) return;
      lastBounds.current = serialized;
      void api.siteBounds({ lease, bounds, cinemaChat }).catch(() => {});
    };
    const resize = new ResizeObserver(publishBounds);
    resize.observe(host);
    const shell = host.closest('.site-shell');
    if (shell) resize.observe(shell);
    window.addEventListener('scroll', publishBounds, true);
    window.addEventListener('resize', publishBounds);
    publishBounds();
    return () => {
      resize.disconnect();
      window.removeEventListener('scroll', publishBounds, true);
      window.removeEventListener('resize', publishBounds);
    };
  }, [api, lease, connected, visible, confirmClear, chatOpen, fullscreen, state?.confirmation]);

  useEffect(() => {
    if (!api || !connected || !visible || fullscreen || confirmClear) return;
    const help = document.querySelector('.control-help');
    const notices = document.querySelector('.operation-notices');
    let pending = 0;
    const schedule = () => {
      window.cancelAnimationFrame(pending);
      pending = window.requestAnimationFrame(() => {
        const overlays = Array.from(document.querySelectorAll('.control-help:popover-open, .operation-notice'));
        const rectangles = overlays.flatMap(element => {
          const box = element.getBoundingClientRect();
          const x = Math.max(0, Math.floor(box.left));
          const y = Math.max(0, Math.floor(box.top));
          const width = Math.min(innerWidth, Math.ceil(box.right)) - x;
          const height = Math.min(innerHeight, Math.ceil(box.bottom)) - y;
          return width > 0 && height > 0 ? [{ x, y, width, height }] : [];
        });
        void api.siteForeground({ lease, rectangles }).catch(() => {});
      });
    };
    const changes = new MutationObserver(schedule);
    for (const element of [help, notices]) {
      if (element) changes.observe(element, { attributes: true, childList: true, subtree: true, characterData: true });
    }
    help?.addEventListener('toggle', schedule);
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      changes.disconnect();
      help?.removeEventListener('toggle', schedule);
      window.removeEventListener('resize', schedule);
      window.cancelAnimationFrame(pending);
      void api.siteForeground({ lease, rectangles: [] }).catch(() => {});
    };
  }, [api, connected, visible, fullscreen, confirmClear, lease]);

  async function run(command: SiteCommand) {
    if (!api || !connected) return;
    setError('');
    try {
      const reply = await api.siteCommand({ lease, ...command });
      if (!reply.ok) setError(reply.error.message);
      return reply.ok && reply.value;
    } catch {
      setError('The Web browser could not complete the action.');
    }
  }

  function openCinemaSession(address: string) {
    if (!connected) queuedSession.current = address;
    else void run({ action: 'go', address });
  }
  const resumeSession = useEffectEvent(() => {
    const address = queuedSession.current;
    queuedSession.current = undefined;
    if (address) openCinemaSession(address);
  });
  useEffect(() => { if (connected) resumeSession(); }, [connected]);

  const locked = !connected || Boolean(state?.clearing || state?.loginOpen) || busy;
  const reload = useEffectEvent((hard: boolean) => { if (!locked && state?.hasPage) void run({ action: hard ? 'hard-reload' : 'reload' }); });
  useEffect(() => {
    if (!visible || confirmClear) return;
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing ||
          (event.code !== 'KeyR' && event.key.toLowerCase() !== 'г')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) reload(event.shiftKey);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [visible, confirmClear]);
  const networking = proxyBusy || state?.proxy === 'connecting';
  const download = state?.download;
  const displayStatus = error || state?.status || 'Opening browser…';
  const audioLabel = (state?.muted ? 'Unmute ' : 'Mute ') + (cinema ? 'Cinema' : 'Web');
  return <div className="site-panel" data-cinema-fullscreen={fullscreen || undefined} aria-label={cinema ? 'Cinema controls' : 'Web controls'}>
    <div className="site-toolbar">
      <button aria-label="Previous page" title="Previous page" disabled={locked || !state?.canBack}
        onClick={() => { void run({ action: 'back' }); }}><ArrowLeft size={15} aria-hidden /></button>
      <button aria-label="Next page" title="Next page" disabled={locked || !state?.canForward}
        onClick={() => { void run({ action: 'forward' }); }}><ArrowRight size={15} aria-hidden /></button>
      <button disabled={locked || !state?.hasPage} title="Reload (Ctrl+R). Hard reload (Ctrl+Shift+R)." onClick={() => { void run({ action: 'reload' }); }}>Reload</button>
      <form className="site-location" onSubmit={event => {
        event.preventDefault();
        void run({ action: 'go', address });
      }}>
        <input type="text" aria-label="HTTPS address" placeholder="https://example.com/" spellCheck={false}
          autoComplete="off" value={address} disabled={locked} data-level={address && address === (state?.pendingAddress ?? state?.address) ? state?.inspection?.level : undefined}
          onPaste={event => {
            const value = event.clipboardData.getData('text');
            if (!value || locked || networking) return;
            event.preventDefault();
            setAddress(value);
            void run({ action: 'go', address: value });
          }}
          maxLength={4096} onChange={event => {
            setAddress(event.currentTarget.value);
            if (state?.confirmation) void run({ action: 'link-decision', id: state.confirmation, open: false });
          }} />
        <button className="primary" aria-label="Open address" title="Open address" disabled={locked || networking || !address.trim()}>
          <Search size={16} aria-hidden />
        </button>
      </form>
      <button type="button" aria-label={audioLabel} title={audioLabel}
        disabled={locked} onClick={() => { void run({ action: 'mute' }); }}>
        {state?.muted ? <VolumeX size={17} aria-hidden /> : <Volume2 size={17} aria-hidden />}
      </button>
      <button type="button" aria-label="VLESS proxy" title={inheritedProxy ? 'Edit the proxy in the connected Web node' : 'VLESS proxy'} aria-expanded={proxyOpen}
        data-connected={state?.proxy === 'on' || undefined} disabled={!connected || inheritedProxy}
        onClick={() => setProxyOpen(open => !open)}><Network size={17} aria-hidden /></button>
      <button type="button" aria-label="Clear site data" title="Clear site data" disabled={locked || networking}
        onClick={() => setConfirmClear(true)}><Flame size={17} aria-hidden /></button>
    </div>
    {cinema && <div className="cinema-toolbar" role="group" aria-label="Cinema player">
      <button type="button" aria-label="Play video" title="Play video" disabled={!cinemaAvailable}
        onClick={() => { void run({ action: 'cinema-play' }); }}><Play size={15} /></button>
      <button type="button" aria-label="Pause video" title="Pause video" disabled={!cinemaAvailable}
        onClick={() => { void run({ action: 'cinema-pause' }); }}><Pause size={15} /></button>
      <button type="button" aria-label="Expand player" title="Expand player (Esc to return)" disabled={!cinemaAvailable}
        onClick={() => { void run({ action: 'cinema-expand' }); }}><Maximize size={15} /></button>
      <button type="button" aria-label="Capture frame" title="Capture frame (Ctrl+Tab)" disabled={!cinemaAvailable || busy}
        onClick={() => { void editJournal({ kind: 'capture' }); }}><Camera size={15} /></button>
      <button type="button" disabled={!cinemaAvailable || testing} onClick={() => {
        setTesting(true);
        void editJournal({ kind: 'test' }).finally(() => setTesting(false));
      }}>{testing ? 'Testing…' : 'Test'}</button>
      <button type="button" aria-expanded={chatOpen} title="Chat (Tab)" onClick={() => toggleJournal(true)}>Chat</button>
      <button type="button" className="cinema-export" disabled={cinema.exporting || busy || !cinema.journal.sessions.some(session => session.entries.length)}
        onClick={cinema.exportPatch}><Download size={15} /> {cinema.exporting ? 'Exporting…' : 'Export ZIP'}</button>
    </div>}
    {proxyOpen && <form className="site-proxy" aria-label="VLESS connection" onSubmit={event => {
      event.preventDefault();
      if (!proxyLink.trim() || locked || networking) return;
      setProxyBusy(true);
      void run({ action: 'set-proxy', link: proxyLink.trim() }).then(ok => { if (ok) setProxyLink(''); })
        .finally(() => setProxyBusy(false));
    }}>
      <input type="password" aria-label="VLESS link" placeholder="vless://" autoComplete="off" spellCheck={false}
        maxLength={8192} value={proxyLink} disabled={locked || networking}
        onChange={event => setProxyLink(event.currentTarget.value)} />
      <button disabled={locked || networking || !proxyLink.trim()}>Connect</button>
      <button type="button" disabled={locked || networking || !state?.proxy || state.proxy === 'off'}
        onClick={() => { void run({ action: 'disable-proxy' }); }}>Disconnect</button>
    </form>}
    <div className="site-status-line">
      <p className="site-status" role={error || state?.level === 'error' ? 'alert' : 'status'}>{displayStatus}</p>
      {notice && <div className="cinema-notice" role="status">{notice.message}</div>}
    </div>
    {state?.confirmation && state.inspection && <LinkDecision report={state.inspection}
      onOpen={() => void run({ action: 'link-decision', id: state.confirmation!, open: true })}
      onCancel={() => void run({ action: 'link-decision', id: state.confirmation!, open: false })}
      onInspect={onInspect && (() => onInspect(state.pendingAddress ?? address, { nodeId, sourceId, sourceUrl: sourceDraft ? undefined : sourceUrl }))} />}
    {state?.loginOrigin && <div className="site-decision">
      <p>Open a sign-in window for <strong>{state.loginOrigin}</strong>?</p>
      <button disabled={locked} onClick={() => { void run({ action: 'login' }); }}>Open sign-in window</button>
      <button disabled={locked} onClick={() => { void run({ action: 'discard-login' }); }}>Dismiss window request</button>
    </div>}
    {download && <div className="site-decision">
      <p role={download.phase === 'error' ? 'alert' : 'status'}>{download.message}
        {download.name && <> <strong>{download.name}</strong> · {formatBytes(download.bytes)}.</>}
      </p>
      {download.phase === 'approval' && <button disabled={locked} onClick={() => { void run({ action: 'save-download' }); }}>Save download</button>}
      {(download.phase === 'approval' || download.phase === 'saving') &&
        <button disabled={locked} onClick={() => { void run({ action: 'cancel-download' }); }}>Cancel download</button>}
      {['saved', 'canceled', 'error'].includes(download.phase) &&
        <button disabled={locked} onClick={() => { void run({ action: 'dismiss-download' }); }}>Dismiss download status</button>}
    </div>}
    {cinema ? <div className="cinema-stage">
      <div className="site-stage" aria-label="Website view" role="region" ref={stage} />
      <div className="cinema-journal-host" hidden={!chatOpen}>
        <CinemaJournalPanel projectId={projectId} nodeId={nodeId} journal={cinema.journal} url={videoAddress} open={chatOpen} inputRef={note} edit={editJournal}
          onOpen={openCinemaSession} />
      </div>
    </div> : <div className="site-stage" aria-label="Website view" role="region" ref={stage} />}
    {confirmClear && <ProjectDialog title="Clear data for this Web card?"
      description="This removes the saved session and local website data for this card. You’ll need to sign in again."
      onClose={() => setConfirmClear(false)}>
      <div className="dialog-actions">
        <button type="button" autoFocus onClick={() => setConfirmClear(false)}>Cancel</button>
        <button type="button" className="primary" disabled={locked || networking} onClick={() => {
          void run({ action: 'clear' });
          setConfirmClear(false);
        }}>Clear site data</button>
      </div>
    </ProjectDialog>}
  </div>;
}

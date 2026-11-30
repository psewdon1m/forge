import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { formatBytes } from './byte-size';
import { ArrowLeft, ArrowRight, Flame, Network, Search, Volume2, VolumeX } from 'lucide-react';
import type { SiteBounds, SiteCommand, SiteState } from './project-api';
import { ProjectDialog } from './project-chrome';

type Props = {
  projectId: string;
  nodeId: string;
  savedUrl: string;
  sourceUrl?: string;
  busy: boolean;
  visible: boolean;
  onEscape: () => void;
  onWheelBack: () => void;
  onSaveUrl?: (url: string) => void;
};

function clippedBounds(host: HTMLElement): SiteBounds | null {
  const stage = host.getBoundingClientRect();
  const container = host.closest('.site-shell')?.getBoundingClientRect();
  if (!container) return null;
  const x = Math.ceil(Math.max(0, container.left, stage.left));
  const y = Math.ceil(Math.max(0, container.top, stage.top));
  const width = Math.floor(Math.min(window.innerWidth, container.right, stage.right)) - x;
  const height = Math.floor(Math.min(window.innerHeight, container.bottom, stage.bottom)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

export default function SitePlain({ projectId, nodeId, savedUrl, sourceUrl, busy, visible, onEscape, onWheelBack, onSaveUrl }: Props) {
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
  const stage = useRef<HTMLDivElement>(null);
  const lastAddress = useRef(savedUrl);
  const publishedUrl = useRef(savedUrl);
  const lastBounds = useRef('');
  const backOnEscape = useEffectEvent(onEscape);
  const backOnWheel = useEffectEvent(onWheelBack);
  const saveUrl = useEffectEvent((url: string) => onSaveUrl?.(url));

  useEffect(() => {
    if (!api) return;
    let mounted = true;
    const unsubscribe = api.onSiteState(event => {
      if (!mounted || event.lease !== lease) return;
      setState(event.state);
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
    void api.siteAttach({ projectId, nodeId, lease, sourceUrl }).then(reply => {
      if (!mounted) return;
      if (reply.ok) setConnected(true);
      else setError(reply.error.message);
    }).catch(() => { if (mounted) setError('The Site browser could not open.'); });
    return () => {
      mounted = false;
      unsubscribe();
      unsubscribeEscape?.();
      unsubscribeWheel();
      void api.siteDetach(lease).catch(() => {});
    };
  }, [api, lease, nodeId, projectId, sourceUrl]);

  useLayoutEffect(() => {
    const host = stage.current;
    if (!api || !host || !connected) return;
    const publishBounds = () => {
      // The embedded browser is a native view above the Forge renderer.
      const bounds = visible && !confirmClear ? clippedBounds(host) : null;
      const serialized = JSON.stringify(bounds);
      if (serialized === lastBounds.current) return;
      lastBounds.current = serialized;
      void api?.siteBounds({ lease, bounds }).catch(() => {});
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
  }, [api, lease, connected, visible, confirmClear]);

  async function run(command: SiteCommand) {
    if (!api || !connected) return;
    setError('');
    try {
      const reply = await api.siteCommand({ lease, ...command });
      if (!reply.ok) setError(reply.error.message);
      return reply.ok && reply.value;
    } catch {
      setError('The Site browser could not complete the action.');
    }
  }

  const locked = !connected || Boolean(state?.clearing || state?.loginOpen) || busy;
  const networking = proxyBusy || state?.proxy === 'connecting';
  const download = state?.download;
  const displayStatus = error || state?.status || 'Opening Site…';
  return <div className="site-panel" aria-label="Site controls">
    <div className="site-toolbar">
      <button aria-label="Previous page" title="Previous page" disabled={locked || !state?.canBack}
        onClick={() => { void run({ action: 'back' }); }}><ArrowLeft size={15} aria-hidden /></button>
      <button aria-label="Next page" title="Next page" disabled={locked || !state?.canForward}
        onClick={() => { void run({ action: 'forward' }); }}><ArrowRight size={15} aria-hidden /></button>
      <button disabled={locked || !state?.hasPage} onClick={() => { void run({ action: 'reload' }); }}>Reload</button>
      <form className="site-location" onSubmit={event => {
        event.preventDefault();
        void run({ action: 'go', address });
      }}>
        <input type="text" aria-label="HTTPS address" placeholder="https://example.com/" spellCheck={false}
          autoComplete="off" value={address} disabled={locked}
          maxLength={4096} onChange={event => setAddress(event.currentTarget.value)} />
        <button className="primary" aria-label="Open address" title="Open address" disabled={locked || networking || !address.trim()}>
          <Search size={16} aria-hidden />
        </button>
      </form>
      <button type="button" aria-label={state?.muted ? 'Unmute Site' : 'Mute Site'} title={state?.muted ? 'Unmute Site' : 'Mute Site'}
        disabled={locked} onClick={() => { void run({ action: 'mute' }); }}>
        {state?.muted ? <VolumeX size={17} aria-hidden /> : <Volume2 size={17} aria-hidden />}
      </button>
      <button type="button" aria-label="VLESS proxy" title="VLESS proxy" aria-expanded={proxyOpen}
        data-connected={state?.proxy === 'on' || undefined} disabled={!connected}
        onClick={() => setProxyOpen(open => !open)}><Network size={17} aria-hidden /></button>
      <button type="button" aria-label="Clear site data" title="Clear site data" disabled={locked || networking}
        onClick={() => setConfirmClear(true)}><Flame size={17} aria-hidden /></button>
    </div>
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
    <p className="site-status" role={error || state?.level === 'error' ? 'alert' : 'status'}>
      {displayStatus}
    </p>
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
    <div className="site-stage" aria-label="Website view" role="region" ref={stage} />
    {confirmClear && <ProjectDialog title="Clear data for this Site?"
      description="This removes the saved session and local website data for this Site. You’ll need to sign in again."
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

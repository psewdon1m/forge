import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { ArrowLeft, ArrowUpRight, Globe, Network, Plus, Trash2 } from 'lucide-react';
import type { SiteState, SourceBookmark } from './project-api';

export type WebSource = SourceBookmark & { nodeId: string; saved?: boolean };

const SitePlain = lazy(() => import('./site-plain'));
const previews: Array<() => Promise<void>> = [];
let runningPreviews = 0;

function runSourcePreviews() {
  while (runningPreviews < 4 && previews.length) {
    runningPreviews++;
    void previews.shift()!().catch(() => {}).finally(() => {
      runningPreviews--;
      runSourcePreviews();
    });
  }
}

function SourcePreview({ projectId, sourceId, item, visible, generation }: {
  projectId: string; sourceId: string; item: WebSource; visible: boolean; generation: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<{ image: string; title: string }>();
  useEffect(() => {
    const api = window.forge?.project;
    setPreview(undefined);
    if (!visible || !host.current || !api) return;
    let active = true;
    let intersecting = false;
    let queued = false;
    let captured = false;
    let attempts = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const requestPreview = () => {
      if (!active || !intersecting || queued || captured || attempts >= 3 || document.visibilityState !== 'visible') return;
      queued = true;
      previews.push(async () => {
        try {
          if (!active || !intersecting || document.visibilityState !== 'visible') return;
          attempts++;
          const reply = await api.sourcePreview({ projectId, sourceId, nodeId: item.nodeId, url: item.url });
          if (active && reply.ok && reply.value) {
            captured = true;
            observer.disconnect();
            setPreview(reply.value);
          }
        } finally {
          queued = false;
          if (active && intersecting && !captured && attempts < 3) retry = setTimeout(requestPreview, 900 * attempts);
        }
      });
      runSourcePreviews();
    };
    const observer = new IntersectionObserver(([entry]) => {
      intersecting = entry.isIntersecting;
      requestPreview();
    });
    observer.observe(host.current);
    document.addEventListener('visibilitychange', requestPreview);
    return () => {
      active = false;
      observer.disconnect();
      clearTimeout(retry);
      document.removeEventListener('visibilitychange', requestPreview);
    };
  }, [projectId, sourceId, item.nodeId, item.url, visible, generation]);
  return <>
    <div ref={host} className="source-thumbnail" aria-hidden="true">
      {preview ? <img src={preview.image} alt="" draggable={false} /> : <Globe size={28} />}
    </div>
    <strong>{item.title || preview?.title || new URL(item.url).hostname}</strong>
  </>;
}

export function SourcesPlain({ projectId, nodeId, items, saved, visible, busy, backRef, onSave }: {
  projectId: string; nodeId: string; items: WebSource[]; saved: SourceBookmark[]; visible: boolean; busy: boolean;
  backRef: RefObject<(() => void) | undefined>;
  onSave: (links: SourceBookmark[]) => Promise<boolean>;
}) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [openUrl, setOpenUrl] = useState<string>();
  const [proxyOpen, setProxyOpen] = useState(false);
  const [proxy, setProxy] = useState<SiteState['proxy']>();
  const [proxyLink, setProxyLink] = useState('');
  const [proxyError, setProxyError] = useState('');
  const [generation, setGeneration] = useState(0);
  const viewer = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const lastOpened = useRef<string>(undefined);
  const restoreFocus = useRef(false);
  const opened = items.find(item => item.url === openUrl);
  useEffect(() => {
    let active = true;
    const api = window.forge?.project;
    void api?.sourceGateStatus({ projectId, nodeId }).then(reply => {
      if (active) setProxy(reply.ok ? reply.value : 'error');
    }).catch(() => { if (active) setProxy('error'); });
    return () => { active = false; };
  }, [projectId, nodeId]);

  async function setGate(link: string | null) {
    const api = window.forge?.project;
    if (!api || busy || proxy === 'connecting') return;
    setProxy('connecting');
    setProxyError('');
    setGeneration(current => current + 1);
    try {
      const reply = await api.sourceGateSet({ projectId, nodeId, link });
      setProxy(reply.ok ? reply.value : 'error');
      if (reply.ok) setProxyLink('');
      else setProxyError(reply.error.message);
    } catch {
      setProxy('error');
      setProxyError('Could not change the Sources proxy.');
    }
    setGeneration(current => current + 1);
  }
  function close() {
    restoreFocus.current = true;
    setOpenUrl(undefined);
  }
  useLayoutEffect(() => {
    if (!opened) return;
    backRef.current = close;
    return () => { backRef.current = undefined; };
  }, [opened, backRef]);
  useEffect(() => {
    const host = viewer.current;
    if (!host) {
      if (restoreFocus.current) trigger.current?.focus();
      restoreFocus.current = false;
      return;
    }
    host.focus();
  }, [openUrl]);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!url.trim() || busy) return;
    setError('');
    let address: URL;
    try {
      const input = url.trim();
      address = new URL(/^[a-z][a-z0-9+.-]*:/i.test(input) ? input : 'https://' + input);
      if (address.protocol !== 'https:' || address.username || address.password) throw new Error();
      address.hash = '';
    } catch {
      setError('Enter an HTTPS address without a username or password.');
      return;
    }
    if (saved.some(item => item.url === address.href)) {
      setError('This link is already saved here.');
      return;
    }
    if (await onSave([...saved, { url: address.href }])) setUrl('');
  }

  if (opened) return <div className="site-shell sources-site" ref={viewer} tabIndex={-1}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.repeat && !event.nativeEvent.isComposing &&
          !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey &&
          !document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    }}>
    <button type="button" className="plain-back source-back" onClick={close}><ArrowLeft size={15} /> Back to links</button>
    <Suspense fallback={<p role="status">Opening Web…</p>}>
      <SitePlain key={opened.nodeId + opened.url} projectId={projectId} nodeId={opened.nodeId}
        savedUrl={opened.url} sourceUrl={opened.url} sourceId={nodeId} inheritedProxy={!opened.saved}
        visible={visible} busy={busy} onEscape={close} onWheelBack={close} />
    </Suspense>
  </div>;

  return <section className="sources-plain" aria-label="Sources links">
    <form className="sources-form" onSubmit={event => void add(event)}>
      <input aria-label="Link address" placeholder="https://example.com/" value={url} maxLength={4096} required
        autoComplete="off" spellCheck={false} disabled={busy} onChange={event => { setUrl(event.currentTarget.value); setError(''); }} />
      <button disabled={busy || !url.trim()}><Plus size={15} /> Add link</button>
      <button type="button" className="source-proxy-toggle" aria-label="Sources VLESS proxy" title="Sources VLESS proxy"
        aria-expanded={proxyOpen} data-connected={proxy === 'on' || undefined}
        onClick={() => setProxyOpen(open => !open)}><Network size={17} aria-hidden /></button>
    </form>
    {proxyOpen && <form className="site-proxy" aria-label="Sources VLESS connection" onSubmit={event => {
      event.preventDefault();
      if (proxyLink.trim()) void setGate(proxyLink.trim());
    }}>
      <input type="password" aria-label="Sources VLESS link" placeholder="vless://…" autoComplete="off"
        maxLength={8192} value={proxyLink} disabled={busy || proxy === 'connecting'}
        onChange={event => setProxyLink(event.currentTarget.value)} />
      <button disabled={busy || proxy === 'connecting' || !proxyLink.trim()}>Connect</button>
      <button type="button" disabled={busy || !proxy || proxy === 'connecting' || proxy === 'off'}
        onClick={() => void setGate(null)}>Disconnect</button>
      {proxy === 'connecting' && <span role="status">Connecting VLESS…</span>}
      {proxy === 'on' && <span role="status">VLESS required for Sources</span>}
    </form>}
    {proxy === 'error' && <p role="alert">{proxyError || 'Sources VLESS is unavailable. Reconnect or disconnect it explicitly.'}</p>}
    {error && <p role="alert">{error}</p>}
    {items.length ? <ul className="source-cards">{items.map(item => <li key={item.url}>
      <button type="button" className="source-card" ref={item.url === lastOpened.current ? trigger : undefined} onClick={() => {
        if (!proxy || proxy === 'connecting') return;
        lastOpened.current = item.url;
        setOpenUrl(item.url);
      }}>
        <SourcePreview projectId={projectId} sourceId={nodeId} item={item}
          visible={visible && !!proxy && proxy !== 'connecting' && proxy !== 'error'} generation={generation} />
        <span title={item.url}>{item.url}</span><ArrowUpRight className="source-open" size={15} aria-hidden="true" />
      </button>
      {item.saved && item.nodeId === nodeId && <button type="button" className="source-remove" disabled={busy}
        title="Remove saved link" aria-label={'Remove ' + (item.title || item.url)}
        onClick={() => void onSave(saved.filter(link => link.url !== item.url))}><Trash2 size={15} /></button>}
    </li>)}</ul> : <p role="status">Add a link or connect a Web or Sources node.</p>}
  </section>;
}

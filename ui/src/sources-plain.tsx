import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ArrowLeft, ArrowUpRight, Globe, Network, Plus, Trash2 } from 'lucide-react';
import type { LinkLevel, LinkOrigin, LinkReport, SiteState, SourceBookmark } from './project-api';
import { LinkDecision } from './link-inspection';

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
  const [level, setLevel] = useState<LinkReport['level']>();
  useEffect(() => {
    const api = window.forge?.project;
    setPreview(undefined);
    setLevel(undefined);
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
          const check = await api.checkLink({ projectId, address: item.url });
          if (!active || !check.ok) return;
          setLevel(check.value.level);
          if (check.value.level !== 'green') { captured = true; return; }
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
    <strong data-level={level}>{item.title || preview?.title || new URL(item.url).hostname}</strong>
  </>;
}

export function SourcesPlain({ projectId, nodeId, items, saved, visible, busy, backRef, onSave, onInspect }: {
  projectId: string; nodeId: string; items: WebSource[]; saved: SourceBookmark[]; visible: boolean; busy: boolean;
  backRef: RefObject<(() => void) | undefined>;
  onSave: (links: SourceBookmark[]) => Promise<boolean>;
  onInspect: (address: string, origin?: LinkOrigin) => void;
}) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [openUrl, setOpenUrl] = useState<string>();
  const [warning, setWarning] = useState<LinkReport>();
  const [level, setLevel] = useState<LinkLevel>();
  const [draft, setDraft] = useState<WebSource & { approval?: string }>();
  const checking = useRef(0);
  const [proxyOpen, setProxyOpen] = useState(false);
  const [proxy, setProxy] = useState<SiteState['proxy']>();
  const [proxyLink, setProxyLink] = useState('');
  const [proxyError, setProxyError] = useState('');
  const [generation, setGeneration] = useState(0);
  const viewer = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const lastOpened = useRef<string>(undefined);
  const restoreFocus = useRef(false);
  const opened = draft ?? items.find(item => item.url === openUrl);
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
    setDraft(undefined);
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

  async function add(value: string) {
    const api = window.forge?.project;
    if (!api || !value.trim() || busy) return;
    const id = ++checking.current;
    setError('');
    setWarning(undefined);
    setLevel(undefined);
    const raw = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : 'https://' + value;
    const reply = await api.checkLink({ projectId, address: raw, sourceId: nodeId });
    if (checking.current !== id) return;
    if (!reply.ok) { setError(reply.error.message); return; }
    setLevel(reply.value.level);
    if (reply.value.level !== 'green') { setWarning(reply.value); return; }
    const address = new URL(reply.value.address);
    address.hash = '';
    if (saved.some(item => item.url === address.href)) {
      setError('This link is already saved here.');
      return;
    }
    if (await onSave([...saved, { url: address.href }]) && checking.current === id) {
      setUrl('');
      setLevel(undefined);
    }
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
        savedUrl={opened.url} sourceUrl={opened.url} sourceId={nodeId} sourceDraft={draft?.approval} onInspect={onInspect} inheritedProxy={!opened.saved}
        visible={visible} busy={busy} onEscape={close} onWheelBack={close} />
    </Suspense>
  </div>;

  return <section className="sources-plain" aria-label="Sources links">
    <form className="sources-form" onSubmit={event => { event.preventDefault(); void add(url); }}>
      <input aria-label="Link address" placeholder="https://example.com/" value={url} maxLength={4096} required
        autoComplete="off" spellCheck={false} disabled={busy} data-level={level}
        onPaste={event => {
          const value = event.clipboardData.getData('text');
          if (!value) return;
          event.preventDefault();
          setUrl(value);
          void add(value);
        }}
        onChange={event => { checking.current++; setLevel(undefined); setWarning(undefined); setUrl(event.currentTarget.value); setError(''); }} />
      <button data-help="Check the link before adding it. A yellow warning needs your approval and a red result blocks the link." disabled={busy || !url.trim()}><Plus size={15} /> Add link</button>
      <button type="button" className="source-proxy-toggle" aria-label="Sources VLESS proxy" title="Sources VLESS proxy"
        aria-expanded={proxyOpen} data-connected={proxy === 'on' || undefined}
        onClick={() => setProxyOpen(open => !open)}><Network size={17} aria-hidden /></button>
    </form>
    {warning && <LinkDecision report={warning} onCancel={() => { setWarning(undefined); setLevel(undefined); }}
      onInspect={() => onInspect(url, { nodeId })} onOpen={() => {
        setDraft({ nodeId, url: warning.address, approval: warning.approval });
        setWarning(undefined);
        setLevel(undefined);
      }} />}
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

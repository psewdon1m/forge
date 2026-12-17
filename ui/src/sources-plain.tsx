import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowUpRight, Globe, Plus, Trash2 } from 'lucide-react';
import type { SourceBookmark } from './project-api';
import { SiteCardPreview } from './site-preview';

export type WebSource = SourceBookmark & { nodeId: string; saved?: boolean };

const SitePlain = lazy(() => import('./site-plain'));
const previewLanes = Array.from({ length: 3 }, (): Promise<unknown> => Promise.resolve());
let nextLane = 0;

function SavedPreview({ projectId, item, visible }: { projectId: string; item: WebSource; visible: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<{ image: string; title: string }>();
  useEffect(() => {
    const api = window.forge?.project;
    if (!visible || !host.current || !api) return;
    let active = true;
    let intersecting = false;
    let queued = false;
    let captured = false;
    const requestPreview = () => {
      if (!intersecting || queued || captured || document.visibilityState !== 'visible') return;
      queued = true;
      const lane = nextLane++ % previewLanes.length;
      const request = previewLanes[lane].then(async () => {
        if (!active || !intersecting || document.visibilityState !== 'visible') return;
        const reply = await api.sourcePreview({ projectId, nodeId: item.nodeId, url: item.url });
        if (active && reply.ok && reply.value) {
          captured = true;
          observer.disconnect();
          setPreview(reply.value);
        }
      });
      previewLanes[lane] = request.catch(() => {}).finally(() => { queued = false; });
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
      document.removeEventListener('visibilitychange', requestPreview);
    };
  }, [projectId, item.nodeId, item.url, visible]);
  return <>
    <div ref={host} className="source-thumbnail" aria-hidden="true">
      {preview ? <img src={preview.image} alt="" draggable={false} /> : <Globe size={28} />}
    </div>
    <strong>{item.title || preview?.title || new URL(item.url).hostname}</strong>
  </>;
}

export function SourcesPlain({ projectId, nodeId, items, saved, visible, busy, onOpen, onSave }: {
  projectId: string; nodeId: string; items: WebSource[]; saved: SourceBookmark[]; visible: boolean; busy: boolean;
  onOpen: (nodeId: string) => void; onSave: (links: SourceBookmark[]) => Promise<boolean>;
}) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [openUrl, setOpenUrl] = useState<string>();
  const viewer = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const lastOpened = useRef<string>(undefined);
  const restoreFocus = useRef(false);
  const opened = items.find(item => item.url === openUrl && item.saved);
  function close() {
    restoreFocus.current = true;
    setOpenUrl(undefined);
  }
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
        savedUrl={opened.url} sourceUrl={opened.url} visible={visible} busy={busy} onEscape={close} onWheelBack={close} />
    </Suspense>
  </div>;

  return <section className="sources-plain" aria-label="Sources links">
    <form className="sources-form" onSubmit={event => void add(event)}>
      <input aria-label="Link address" placeholder="https://example.com/" value={url} maxLength={4096} required
        autoComplete="off" spellCheck={false} disabled={busy} onChange={event => { setUrl(event.currentTarget.value); setError(''); }} />
      <button disabled={busy || !url.trim()}><Plus size={15} /> Add link</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {items.length ? <ul className="source-cards">{items.map(item => <li key={item.url}>
      <button type="button" className="source-card" ref={item.url === lastOpened.current ? trigger : undefined} onClick={() => {
        if (!item.saved) { onOpen(item.nodeId); return; }
        lastOpened.current = item.url;
        setOpenUrl(item.url);
      }}>
        {item.saved ? <SavedPreview projectId={projectId} item={item} visible={visible} /> : <>
          <div className="source-thumbnail" aria-hidden="true"><Globe size={28} />
            <SiteCardPreview projectId={projectId} nodeId={item.nodeId} address={item.url} visible={visible} still />
          </div>
          <strong>{item.title}</strong>
        </>}
        <span title={item.url}>{item.url}</span><ArrowUpRight className="source-open" size={15} aria-hidden="true" />
      </button>
      {item.saved && item.nodeId === nodeId && <button type="button" className="source-remove" disabled={busy}
        title="Remove saved link" aria-label={'Remove ' + (item.title || item.url)}
        onClick={() => void onSave(saved.filter(link => link.url !== item.url))}><Trash2 size={15} /></button>}
    </li>)}</ul> : <p role="status">Add a link or connect a Web or Sources node.</p>}
  </section>;
}

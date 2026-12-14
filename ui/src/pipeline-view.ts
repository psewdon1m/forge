import { useLayoutEffect, useRef, useState } from 'react';
import type { AssetSelection, EditorFrame, SchemeDocument } from './project-api';

type Source = {
  key: string;
  family: string;
  name: string;
} & (
  { selection: AssetSelection } |
  { projectId: string; targetId: string; viewId: string; draft?: SchemeDocument; initialDraft?: SchemeDocument; previewEdge: number; draftEdge: number; firstFor?: string; inputPort?: 'image' | 'reference' | 'depth'; pixelReadable?: boolean }
);
type ViewState = { ready: boolean; error?: string; src?: string; frame?: EditorFrame; aspect?: number };

type ImageApi = NonNullable<Window['forge']>['project'];
type ImageReply = ReturnType<ImageApi['editorOpenImage']>;
type Lease = { pending: ImageReply; release: () => void };
const assets = new Map<string, { clients: number; pending: ImageReply }>();

function releaseReply(api: ImageApi, pending: ImageReply) {
  void pending.then(reply => {
    if (reply.ok) return api.releaseImage(reply.value.src);
  }).catch(() => {});
}

export function acquireEditorAsset(api: ImageApi, selection: AssetSelection): Lease {
  const key = JSON.stringify(selection);
  let entry = assets.get(key);
  if (!entry) {
    entry = { clients: 0, pending: api.editorOpenImage(selection) };
    assets.set(key, entry);
  }
  entry.clients++;
  const leased = entry;
  return { pending: leased.pending, release: () => {
    if (--leased.clients === 0) {
      assets.delete(key);
      releaseReply(api, leased.pending);
    }
  } };
}

const draftIntervalMs = 33;
const settleMs = 180;
const lane = (source: Source) => 'draft' in source && source.draft ? 'draft' : 'full';

class ViewRenderer {
  private active = true;
  private desired?: Source;
  private lastRequested: Partial<Record<ReturnType<typeof lane>, string>> = {};
  private current?: Lease;
  private image?: HTMLImageElement;
  private timer?: number;
  private inFlight = { draft: false, full: false };
  private ended = false;
  private generation = 0;
  private startedAt = -Infinity;
  private desiredAt = 0;
  private displayedKey?: string;

  constructor(private container: HTMLElement, private api: ImageApi,
    private report: (state: ViewState) => void) {}

  update(source: Source | undefined, active: boolean) {
    this.active = active;
    if (!active) { window.clearTimeout(this.timer); return; }
    if (this.desired?.key !== source?.key) {
      this.desiredAt = performance.now();
      if (source && this.displayedKey !== source.key) {
        const quality = lane(source);
        if (!this.inFlight[quality] && this.lastRequested[quality] === source.key) {
          delete this.lastRequested[quality];
        }
      }
    }
    this.desired = source;
    if (this.image && source) this.image.alt = source.name;
    if (!source) {
      this.generation++;
      this.lastRequested = {};
      this.container.replaceChildren();
      this.current?.release();
      this.current = undefined;
      this.image = undefined;
      this.displayedKey = undefined;
      this.report({ ready: false });
    }
    this.schedule();
  }

  close() {
    this.ended = true;
    window.clearTimeout(this.timer);
    this.current?.release();
    this.container.replaceChildren();
    this.current = undefined;
  }

  private schedule() {
    window.clearTimeout(this.timer);
    const desired = this.desired;
    if (this.ended || !this.active || !desired || this.displayedKey === desired.key) return;
    let source = desired;
    if (!this.image && 'initialDraft' in desired && desired.initialDraft && !desired.draft) {
      const key = 'initial:' + desired.key;
      if (this.lastRequested.draft !== key) {
        source = { ...desired, key, draft: desired.initialDraft, firstFor: desired.key };
      } else if (this.inFlight.draft) return;
    }
    const quality = lane(source);
    if (this.inFlight[quality] || this.lastRequested[quality] === source.key) return;
    const delay = quality === 'draft'
      ? Math.max(0, draftIntervalMs - (performance.now() - this.startedAt))
      : this.image ? Math.max(0, settleMs - (performance.now() - this.desiredAt)) : 0;
    this.timer = window.setTimeout(() => void this.render(source), delay);
  }

  private async render(source: Source) {
    const generation = this.generation;
    const quality = lane(source);
    const isDraft = quality === 'draft';
    this.inFlight[quality] = true;
    if (isDraft) this.startedAt = performance.now();
    this.lastRequested[quality] = source.key;
    let lease: Lease | undefined;
    try {
      if ('selection' in source) lease = acquireEditorAsset(this.api, source.selection);
      else {
        const pending = this.api.editorOpenCanvasImage({
          projectId: source.projectId, targetId: source.targetId, viewId: source.viewId,
          inputPort: source.inputPort, pixelReadable: source.pixelReadable,
          draft: source.draft ?? source.initialDraft, previewEdge: isDraft ? source.draftEdge : source.previewEdge,
        });
        lease = { pending, release: () => releaseReply(this.api, pending) };
      }
      const reply = await lease.pending;
      if (!reply.ok && reply.error.code === 'PREVIEW_SUPERSEDED') {
        delete this.lastRequested[quality];
        return;
      }
      if (!reply.ok) throw new Error(reply.error.message);
      if (this.ended || this.generation !== generation) return;
      const decoded = new Image();
      decoded.alt = source.name;
      decoded.draggable = false;
      if ('pixelReadable' in source && source.pixelReadable) decoded.crossOrigin = 'anonymous';
      decoded.src = reply.value.src;
      await decoded.decode();
      const desired = this.desired;
      if (this.ended || !this.active || this.generation !== generation || !desired ||
          (desired.key !== source.key && !('firstFor' in source && source.firstFor === desired.key && !this.image) &&
            !(isDraft && lane(desired) === 'draft' && desired.family === source.family &&
              this.displayedKey !== desired.key))) return;
      decoded.className = 'alpha-checker';
      decoded.alt = desired.name;
      decoded.style.setProperty('--editor-image-aspect', String(decoded.naturalWidth / decoded.naturalHeight));
      this.container.replaceChildren(decoded);
      this.image = decoded;
      this.displayedKey = source.key;
      const previous = this.current;
      this.current = lease;
      lease = undefined;
      previous?.release();
      const frame = 'frame' in reply.value ? reply.value.frame as EditorFrame | undefined : undefined;
      this.report({ ready: true, src: decoded.src, frame, aspect: decoded.naturalWidth / decoded.naturalHeight });
    } catch (error) {
      if (!isDraft && !this.ended && this.desired?.key === source.key) {
        this.report({ ready: !!this.image, src: this.image?.src, error: error instanceof Error ? error.message : 'Could not load the image.' });
      }
    } finally {
      lease?.release();
      if (this.lastRequested[quality] === source.key && (!this.active || (this.desired?.key !== source.key &&
          !('firstFor' in source && source.firstFor === this.desired?.key)))) {
        delete this.lastRequested[quality];
      }
      this.inFlight[quality] = false;
      this.schedule();
    }
  }
}

export function usePipelineView(source?: Source, active = true) {
  const output = useRef<HTMLDivElement>(null);
  const renderer = useRef<ViewRenderer>(undefined);
  const [state, report] = useState<ViewState>({ ready: false });
  useLayoutEffect(() => {
    const api = window.forge?.project;
    if (!output.current || !api) return;
    const view = new ViewRenderer(output.current, api, report);
    renderer.current = view;
    return () => { renderer.current = undefined; view.close(); };
  }, []);
  useLayoutEffect(() => {
    renderer.current?.update(source, active);
  }, [source?.key, source?.name, active]);
  return { output, ...state };
}

import { Component, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export const plainWheelPause = 160;

export function isPlainBackWheel(event: WheelEvent) {
  return event.altKey && event.deltaY > Math.abs(event.deltaX) && !event.metaKey && !event.shiftKey && !event.ctrlKey;
}

class PlainErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) return <p role="alert">This panel could not load. Return to Space.</p>;
    return this.props.children;
  }
}

export function PlainPane({ id, title, site, assetVersion, mediaDrop, onWheelBack, wheelEnabled, onDirty, children }: {
  id: string;
  title: string;
  site: boolean;
  assetVersion?: string;
  mediaDrop?: boolean;
  onWheelBack: () => void;
  wheelEnabled: boolean;
  onDirty: (id: string, dirty: boolean) => void;
  children: (reportDirty: (dirty: boolean) => void) => ReactNode;
}) {
  const pane = useRef<HTMLElement>(null);
  const [draggingMedia, setDraggingMedia] = useState(false);
  const lastBackWheel = useRef(-Infinity);
  const leftAlt = useRef(false);
  const reportDirty = useCallback((dirty: boolean) => onDirty(id, dirty), [id, onDirty]);
  useLayoutEffect(() => {
    pane.current?.focus({ preventScroll: true });
  }, [assetVersion]);
  useEffect(() => () => reportDirty(false), [reportDirty]);

  useEffect(() => {
    const trackAlt = (event: KeyboardEvent) => {
      if (event.code === 'AltLeft') leftAlt.current = event.type === 'keydown';
    };
    const reset = () => { leftAlt.current = false; };
    window.addEventListener('keydown', trackAlt, true);
    window.addEventListener('keyup', trackAlt, true);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('keydown', trackAlt, true);
      window.removeEventListener('keyup', trackAlt, true);
      window.removeEventListener('blur', reset);
    };
  }, []);

  useEffect(() => {
    const boundary = pane.current;
    if (!boundary || !wheelEnabled) return;
    const wheel = (event: WheelEvent) => {
      if (!leftAlt.current || !isPlainBackWheel(event) || !(event.target instanceof Element) ||
        event.target.closest('dialog, [role="dialog"], [role="menu"]')) return;
      event.preventDefault();
      event.stopPropagation();
      const now = performance.now();
      const newGesture = now - lastBackWheel.current >= plainWheelPause;
      lastBackWheel.current = now;
      if (newGesture) onWheelBack();
    };
    const path = document.querySelector('.window-breadcrumbs');
    boundary.addEventListener('wheel', wheel, { capture: true, passive: false });
    path?.addEventListener('wheel', wheel as EventListener, { capture: true, passive: false });
    return () => {
      boundary.removeEventListener('wheel', wheel, true);
      path?.removeEventListener('wheel', wheel as EventListener, true);
    };
  }, [onWheelBack, wheelEnabled]);

  return <section ref={pane} className="plain-workbench plain" aria-label={title} data-plain-id={id} tabIndex={-1}
    data-forge-file-drop={mediaDrop ? id : undefined}
    data-dragging-media={mediaDrop && draggingMedia || undefined}
    onDragOver={event => {
      if (!mediaDrop || !event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setDraggingMedia(true);
    }}
    onDragLeave={event => {
      const next = event.relatedTarget;
      if (!(next instanceof Node) || !event.currentTarget.contains(next)) setDraggingMedia(false);
    }}
    onDrop={() => setDraggingMedia(false)}>
    <div className={site ? 'plain-content site-shell' : 'plain-content'}>
      <PlainErrorBoundary key={id}>{children(reportDirty)}</PlainErrorBoundary>
    </div>
  </section>;
}

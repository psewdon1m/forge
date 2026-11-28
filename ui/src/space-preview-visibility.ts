import { useCallback, useState } from 'react';

type Listener = (near: boolean) => void;
const viewports = new WeakMap<Element, {
  observer: IntersectionObserver;
  listeners: Map<Element, Listener>;
}>();

function observePreview(root: Element, element: HTMLElement, listener: Listener) {
  let viewport = viewports.get(root);
  if (!viewport) {
    const listeners = new Map<Element, Listener>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting);
    }, { root, rootMargin: '240px' });
    viewport = { observer, listeners };
    viewports.set(root, viewport);
  }
  const { observer, listeners } = viewport;
  listeners.set(element, listener);
  observer.observe(element);
  return () => {
    observer.unobserve(element);
    listeners.delete(element);
    if (!listeners.size) {
      observer.disconnect();
      viewports.delete(root);
    }
  };
}

export function useSpacePreviewVisibility(enabled: boolean) {
  const [visibility, setVisibility] = useState({ near: false, visited: false });
  const observe = useCallback((element: HTMLDivElement | null) => {
    const root = enabled && element?.closest('.react-flow');
    if (!root || !element) return;
    return observePreview(root, element, near => setVisibility(previous => previous.near === near
      ? previous : { near, visited: near || previous.visited }));
  }, [enabled]);
  return { ...visibility, observe };
}

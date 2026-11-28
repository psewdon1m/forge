import { useEffect, useRef, useState } from 'react';

export function SiteCardPreview({ projectId, nodeId, address, visible }: {
  projectId: string; nodeId: string; address?: string; visible: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<string>();

  useEffect(() => {
    const api = window.forge?.project;
    const element = host.current;
    setFrame(undefined);
    if (!api || !projectId || !address || !visible || !element) return;
    let active = true;
    let intersecting = false;
    let reading = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (!active || !intersecting || reading || document.visibilityState !== 'visible') return;
      reading = true;
      try {
        const reply = await api.sitePreview({ projectId, nodeId });
        if (active && intersecting && reply.ok) setFrame(reply.value ?? undefined);
      } catch {
        // A new frame can be requested when the browser view becomes available.
      } finally {
        reading = false;
        if (active && intersecting) timer = setTimeout(tick, 100);
      }
    };
    const observer = new IntersectionObserver(([entry]) => {
      intersecting = entry.isIntersecting;
      clearTimeout(timer);
      if (intersecting) void tick();
    }, { root: element.closest('.canvas') });
    observer.observe(element);
    const visibility = () => { clearTimeout(timer); void tick(); };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      active = false;
      observer.disconnect();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [address, nodeId, projectId, visible]);

  return <div ref={host} className="site-card-preview" aria-hidden="true">
    {frame && <img src={frame} alt="" draggable={false} />}
  </div>;
}

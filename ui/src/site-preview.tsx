import { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';

export function SiteCardPreview({ projectId, nodeId, address, visible, still = false }: {
  projectId: string; nodeId: string; address?: string; visible: boolean; still?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<{ image: string; playing?: boolean }>();
  const [command, setCommand] = useState(false);

  useEffect(() => {
    const api = window.forge?.project;
    const element = host.current;
    setFrame(undefined);
    if (!api || !projectId || !address || !visible || !element) return;
    let active = true;
    let intersecting = false;
    let reading = false;
    let attempts = 0;
    let captured = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (!active || !intersecting || reading || (still && (captured || attempts >= 20)) || document.visibilityState !== 'visible') return;
      reading = true;
      attempts++;
      try {
        const reply = await api.sitePreview({ projectId, nodeId, loaded: still });
        if (active && intersecting && reply.ok) {
          captured = Boolean(reply.value);
          setFrame(reply.value ?? undefined);
        }
      } catch {
        // A new frame can be requested when the browser view becomes available.
      } finally {
        reading = false;
        if (active && intersecting && !(still && captured)) timer = setTimeout(tick, still ? 400 : 100);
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
  }, [address, nodeId, projectId, still, visible]);

  return <div ref={host} className="site-card-preview">
    {frame && <img src={frame.image} alt="" draggable={false} />}
    {!still && frame?.playing !== undefined && <button type="button" className="site-preview-playback nodrag nopan" disabled={command}
      aria-label={frame.playing ? 'Pause Web video' : 'Play Web video'} onClick={event => {
        event.stopPropagation();
        const api = window.forge?.project;
        if (!api) return;
        const action = frame.playing ? 'pause' : 'play';
        setCommand(true);
        void api.sitePreviewPlayback({ projectId, nodeId, action }).catch(() => {}).finally(() => setCommand(false));
      }}>{frame.playing ? <Pause size={14} /> : <Play size={14} />}</button>}
  </div>;
}

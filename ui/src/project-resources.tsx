import { useEffect, useState } from 'react';
import { formatBytes } from './byte-size';
import type { ProjectResourceUsage } from './project-api';

const percent = new Intl.NumberFormat(undefined, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function SpaceProjectResources({ projectId }: { projectId: string }) {
  const [usage, setUsage] = useState<ProjectResourceUsage>();
  const [fps, setFps] = useState<number>();
  useEffect(() => {
    const api = window.forge?.project;
    if (!api?.resources) return;
    let active = true;
    let pending = false;
    async function refresh() {
      if (!active || pending || document.hidden) return;
      pending = true;
      try {
        const result = await api!.resources({ projectId });
        if (active && result.ok) setUsage(result.value);
      } catch {
        // The workspace can continue when its resource sample is unavailable.
      } finally {
        pending = false;
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 2_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [projectId]);

  useEffect(() => {
    let frame: number | undefined;
    let startedAt: number | undefined;
    let frames = 0;

    function measure(now: number) {
      if (startedAt === undefined) startedAt = now;
      else {
        frames++;
        const elapsed = now - startedAt;
        if (elapsed >= 1_000) {
          setFps(Math.round(frames * 1_000 / elapsed));
          startedAt = now;
          frames = 0;
        }
      }
      frame = window.requestAnimationFrame(measure);
    }

    function syncVisibility() {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      startedAt = undefined;
      frames = 0;
      setFps(undefined);
      frame = document.hidden ? undefined : window.requestAnimationFrame(measure);
    }

    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', syncVisibility);
    };
  }, []);

  const responsiveness = fps === undefined ? 'Measuring' : fps >= 50 ? 'Smooth' : fps >= 30 ? 'Slow' : 'Very slow';
  return <div className="space-project-resources" role="group" aria-label="Active project resource usage">
    <div>CPU {usage?.cpuPercent == null ? '—' : percent.format(usage.cpuPercent / 100)}</div>
    <div>RAM {formatBytes(usage?.ramBytes)}</div>
    <div>Disk {usage?.disk?.partial ? '≥ ' : ''}{formatBytes(usage?.disk?.bytes)}</div>
    <div className="canvas-performance">
      <span className="canvas-performance-dot" data-state={responsiveness} role="img" aria-label={responsiveness} />
      <span>{fps ?? '—'} FPS</span>
    </div>
  </div>;
}

import { useEffect, useState } from 'react';
import type { ProjectResourceUsage } from './project-api';

const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'] as const;
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat(undefined, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });

function formatBytes(bytes: number | null | undefined) {
  if (bytes == null) return '—';
  const unit = bytes > 0 ? Math.min(units.length - 1, Math.floor(Math.log2(bytes) / 10)) : 0;
  return number.format(bytes / 1024 ** unit) + ' ' + units[unit];
}

export function SpaceProjectResources({ projectId }: { projectId: string }) {
  const [usage, setUsage] = useState<ProjectResourceUsage>();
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

  return <div className="space-project-resources" role="group" aria-label="Active project resource usage">
    <div>CPU {usage?.cpuPercent == null ? '—' : percent.format(usage.cpuPercent / 100)}</div>
    <div>RAM {formatBytes(usage?.ramBytes)}</div>
    <div>Disk {usage?.disk?.partial ? '≥ ' : ''}{formatBytes(usage?.disk?.bytes)}</div>
  </div>;
}

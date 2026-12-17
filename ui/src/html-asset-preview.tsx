import { useEffect, useState } from 'react';
import type { AssetSelection } from './project-api';

export function HtmlAssetPreview({ projectId, nodeId, versionId, name, expanded = false }: AssetSelection & {
  name: string; expanded?: boolean;
}) {
  const [src, setSrc] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    const api = window.forge?.project;
    if (!api) return;
    let active = true;
    let resource: string | undefined;
    setSrc(undefined);
    setError(undefined);
    void api.htmlPreview({ projectId, nodeId, versionId }).then(reply => {
      if (!reply.ok) {
        if (active) setError(reply.error.message);
        return;
      }
      resource = reply.value;
      if (active) setSrc(resource);
      else void api.htmlRelease(resource).catch(() => {});
    }).catch(() => { if (active) setError('Could not open the HTML preview.'); });
    return () => {
      active = false;
      if (resource) void api.htmlRelease(resource).catch(() => {});
    };
  }, [nodeId, projectId, versionId]);
  const frame = src ? <iframe className="html-asset-preview nodrag nopan nowheel" sandbox="allow-scripts"
    referrerPolicy="no-referrer" title={name + ' · HTML preview'} src={src} />
    : error ? <p role="alert">{error}</p> : <p role="status">Opening HTML…</p>;
  return expanded ? <div className="html-asset-plain">{frame}</div> : frame;
}

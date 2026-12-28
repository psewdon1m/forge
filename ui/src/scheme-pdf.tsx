import { renderToStaticMarkup } from 'react-dom/server';
import { imageFormat } from './data-links';
import type { SchemeDocument } from './project-api';
import { SchemePreview, schemeBounds } from './scheme-canvas';

export async function exportSchemePdf(input: { projectId: string; nodeId: string; baseRevision: number; agentRequestId?: string; destination?: string }, document: SchemeDocument) {
  const bounds = schemeBounds(document);
  const api = window.forge?.project;
  if (!api || !bounds || !Number.isFinite(bounds.width + bounds.height)) return 'Add something to the Schematic before exporting.';
  const margin = Math.max(24, Math.max(bounds.width, bounds.height) * .04);
  const width = bounds.width + margin * 2;
  const height = bounds.height + margin * 2;
  const scale = Math.min(1, 12_000 / Math.max(width, height));
  const pictures = new Set(document.elements.flatMap(({ asset }) => asset &&
    (imageFormat(asset.format) || asset.format === 'svg' || asset.format === 'svgz') ? [asset.versionId] : []));
  const paper = { width: Math.max(1, Math.ceil(width * scale)), height: Math.max(1, Math.ceil(height * scale)), margin, pictures };
  const svg = renderToStaticMarkup(<SchemePreview document={document} print={paper} />);
  const reply = await api.schemeExportPdf({ ...input, width: paper.width, height: paper.height, svg });
  return reply.ok ? reply.value ? undefined : 'Export canceled.' : reply.error.message;
}

import type { AssetFormat, AssetPreview } from './project-api';

export function vectorFormat(format: AssetFormat) {
  return format === 'svg' || format === 'svgz' || format === 'pdf' || format === 'ai' || format === 'eps';
}

export async function visualPreview(
  preview: AssetPreview,
  signal: AbortSignal,
  edge: number,
): Promise<string | undefined> {
  signal.throwIfAborted();
  if (preview.kind === 'image') return preview.src;
  if (preview.kind === 'svg') return 'data:image/svg+xml;base64,' + preview.base64;
  if (preview.kind === 'pdf') {
    const { renderPdfPreview } = await import('./metadata-pdf-preview');
    const raw = atob(preview.base64);
    const bytes = new Uint8Array(raw.length);
    for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index);
    return renderPdfPreview(bytes, signal, edge);
  }
}

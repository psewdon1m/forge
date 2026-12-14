import type { MetadataPreview } from './project-api';

export type FileThumbnail = Extract<MetadataPreview, { kind: 'text' | 'table' }> | { kind: 'image'; src: string; label: string };

export function previewBytes(base64: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < bytes.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function fontThumbnail(base64: string, signal: AbortSignal) {
  const face = await new FontFace('FilePreviewSample', previewBytes(base64)).load();
  signal.throwIfAborted();
  document.fonts.add(face);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 400;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.fillStyle = '#161616';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.font = '132px FilePreviewSample';
    context.fillText('Aa', 160, 162, 290);
    context.font = '66px FilePreviewSample';
    context.fillText('0123', 160, 275, 290);
    return canvas.toDataURL('image/png');
  } finally {
    document.fonts.delete(face);
  }
}

export async function fileThumbnail(preview: MetadataPreview, signal: AbortSignal): Promise<FileThumbnail | undefined> {
  switch (preview.kind) {
    case 'image': return { ...preview, label: 'File preview' };
    case 'svg': return { kind: 'image', src: 'data:image/svg+xml;base64,' + preview.base64, label: 'Vector preview' };
    case 'pdf': {
      const { renderPdfPreview } = await import('./metadata-pdf-preview');
      const src = await renderPdfPreview(previewBytes(preview.base64), signal);
      return src ? { kind: 'image', src, label: 'First page preview' } : undefined;
    }
    case 'font': {
      const src = await fontThumbnail(preview.base64, signal);
      return src ? { kind: 'image', src, label: 'Font sample' } : undefined;
    }
    default: return preview;
  }
}

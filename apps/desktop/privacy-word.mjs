import { withDocumentRenderer } from './document-renderer.mjs';

export function renderPrivacyWordPages(rendererDirectory, source, sha256, render, deadline) {
  const timeout = AbortSignal.timeout(60_000);
  const signal = deadline ? AbortSignal.any([timeout, deadline]) : timeout;
  return withDocumentRenderer(rendererDirectory, 'docx-preview.html', source, async ({ size, evaluate, capture }) => {
    function invoke(method, args) {
      return evaluate('window.privateDocx.' + method + '(...' + JSON.stringify(args) + ')');
    }
    const count = await invoke('open', [size]);
    return render(count, async (page, format, regions) => {
      const { rect, widthMpt, heightMpt } = await invoke('page', [page]);
      const captureImage = await capture(rect);
      if (captureImage.isEmpty()) throw new Error('The Word page could not be captured.');
      const { width, height, bytes, preview } = await invoke('raster', [captureImage.toPNG().toString('base64'), regions ?? [], format === 'review']);
      return { width, height, widthMpt, heightMpt, pixels: bytes, preview };
    }, signal);
  }, { label: 'Privacy Word rendering', timeout: 25_000, signal, temporarySourceSha256: sha256,
    viewport: { width: 1520, height: 1160, useContentSize: true, frame: false } });
}

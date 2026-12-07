import { withDocumentRenderer } from './document-renderer.mjs';

export const staticSvgFormats = ['svg', 'svgz'];

export async function renderStaticSvg(rendererDirectory, source, stagedSha256, { width, height }, signal) {
  return withDocumentRenderer(rendererDirectory, 'privacy-svg.html', source, async ({ size, evaluate }) => {
    const rgb = await evaluate('window.renderPrivacySvg(...' + JSON.stringify([size, width, height]) + ')');
    if (!(rgb instanceof Uint8Array) || rgb.byteLength !== width * height * 3) {
      throw Object.assign(new Error('The raster did not match the complete SVG viewport.'), { code: 'RENDER_MISMATCH' });
    }
    return { width, height, widthMpt: width * 750, heightMpt: height * 750, pixels: Buffer.from(rgb) };
  }, { label: 'Private SVG', timeout: 15_000, signal, temporarySourceSha256: stagedSha256 });
}

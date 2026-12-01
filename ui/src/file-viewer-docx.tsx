import { useRef, type RefObject } from 'react';
import { DocxEditor, useDocxEditor, useDocxSource, useOpenFailure } from '@docx-editor.dev/react';
import '@docx-editor.dev/core/styles/editor.css';
import { useDocumentZoomWheel, zoomWordDocument } from './document-zoom';

function DocumentPages({ viewport }: { viewport: RefObject<HTMLElement | null> }) {
  const editor = useDocxEditor();
  const { failure, message } = useOpenFailure();
  useDocumentZoomWheel(viewport, factor => zoomWordDocument(editor, factor), Boolean(editor && !failure));
  if (failure) return <p role="alert">{message ?? 'Could not render this Word document.'}</p>;
  return <>
    <DocxEditor.FontNotice />
    <DocxEditor.Viewport>
      <DocxEditor.Content />
    </DocxEditor.Viewport>
    <DocxEditor.Loading overlay />
  </>;
}

export default function DocxViewer({ src }: { src: string }) {
  const viewport = useRef<HTMLElement>(null);
  const { document: bytes, error } = useDocxSource(src);
  if (error) return <p role="alert">Could not read this Word document.</p>;
  return <section ref={viewport} className="file-viewer-docx" aria-label="Word document">
    <DocxEditor.Root document={bytes} mode="view">
      <DocumentPages viewport={viewport} />
    </DocxEditor.Root>
  </section>;
}

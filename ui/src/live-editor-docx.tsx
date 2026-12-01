import { useRef } from 'react';
import { DocxEditor, type DocxEditorRef } from '@docx-editor.dev/react';
import '@docx-editor.dev/core/styles/editor.css';
import { useDocumentZoomWheel, zoomWordDocument } from './document-zoom';
import type { PublishDocument } from './live-editor';

export default function WordEditor({ bytes, title, publish }: {
  bytes: ArrayBuffer; title: string; publish: PublishDocument;
}) {
  const editor = useRef<DocxEditorRef>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const changeId = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  useDocumentZoomWheel(viewport, factor => zoomWordDocument(editor.current?.getEditor(), factor));
  return <div ref={viewport} className="live-docx" aria-label="DOCX editor">
    <DocxEditor ref={editor} document={bytes} title={title} mode="edit" menu={false} navigation={false}
      onChange={() => {
        const id = ++changeId.current;
        const active = editor.current;
        if (!active) return;
        void publish(async () => {
          const next = queue.current.then(() => id === changeId.current ? active.save() : null);
          queue.current = next.catch(() => {});
          const result = await next;
          if (result && id === changeId.current) return new Uint8Array(result);
        });
      }} />
  </div>;
}

import { useRef } from 'react';
import { DocxEditor, type DocxEditorRef } from '@docx-editor.dev/react';
import '@docx-editor.dev/core/styles/editor.css';
import { useDocumentZoomWheel, zoomWordDocument } from './document-zoom';
import type { PublishDocument } from './live-editor';

export async function editWord(bytes: ArrayBuffer, find?: string, text?: string) {
  const { createDocxEditor } = await import('@docx-editor.dev/core');
  const container = document.createElement('div');
  container.style.cssText = 'position:fixed;visibility:hidden;width:960px;height:720px;pointer-events:none';
  document.body.append(container);
  const editor = createDocxEditor({ container, mode: 'edit' });
  try {
    editor.load(bytes);
    if (find === undefined) {
      const paragraphs = editor.getParagraphs();
      return { paragraphs: paragraphs.slice(0, 500).map(item => item.acceptedText), count: paragraphs.length };
    }
    if (!find || typeof text !== 'string') throw new Error('Supply the text to find and its replacement.');
    const result = editor.exec({ type: 'replaceAllMatches', query: find, text, matchCase: true });
    if (!result.ok || !result.changed) throw new Error('No editable matches found.');
    return { bytes: new Uint8Array(await editor.save()) };
  } finally {
    editor.destroy();
    container.remove();
  }
}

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

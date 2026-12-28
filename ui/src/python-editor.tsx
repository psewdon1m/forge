import { useEffect, useRef, useState } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, toggleComment } from '@codemirror/commands';
import { bracketMatching, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { python } from '@codemirror/lang-python';
import { search, searchKeymap } from '@codemirror/search';
import { tags } from '@lezer/highlight';
import type { PublishEditor } from './live-editor';

const colors = HighlightStyle.define([
  { tag: tags.keyword, color: '#d3a5f6' },
  { tag: [tags.string, tags.regexp], color: '#a6d79a' },
  { tag: [tags.number, tags.bool, tags.null], color: '#f4b983' },
  { tag: [tags.function(tags.variableName), tags.definition(tags.variableName)], color: '#88cefa' },
  { tag: tags.comment, color: '#98aaba', fontStyle: 'italic' },
  { tag: tags.operator, color: '#81dfd6' },
]);
const theme = EditorView.theme({
  '.cm-gutters': { backgroundColor: '#252e39', color: '#91a2b4', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 12px 0 8px' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: '#35414e' },
  '.cm-content': { caretColor: 'white', padding: '8px 0' },
  '.cm-cursor': { borderLeftColor: '#fff' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: '#415e85' },
}, { dark: true });

export default function PythonEditor({ initial, name, publish, onDirty }: {
  initial: string; name: string; publish: PublishEditor; onDirty: (dirty: boolean) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const saved = useRef(initial);
  const pending = useRef(false);
  const callbacks = useRef({ publish, onDirty });
  callbacks.current = { publish, onDirty };
  const [status, setStatus] = useState('Files ready');
  const [cursor, setCursor] = useState('1:1');

  async function save() {
    const editor = view.current;
    if (!editor || pending.current) return;
    const text = editor.state.sliceDoc();
    pending.current = true;
    setStatus('Saving…');
    const result = await callbacks.current.publish({ kind: 'text', text });
    pending.current = false;
    if (view.current !== editor) return;
    if (result) saved.current = text;
    const dirty = editor.state.sliceDoc() !== saved.current;
    callbacks.current.onDirty(dirty);
    setStatus(!result ? 'Save failed' : dirty ? 'Modified' : 'Files ready');
  }

  useEffect(() => {
    const editor = new EditorView({
      parent: container.current!,
      state: EditorState.create({
        doc: initial,
        extensions: [
          python(), history(), lineNumbers(), drawSelection(), highlightActiveLine(), highlightActiveLineGutter(),
          bracketMatching(), indentOnInput(), indentUnit.of('    '), EditorState.tabSize.of(4),
          syntaxHighlighting(colors), theme, search({ top: true }),
          EditorView.contentAttributes.of({ 'aria-label': 'Python code', spellcheck: 'false' }),
          keymap.of([
            { key: 'Mod-s', run: () => { void save(); return true; } },
            { key: 'Mod-/', run: toggleComment }, indentWithTab, ...searchKeymap, ...historyKeymap, ...defaultKeymap,
          ]),
          EditorView.updateListener.of(update => {
            if (update.docChanged) {
              const dirty = pending.current || update.state.sliceDoc() !== saved.current;
              callbacks.current.onDirty(dirty);
              if (!pending.current) setStatus(dirty ? 'Modified' : 'Files ready');
            }
            const position = update.state.selection.main.head;
            const line = update.state.doc.lineAt(position);
            setCursor(line.number + ':' + (position - line.from + 1));
          }),
        ],
      }),
    });
    view.current = editor;
    editor.focus();
    return () => { view.current = null; editor.destroy(); };
  }, [initial]);

  return <section className="python-editor" aria-label="Python Editor">
    <header><strong>{name}</strong>
      <button type="button" onClick={() => void save()} data-help="Save this Python file to Editor Files (Ctrl+S).">Save</button>
    </header>
    <div ref={container} className="python-buffer" />
    <footer>{cursor} · Python · {status}</footer>
  </section>;
}

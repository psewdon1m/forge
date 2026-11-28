import { createContext, useContext, useRef, useState } from 'react';

export const EditorLivePreview = createContext<(change?: () => void) => void>(() => {});

export function useEditorRangeDraft(value: number, onChange: (next: number) => void) {
  const preview = useContext(EditorLivePreview);
  const latest = useRef<number>(undefined);
  const [draft, setDraft] = useState<number>();
  function clear() {
    if (latest.current !== undefined) preview();
    latest.current = undefined;
    setDraft(undefined);
  }
  function commit() {
    const next = latest.current;
    clear();
    if (next !== undefined && next !== value) onChange(next);
  }
  function update(next: number) {
    latest.current = next;
    setDraft(next);
    if (next !== value) preview(() => onChange(next));
    else preview();
  }
  return { value: draft ?? value, clear, commit, update };
}

import type { CSSProperties } from 'react';
import { resetEditorControl } from './editor-reset';
import type { EditorRgbaMask } from './project-api';

const names = ['Red', 'Green', 'Blue', 'Alpha'];
const colors = ['#ae3542', '#26754d', '#315eb4', '#68646c'];

export function EditorRgbaChannels({ label, caption = 'Channels', value, initial, onChange }: {
  label: string; caption?: string; value: EditorRgbaMask; initial: EditorRgbaMask; onChange: (channels: EditorRgbaMask) => void;
}) {
  function change(index: number, enabled: boolean) {
    const next = [...value] as EditorRgbaMask;
    next[index] = enabled;
    onChange(next);
  }
  return <div className="editor-inspector-row"><span>{caption}</span>
    <div className="editor-rgba-channels" role="group" aria-label={label}>
      {names.map((name, index) => <button type="button" key={name} aria-label={name} aria-pressed={value[index]}
        style={{ '--channel-color': colors[index] } as CSSProperties}
        {...resetEditorControl(() => change(index, initial[index]))}
        onClick={() => change(index, !value[index])}>{name[0]}</button>)}
    </div>
  </div>;
}

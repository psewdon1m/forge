import { useContext } from 'react';
import { EditorLivePreview, useEditorRangeDraft } from './editor-live-preview';
import { resetEditorNumber, resetEditorRange } from './editor-reset';

type Field = {
  label: string; value: number; initial: number; min: number; max: number;
  step?: number; onChange: (value: number) => void;
};

const round = (value: number) => Number(value.toFixed(3));

export function EditorNumberField({ label, value, initial, min, max, step = .01, onChange }: Field) {
  const preview = useContext(EditorLivePreview);
  return <input type="number" aria-label={label} min={min} max={max} step={step} defaultValue={round(value)} key={value}
    {...resetEditorNumber(value, initial, onChange, String(round(value)))}
    onChange={event => {
      const next = event.currentTarget.valueAsNumber;
      if (Number.isFinite(next) && next >= min && next <= max) preview(() => onChange(round(next)));
    }}
    onBlur={event => {
      const field = event.currentTarget;
      const entered = field.valueAsNumber;
      const next = Number.isFinite(entered) ? Math.min(max, Math.max(min, round(entered))) : value;
      preview();
      field.value = String(round(next));
      if (Math.abs(next - value) >= .0001) onChange(next);
    }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />;
}

export function EditorAmount(props: Field) {
  const { label, value, initial, min, max, step = .01, onChange } = props;
  const range = useEditorRangeDraft(value, onChange);
  return <div className="editor-inspector-row"><span>{label}</span>
    <div className="editor-channel">
      <input type="range" aria-label={label + ' slider'} min={min} max={max} step={step} value={range.value}
        {...resetEditorRange(value, initial, onChange, range.clear)}
        onChange={event => range.update(event.currentTarget.valueAsNumber)} onPointerUp={range.commit} onKeyUp={range.commit}
        onPointerCancel={range.clear} onBlur={range.commit} />
      <EditorNumberField {...props} />
    </div>
  </div>;
}

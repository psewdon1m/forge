import { useEditorRangeDraft } from './editor-live-preview';
import type { EditorBlendMode, EditorMerge, EditorOperator } from './project-api';
import { resetEditorControl, resetEditorNumber, resetEditorRange } from './editor-reset';

export const defaultMerge: EditorMerge = { mode: 'normal', operator: 'over', additive: 0, alphaGain: 1, burnIn: 0, blend: 1 };

const modeGroups: { label: string; modes: EditorBlendMode[] }[] = [
  { label: 'General', modes: ['normal', 'screen', 'dissolve'] },
  { label: 'Darken', modes: ['darken', 'multiply', 'colorBurn', 'linearBurn', 'darkerColor'] },
  { label: 'Lighten', modes: ['lighten', 'colorDodge', 'linearDodge', 'lighterColor'] },
  { label: 'Contrast', modes: ['overlay', 'softLight', 'hardLight', 'vividLight', 'linearLight', 'pinLight'] },
  { label: 'Difference', modes: ['difference', 'exclusion'] },
  { label: 'Color', modes: ['hue', 'saturation', 'color', 'luminosity'] },
  { label: 'Math', modes: ['hypotenuse', 'geometric'] },
];
const operators: EditorOperator[] = ['over', 'in', 'heldOut', 'atop', 'xor', 'conjoint', 'disjoint', 'mask', 'stencil', 'under'];
const label = (value: string) => value === 'xor' ? 'XOr' :
  value[0].toUpperCase() + value.slice(1).replace(/[A-Z]/g, letter => ' ' + letter);

function MergeAmount({ name, value, initial, max, disabled, onChange }: {
  name: string; value: number; initial: number; max: number; disabled: boolean; onChange: (value: number) => void;
}) {
  const range = useEditorRangeDraft(value, onChange);
  return <div className="editor-inspector-row"><span>{name}</span>
    <div className="editor-channel">
      <input type="range" aria-label={name + ' slider'} min={0} max={max} step={.01} value={range.value} disabled={disabled}
        {...resetEditorRange(value, initial, onChange, range.clear)}
        onChange={event => range.update(event.currentTarget.valueAsNumber)} onPointerUp={range.commit} onKeyUp={range.commit}
        onPointerCancel={range.clear} onBlur={range.commit} />
      <input type="number" aria-label={name} min={0} max={max} step={.01} defaultValue={value} key={value} disabled={disabled}
        {...resetEditorNumber(value, initial, onChange)}
        onBlur={event => {
          const field = event.currentTarget;
          const next = Number.isFinite(field.valueAsNumber) ? Math.min(max, Math.max(0, field.valueAsNumber)) : value;
          field.value = String(next);
          if (next !== value) onChange(next);
        }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
    </div>
  </div>;
}

export function MergeInspector({ value, locked, onChange }: { value: EditorMerge; locked: boolean; onChange: (value: EditorMerge) => void }) {
  return <fieldset disabled={locked} className="editor-inspector editor-merge-inspector nodrag nopan nokey nowheel">
    <label className="editor-inspector-row">Apply Mode
      <select aria-label="Apply Mode" value={value.mode}
        {...resetEditorControl(() => onChange({ ...value, mode: defaultMerge.mode }))}
        onChange={event => onChange({ ...value, mode: event.currentTarget.value as EditorBlendMode })}>
        {modeGroups.map(group => <optgroup key={group.label} label={group.label}>
          {group.modes.map(mode => <option key={mode} value={mode}>{label(mode)}</option>)}
        </optgroup>)}
      </select>
    </label>
    <label className="editor-inspector-row">Operator
      <select aria-label="Operator" value={value.operator}
        {...resetEditorControl(() => onChange({ ...value, operator: defaultMerge.operator }))}
        onChange={event => onChange({ ...value, operator: event.currentTarget.value as EditorOperator })}>
        {operators.map(operator => <option key={operator} value={operator}>{label(operator)}</option>)}
      </select>
    </label>
    {([
      ['Subtractive/Additive', 'additive', 1], ['Alpha Gain', 'alphaGain', 4],
      ['Burn In', 'burnIn', 1], ['Blend', 'blend', 1],
    ] as const).map(([name, key, max]) => <MergeAmount key={key} name={name} value={value[key]} initial={defaultMerge[key]} max={max}
      disabled={key === 'additive' && value.mode !== 'normal'}
      onChange={number => onChange({ ...value, [key]: number })} />)}
  </fieldset>;
}

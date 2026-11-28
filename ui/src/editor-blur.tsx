import { EditorAmount } from './editor-amount';
import { EditorRgbaChannels } from './editor-rgba-channels';
import { resetEditorControl } from './editor-reset';
import type { EditorBlur, EditorBlurFilter } from './project-api';

export const defaultBlur: EditorBlur = {
  filter: 'fastGaussian', channels: [true, true, true, true],
  lockXy: true, sizeX: 1, sizeY: 1, passes: 4, blend: 1,
};

const filters: [EditorBlurFilter, string][] = [
  ['box', 'Box'], ['bartlett', 'Bartlett'], ['multiBox', 'Multi-box'],
  ['gaussian', 'Gaussian'], ['fastGaussian', 'Fast Gaussian'],
];

export function BlurInspector({ value, locked, onChange }: {
  value: EditorBlur; locked: boolean; onChange: (next: EditorBlur) => void;
}) {
  function lockAxes(lockXy: boolean) {
    onChange({ ...value, lockXy, sizeY: lockXy ? value.sizeX : value.sizeY });
  }
  return <fieldset disabled={locked} className="editor-inspector editor-blur-inspector nodrag nopan nokey nowheel">
    <label className="editor-inspector-row">Filter
      <select aria-label="Filter" value={value.filter}
        {...resetEditorControl(() => onChange({ ...value, filter: defaultBlur.filter }))}
        onChange={event => onChange({ ...value, filter: event.currentTarget.value as EditorBlurFilter })}>
        {filters.map(([filter, name]) => <option key={filter} value={filter}>{name}</option>)}
      </select>
    </label>
    <EditorRgbaChannels label="Blur channels" value={value.channels} initial={defaultBlur.channels}
      onChange={channels => onChange({ ...value, channels })} />
    <label className="editor-inspector-row">Lock X/Y
      <input className="editor-blur-lock" type="checkbox" aria-label="Lock X/Y" checked={value.lockXy}
        {...resetEditorControl(() => lockAxes(defaultBlur.lockXy))}
        onChange={event => lockAxes(event.currentTarget.checked)} />
    </label>
    <EditorAmount key={value.lockXy ? 'xy' : 'x'} label={value.lockXy ? 'Size (px)' : 'Size X (px)'}
      value={value.sizeX} initial={defaultBlur.sizeX} min={0} max={256} step={.1}
      onChange={sizeX => onChange({ ...value, sizeX, sizeY: value.lockXy ? sizeX : value.sizeY })} />
    {!value.lockXy && <EditorAmount label="Size Y (px)" value={value.sizeY} initial={defaultBlur.sizeY} min={0} max={256} step={.1}
      onChange={sizeY => onChange({ ...value, sizeY })} />}
    {value.filter === 'multiBox' && <EditorAmount label="Passes" value={value.passes} initial={defaultBlur.passes} min={1} max={6} step={1}
      onChange={passes => onChange({ ...value, passes: Math.round(passes) })} />}
    <EditorAmount label="Blend" value={value.blend} initial={defaultBlur.blend} min={0} max={1}
      onChange={blend => onChange({ ...value, blend })} />
  </fieldset>;
}

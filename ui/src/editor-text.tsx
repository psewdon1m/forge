import { useEffect, useState } from 'react';
import { useContext } from 'react';
import { EditorLivePreview, useEditorRangeDraft } from './editor-live-preview';
import type { EditorFontFamily, EditorFontStyle, EditorText } from './project-api';
import { EditorColorDialog, colorCss } from './editor-color';
import { resetEditorControl, resetEditorNumber, resetEditorRange } from './editor-reset';

export const defaultEditorText: EditorText = {
  content: '', font: 'sans-serif', weight: 700, slant: 'normal', color: [255, 255, 255, 255],
  size: .08, tracking: 1, lineSpacing: 1, hAnchor: 0, vAnchor: 0, hJustify: 0, vJustify: 0,
  direction: 'automatic', lineDirection: 'automatic', underline: false, strikethrough: false,
};

const fontWeights: Record<number, string> = {
  100: 'Thin', 200: 'Extra Light', 300: 'Light', 400: 'Regular', 500: 'Medium',
  600: 'Semibold', 700: 'Bold', 800: 'Extra Bold', 900: 'Black',
};
const styleKey = ({ weight, slant }: EditorFontStyle) => weight + ':' + slant;
const styleName = ({ weight, slant }: EditorFontStyle) =>
  slant === 'normal' ? fontWeights[weight] ?? String(weight) :
    (weight === 400 ? '' : (fontWeights[weight] ?? weight) + ' ') + (slant === 'italic' ? 'Italic' : 'Oblique');
const textEncoder = new TextEncoder();
let fontCatalog: Promise<EditorFontFamily[]> | undefined;

function loadFonts(projectId: string) {
  return fontCatalog ??= Promise.resolve(window.forge?.project.editorFonts({ projectId }))
    .then(reply => {
      if (reply?.ok) return reply.value;
      fontCatalog = undefined;
      return [];
    }, () => {
      fontCatalog = undefined;
      return [];
    });
}

function TextAmount({ name, value, initial, min, max, step, onChange }: {
  name: string; value: number; initial: number; min: number; max: number; step: number;
  onChange: (value: number) => void;
}) {
  const range = useEditorRangeDraft(value, onChange);
  const display = String(Number(value.toFixed(4)));
  return <div className="editor-inspector-row"><span>{name}</span>
    <div className="editor-channel">
      <input type="range" aria-label={name + ' slider'} min={min} max={max} step={step} value={range.value}
        {...resetEditorRange(value, initial, onChange, range.clear)}
        onChange={event => range.update(event.currentTarget.valueAsNumber)} onPointerUp={range.commit} onKeyUp={range.commit}
        onPointerCancel={range.clear} onBlur={range.commit} />
      <input type="number" aria-label={name} min={min} max={max} step={step} defaultValue={display} key={value}
        {...resetEditorNumber(value, initial, onChange, display)}
        onBlur={event => {
          const field = event.currentTarget;
          const entered = field.valueAsNumber;
          const next = Number.isFinite(entered) ? Math.min(max, Math.max(min, entered)) : value;
          field.value = String(Number(next.toFixed(4)));
          if (Math.abs(next - value) >= .00005) onChange(next);
        }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
    </div>
  </div>;
}

function AnchorButtons({ axis, value, onChange }: {
  axis: 'Horizontal' | 'Vertical'; value: number; onChange: (value: number) => void;
}) {
  const positions = axis === 'Horizontal' ? ['Left', 'Center', 'Right'] : ['Top', 'Center', 'Bottom'];
  return <div className="editor-inspector-row"><span>{axis} anchor</span>
    <div className="editor-text-buttons">
      {positions.map((label, index) => <button type="button" key={label}
        aria-label={axis + ' anchor ' + label.toLowerCase()} aria-pressed={value === index - 1}
        {...resetEditorControl(() => onChange(0))}
        onClick={() => onChange(index - 1)}>{label}</button>)}
    </div>
  </div>;
}

const amountFields = [
  ['Size', 'size', .005, .5, .001], ['Tracking', 'tracking', 0, 3, .01],
  ['Line spacing', 'lineSpacing', .25, 4, .01],
] as const;
const alignment = [
  ['Horizontal', 'hAnchor', 'hJustify'], ['Vertical', 'vAnchor', 'vJustify'],
] as const;

export function TextInspector({ value, projectId, locked, onChange }: {
  value: EditorText; projectId: string; locked: boolean; onChange: (settings: Partial<EditorText>) => void;
}) {
  const live = useContext(EditorLivePreview);
  const [fonts, setFonts] = useState<EditorFontFamily[]>([]);
  const [pickingColor, setPickingColor] = useState(false);
  const [contentError, setContentError] = useState(false);
  useEffect(() => {
    let active = true;
    void loadFonts(projectId).then(families => { if (active) setFonts(families); });
    return () => { active = false; };
  }, [projectId]);
  const family = fonts.find(font => font.name === value.font);
  const currentStyle = styleKey(value);
  const styles = family?.styles ?? [defaultEditorText, { weight: 400, slant: 'normal' }, { weight: 400, slant: 'italic' }] as EditorFontStyle[];
  const options = styles.some(style => styleKey(style) === currentStyle) ? styles : [value, ...styles];
  function textValue(field: HTMLTextAreaElement) {
    const content = field.value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '');
    const invalid = textEncoder.encode(content).length > 8192 || content.split('\n').length > 128;
    setContentError(invalid);
    return invalid ? undefined : content;
  }
  function commitText(field: HTMLTextAreaElement) {
    const content = textValue(field);
    live();
    if (content !== undefined) {
      field.value = content;
      if (content !== value.content) onChange({ content });
    }
  }
  return <fieldset disabled={locked} className="editor-inspector editor-text-inspector nodrag nopan nokey nowheel">
    <textarea key={value.content} aria-label="Text" aria-invalid={contentError} defaultValue={value.content}
      placeholder="Enter text" dir="auto" onBlur={event => commitText(event.currentTarget)}
      onChange={event => {
        const content = textValue(event.currentTarget);
        if (content !== undefined) live(() => onChange({ content }));
      }}
      {...resetEditorControl<HTMLTextAreaElement>(field => {
        field.value = '';
        setContentError(false);
        onChange({ content: '' });
      })}
      onKeyDown={event => { if (event.ctrlKey && event.key === 'Enter') event.currentTarget.blur(); }} />
    {contentError && <span role="status">Text supports up to 8 KiB and 128 lines.</span>}
    <label className="editor-inspector-row">Font
      <select aria-label="Font" value={value.font} {...resetEditorControl(() => onChange({ font: defaultEditorText.font }))}
        onChange={event => onChange({ font: event.currentTarget.value })}>
        <option value="sans-serif">System Sans</option>
        {!family && value.font !== 'sans-serif' && <option value={value.font}>{value.font} (unavailable)</option>}
        {fonts.filter(font => font.name !== 'sans-serif').map(font => <option key={font.name} value={font.name}>{font.name}</option>)}
      </select>
    </label>
    <label className="editor-inspector-row">Style
      <select aria-label="Style" value={currentStyle} {...resetEditorControl(() => onChange({ weight: defaultEditorText.weight, slant: defaultEditorText.slant }))}
        onChange={event => {
          const style = options.find(style => styleKey(style) === event.currentTarget.value);
          if (style) onChange({ weight: style.weight, slant: style.slant });
        }}>
        {options.map(style => <option key={styleKey(style)} value={styleKey(style)}>{styleName(style)}</option>)}
      </select>
    </label>
    <div className="editor-inspector-row"><span>Color</span>
      <button type="button" aria-label="Text color" className="editor-color-swatch alpha-checker"
        {...resetEditorControl(() => onChange({ color: defaultEditorText.color }))}
        onClick={() => setPickingColor(true)}><span style={{ background: colorCss(value.color) }} /></button>
    </div>
    {amountFields.map(([name, key, min, max, step]) => <TextAmount key={key} name={name} value={value[key]}
      initial={defaultEditorText[key]} min={min} max={max} step={step} onChange={next => onChange({ [key]: next })} />)}
    {alignment.map(([axis, anchor, justify]) => <div className="editor-text-alignment" key={axis}>
      <AnchorButtons axis={axis} value={value[anchor]} onChange={next => onChange({ [anchor]: next })} />
      <TextAmount name={axis + ' anchor position'} value={value[anchor]} initial={0} min={-1} max={1} step={.01}
        onChange={next => onChange({ [anchor]: next })} />
      <TextAmount name={axis + ' justify'} value={value[justify]} initial={0} min={-1} max={1} step={.01}
        onChange={next => onChange({ [justify]: next })} />
    </div>)}
    <label className="editor-inspector-row">Direction
      <select aria-label="Direction" value={value.direction} {...resetEditorControl(() => onChange({ direction: defaultEditorText.direction }))}
        onChange={event => onChange({ direction: event.currentTarget.value as EditorText['direction'] })}>
        <option value="automatic">Automatic</option>
        <option value="leftToRight">Left to right</option>
        <option value="rightToLeft">Right to left</option>
        <option value="vertical">Vertical</option>
      </select>
    </label>
    <label className="editor-inspector-row">Line direction
      <select aria-label="Line direction" value={value.lineDirection} {...resetEditorControl(() => onChange({ lineDirection: defaultEditorText.lineDirection }))}
        onChange={event => onChange({ lineDirection: event.currentTarget.value as EditorText['lineDirection'] })}>
        <option value="automatic">Automatic</option>
        <option value="forward">{value.direction === 'vertical' ? 'Left to right' : 'Top to bottom'}</option>
        <option value="reverse">{value.direction === 'vertical' ? 'Right to left' : 'Bottom to top'}</option>
      </select>
    </label>
    <div className="editor-inspector-row"><span>Emphasis</span>
      <div className="editor-text-buttons">
        {([['Underline', 'underline'], ['Strikethrough', 'strikethrough']] as const).map(([label, key]) =>
          <button type="button" key={key} aria-pressed={value[key]}
            {...resetEditorControl(() => onChange({ [key]: false }))}
            onClick={() => onChange({ [key]: !value[key] })}>{label}</button>)}
      </div>
    </div>
    {pickingColor && <EditorColorDialog initial={value.color} resetColor={defaultEditorText.color}
      onPreview={color => onChange({ color })}
      onApply={color => { onChange({ color }); setPickingColor(false); }} onClose={() => setPickingColor(false)} />}
  </fieldset>;
}

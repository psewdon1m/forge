import { useId } from 'react';
import { AlignCenter, AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignLeft, AlignRight, AlignStartHorizontal, AlignStartVertical, FlipHorizontal, FlipVertical, Lock, MoveHorizontal, MoveVertical, RotateCw, Square, Trash2, Unlock } from 'lucide-react';
import { booleanOperations, defaultTypography, layoutMaskKinds, layoutTextLimit, validFontFamily,
  type LayoutBoolean, type LayoutCrop, type LayoutFrame, type LayoutLayer, type LayoutTypography } from '../../apps/desktop/layout-artwork.mjs';
import { blendModeGroups } from '../../apps/desktop/layout-blend.mjs';
import { paintOpacity, withPaintOpacity } from '../../apps/desktop/layout-paint.mjs';
import { LayoutPaintPicker } from './layout-paint-picker';
import { effectNames, layoutEffects, newLayoutEffect, type EffectColor, type EffectKind, type LayoutEffect } from '../../apps/desktop/layout-effects.mjs';
import { layerNames, limit, rotateDelta } from './layout-model';

export const emptyCrop: LayoutCrop = { left: 0, top: 0, right: 0, bottom: 0 };
const defaultStroke = { width: 1, color: '#151515' };
const alignments = [
  ['x', 0, 'Align left', AlignStartVertical], ['x', .5, 'Center horizontally', AlignCenterVertical], ['x', 1, 'Align right', AlignEndVertical],
  ['y', 0, 'Align top', AlignStartHorizontal], ['y', .5, 'Center vertically', AlignCenterHorizontal], ['y', 1, 'Align bottom', AlignEndHorizontal],
] as const;

function Numeric({ label, value, change, min = -100000, max = 100000, step = 1, disabled }: {
  label: string; value: number; change: (value: number) => void; min?: number; max?: number; step?: number; disabled?: boolean;
}) {
  return <label className="layout-number"><span>{label}</span><input type="number" min={min} max={max} step={step}
    disabled={disabled} value={Math.round(value * 100) / 100} onChange={event => {
      const number = event.currentTarget.valueAsNumber;
      if (Number.isFinite(number)) change(limit(number, min, max));
    }} /></label>;
}

const fontFamilies = ['Arial', 'Calibri', 'Cambria', 'Consolas', 'Courier New', 'Georgia', 'Inter', 'Segoe UI', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana'];
const fontWeights = [
  [100, 'Thin'], [200, 'Extra Light'], [300, 'Light'], [400, 'Regular'], [500, 'Medium'],
  [600, 'Semi Bold'], [700, 'Bold'], [800, 'Extra Bold'], [900, 'Black'],
] as const;
const sizingOptions = [
  ['auto-width', 'Auto width', MoveHorizontal], ['auto-height', 'Auto height', MoveVertical], ['fixed', 'Fixed size', Square],
] as const;
const horizontalAlignment = [
  ['left', 'Align text left', AlignLeft], ['center', 'Center text horizontally', AlignCenter], ['right', 'Align text right', AlignRight],
] as const;
const verticalAlignment = [
  ['top', 'Align text to top', AlignStartHorizontal], ['middle', 'Center text vertically', AlignCenterHorizontal], ['bottom', 'Align text to bottom', AlignEndHorizontal],
] as const;

function TypographyFields({ layer, change }: { layer: LayoutLayer; change: (change: Partial<LayoutLayer>) => void }) {
  const listId = useId();
  const typography = layer.typography ?? defaultTypography;
  const size = layer.fontSize ?? Math.min(1024, Math.max(12, layer.height * .18));
  const set = (values: Partial<LayoutTypography>) => change({ typography: { ...typography, ...values } });
  return <>
    <section>
      <h3>Text</h3>
      <label>Content<textarea aria-label="Content" value={layer.text} maxLength={layoutTextLimit} rows={3}
        onChange={event => change({ text: event.currentTarget.value })}/></label>
      <span className="layout-text-field-label">Resizing</span>
      <div className="layout-text-options" role="group" aria-label="Text sizing">
        {sizingOptions.map(([sizing, title, Icon]) => <button type="button" key={sizing} aria-label={title} title={title}
          aria-pressed={typography.sizing === sizing} onClick={() => set({ sizing })}><Icon size={14}/></button>)}
      </div>
    </section>
    <section>
      <h3>Typography</h3>
      <label>Font family<input aria-label="Font family" list={listId} defaultValue={typography.family} maxLength={80}
        onBlur={event => {
          const input = event.currentTarget;
          const family = input.value.trim();
          input.value = validFontFamily(family) ? family : typography.family;
          if (input.value !== typography.family) set({ family: input.value });
        }}
        onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); event.currentTarget.value = typography.family; event.currentTarget.blur(); }
        }}/></label>
      <datalist id={listId}>{fontFamilies.map(family => <option key={family} value={family}/>)}</datalist>
      <div className="layout-field-pair">
        <label>Font style<select aria-label="Font style" value={`${typography.weight}-${typography.italic ? 'italic' : 'normal'}`}
          onChange={event => {
            const [weight, style] = event.currentTarget.value.split('-');
            set({ weight: Number(weight), italic: style === 'italic' });
          }}>
          {fontWeights.flatMap(([weight, label]) => [
            <option key={weight + '-normal'} value={weight + '-normal'}>{label}</option>,
            <option key={weight + '-italic'} value={weight + '-italic'}>{weight === 400 ? 'Italic' : label + ' Italic'}</option>,
          ])}
        </select></label>
        <Numeric label="Font size" min={1} max={1024} value={size} change={fontSize => change({ fontSize })}/>
      </div>
      <div className="layout-field-pair">
        <div className="layout-leading">
          <Numeric label="Line height" min={1} max={4096} step={.1} disabled={typography.lineHeight === null}
            value={typography.lineHeight ?? size * 1.2} change={lineHeight => set({ lineHeight })}/>
          <label className="layout-check"><input type="checkbox" checked={typography.lineHeight === null}
            onChange={event => set({ lineHeight: event.currentTarget.checked ? null : Math.round(size * 1.2 * 10) / 10 })}/> Auto line height</label>
        </div>
        <Numeric label="Letter spacing %" min={-50} max={200} step={.1}
          value={typography.letterSpacing} change={letterSpacing => set({ letterSpacing })}/>
      </div>
      <span className="layout-text-field-label">Alignment</span>
      <div className="layout-text-alignment">
        <div className="layout-text-options" role="group" aria-label="Horizontal text alignment">
          {horizontalAlignment.map(([horizontal, title, Icon]) => <button key={horizontal} type="button"
            aria-label={title} title={title} aria-pressed={typography.horizontal === horizontal}
            onClick={() => set({ horizontal })}><Icon size={14}/></button>)}
        </div>
        <div className="layout-text-options" role="group" aria-label="Vertical text alignment">
          {verticalAlignment.map(([vertical, title, Icon]) => <button key={vertical} type="button"
            aria-label={title} title={title} aria-pressed={typography.vertical === vertical}
            onClick={() => set({ vertical })}><Icon size={14}/></button>)}
        </div>
      </div>
    </section>
  </>;
}

function BlendMode({ layer, change }: { layer: LayoutLayer; change: (blend: string) => void }) {
  return <label>Blend mode<select aria-label="Blend mode" value={layer.blend ?? (layer.kind === 'group' ? 'pass-through' : 'normal')}
    onChange={event => change(event.currentTarget.value)}>
    {blendModeGroups.map(group => <optgroup key={group.label} label={group.label}>
      {group.modes.map(mode => <option key={mode} value={mode}>{mode[0].toUpperCase() + mode.slice(1).replaceAll('-', ' ')}</option>)}
    </optgroup>)}
  </select></label>;
}

function EffectTint({ label, tint, change }: { label: string; tint: EffectColor; change: (value: EffectColor) => void }) {
  return <LayoutPaintPicker label={label} paint={withPaintOpacity(tint.color, paintOpacity(tint.color) * tint.opacity / 100)}
    onChange={color => change({ color, opacity: 100 })}/>;
}

function EffectSettings({ effect, change }: { effect: LayoutEffect; change: (effect: LayoutEffect) => void }) {
  const checkbox = (label: string, value: boolean, set: (value: boolean) => void) => <label className="layout-check">
    <input type="checkbox" checked={value} onChange={event => set(event.currentTarget.checked)}/>{label}
  </label>;
  switch (effect.kind) {
    case 'inner-shadow':
    case 'drop-shadow': return <>
      <div className="layout-field-pair">
        <Numeric label="X offset" value={effect.x} min={-256} max={256} change={x => change({ ...effect, x })}/>
        <Numeric label="Y offset" value={effect.y} min={-256} max={256} change={y => change({ ...effect, y })}/>
        <Numeric label="Blur" value={effect.blur} min={0} max={128} change={blur => change({ ...effect, blur })}/>
        <Numeric label="Spread" value={effect.spread} min={-256} max={256} change={spread => change({ ...effect, spread })}/>
      </div>
      <EffectTint label="Shadow color" tint={effect} change={tint => change({ ...effect, ...tint })}/>
      {effect.kind === 'drop-shadow' && checkbox('Show behind transparent areas', effect.showBehind, showBehind => change({ ...effect, showBehind }))}
    </>;
    case 'layer-blur':
    case 'background-blur': return <>
      <label>Mode<select value={effect.mode} onChange={event => change({ ...effect, mode: event.currentTarget.value === 'uniform' ? 'uniform' : 'progressive' })}>
        <option value="uniform">Uniform</option><option value="progressive">Progressive</option>
      </select></label>
      <div className="layout-field-pair">
        <Numeric label={effect.mode === 'uniform' ? 'Blur' : 'Start blur'} value={effect.blur} min={0} max={128} change={blur => change({ ...effect, blur })}/>
        {effect.mode === 'progressive' && <Numeric label="End blur" value={effect.endBlur} min={0} max={128} change={endBlur => change({ ...effect, endBlur })}/>}
      </div>
      {effect.mode === 'progressive' && <Numeric label="Direction °" value={effect.angle} min={-360} max={360} change={angle => change({ ...effect, angle })}/>}
    </>;
    case 'noise': return <>
      <label>Mode<select value={effect.mode} onChange={event => change({ ...effect, mode: event.currentTarget.value as typeof effect.mode })}>
        <option value="mono">Mono</option><option value="duo">Duo</option><option value="multi">Multi</option>
      </select></label>
      <div className="layout-field-pair">
        <Numeric label="Size X" value={effect.sizeX} min={.25} max={128} step={.25} change={sizeX => change({ ...effect, sizeX })}/>
        <Numeric label="Size Y" value={effect.sizeY} min={.25} max={128} step={.25} change={sizeY => change({ ...effect, sizeY })}/>
      </div>
      <Numeric label="Density %" value={effect.density} min={0} max={100} change={density => change({ ...effect, density })}/>
      {effect.mode === 'multi' ? <Numeric label="Opacity %" value={effect.first.opacity * paintOpacity(effect.first.color) / 100}
        min={0} max={100} change={opacity => change({ ...effect, first: { color: withPaintOpacity(effect.first.color, 100), opacity } })}/> :
        <EffectTint label={effect.mode === 'mono' ? 'Color' : 'First color'} tint={effect.first} change={first => change({ ...effect, first })}/>}
      {effect.mode === 'duo' && <EffectTint label="Second color" tint={effect.second} change={second => change({ ...effect, second })}/>}
    </>;
    case 'texture': return <>
      <div className="layout-field-pair">
        <Numeric label="Size X" value={effect.sizeX} min={.25} max={128} step={.25} change={sizeX => change({ ...effect, sizeX })}/>
        <Numeric label="Size Y" value={effect.sizeY} min={.25} max={128} step={.25} change={sizeY => change({ ...effect, sizeY })}/>
        <Numeric label="Radius" value={effect.radius} min={0} max={128} change={radius => change({ ...effect, radius })}/>
      </div>
      {checkbox('Clip to shape', effect.clip, clip => change({ ...effect, clip }))}
    </>;
    case 'glass': return <div className="layout-field-pair">
      <Numeric label="Light angle °" value={effect.angle} min={-360} max={360} change={angle => change({ ...effect, angle })}/>
      {([['intensity', 'Light intensity %'], ['refraction', 'Refraction'], ['depth', 'Depth'], ['dispersion', 'Dispersion'], ['frost', 'Frost'], ['splay', 'Splay']] as const)
        .map(([key, label]) => <Numeric key={key} label={label} value={effect[key]} min={0} max={key === 'frost' ? 128 : 100}
          change={value => change({ ...effect, [key]: value })}/>)}
    </div>;
  }
}

function Effects({ layer, change }: { layer: LayoutLayer; change: (change: Partial<LayoutLayer>) => void }) {
  const effects = layoutEffects(layer);
  const kinds = (Object.keys(effectNames) as EffectKind[]).filter(kind => !effects.some(effect => effect.kind === kind));
  const setEffects = (next: LayoutEffect[]) => change({ effects: next, shadow: undefined });
  return <section>
    <h3>Effects</h3>
    {kinds.length > 0 && <label>Add effect<select value="" onChange={event => {
      const kind = event.currentTarget.value as EffectKind;
      if (kinds.includes(kind)) setEffects([...effects, newLayoutEffect(kind)]);
    }}>
      <option value="">Choose an effect</option>
      {kinds.map(kind => <option key={kind} value={kind}>{effectNames[kind]}</option>)}
    </select></label>}
    {effects.map(effect => {
      const name = effectNames[effect.kind];
      const update = (value: LayoutEffect) => setEffects(effects.map(existing => existing.kind === effect.kind ? value : existing));
      return <fieldset key={effect.kind} className="layout-effect" aria-label={name}>
        <div className="layout-panel-heading">
          <label className="layout-check"><input type="checkbox" checked={effect.enabled !== false}
            onChange={event => update({ ...effect, enabled: event.currentTarget.checked })}/>{name}</label>
          <button className="layout-icon-button" type="button" aria-label={'Remove ' + name} title={'Remove ' + name}
            onClick={() => setEffects(effects.filter(existing => existing.kind !== effect.kind))}><Trash2 size={14}/></button>
        </div>
        <EffectSettings effect={effect} change={update}/>
      </fieldset>;
    })}
  </section>;
}

export function LayoutInspector({ frame, layer, offset, disabled, booleanOperand, changeFrame, changeLayer }: {
  frame: LayoutFrame; layer?: LayoutLayer; offset: { x: number; y: number }; disabled: boolean; booleanOperand?: boolean;
  changeFrame: (change: Partial<LayoutFrame>) => void; changeLayer: (change: Partial<LayoutLayer>) => void;
}) {
  if (layer?.kind === 'adjustment') return <fieldset className="layout-inspector-fields" disabled={disabled}>
    <section>
      <h3>Adjustment Layer</h3>
      <label>Layer name<input maxLength={100} value={layer.name ?? layerNames.adjustment}
        onChange={event => changeLayer({ name: event.currentTarget.value })}/></label>
      <Numeric label="Opacity %" min={0} max={100} value={layer.opacity ?? 100} change={opacity => changeLayer({ opacity })}/>
      <BlendMode layer={layer} change={blend => changeLayer({ blend })}/>
    </section>
    <Effects layer={layer} change={changeLayer}/>
  </fieldset>;
  const target = layer ?? frame;
  const container = layer?.kind === 'group' || layer?.kind === 'boolean';
  const media = layer?.kind === 'image' || layer?.kind === 'video';
  const layerName = layer?.kind === 'boolean' && layer.operation ? booleanOperations[layer.operation] : layer ? layerNames[layer.kind] : '';
  const textSizing = layer?.kind === 'text' ? (layer.typography ?? defaultTypography).sizing : undefined;
  const position = (axis: 'x' | 'y', value: number) => layer ? changeLayer({ [axis]: value }) : changeFrame({ [axis]: value });
  const geometry = (axis: 'width' | 'height', value: number) => {
    if (!layer) { changeFrame({ [axis]: value }); return; }
    if (!layer.aspectLocked || textSizing) { changeLayer({ [axis]: value }); return; }
    const scale = limit(value / layer[axis], Math.max(1 / layer.width, 1 / layer.height), Math.min(8192 / layer.width, 8192 / layer.height));
    changeLayer({ width: layer.width * scale, height: layer.height * scale });
  };
  const align = (axis: 'x' | 'y', fraction: number) => {
    if (!layer) return;
    const corners = [rotateDelta(layer.width / 2, layer.height / 2, layer.rotation),
      rotateDelta(layer.width / 2, -layer.height / 2, layer.rotation)];
    const extent = Math.max(...corners.map(point => Math.abs(point[axis])));
    const size = axis === 'x' ? 'width' : 'height';
    const framePosition = (frame[size] - 2 * extent) * fraction + extent;
    position(axis, framePosition - offset[axis] - layer[size] / 2);
  };
  return <fieldset className="layout-inspector-fields" disabled={disabled}>
    <section>
      <h3>{layer ? layerNames[layer.kind] : 'Frame'}</h3>
      <label>{layer ? 'Layer name' : 'Frame name'}<input maxLength={100} value={layer ? layer.name ?? layerName : frame.name}
        onChange={event => layer ? changeLayer({ name: event.currentTarget.value }) : changeFrame({ name: event.currentTarget.value })}/></label>
    </section>
    <section>
      <h3>Position</h3>
      {layer && <div className="layout-inspector-icons" role="group" aria-label="Align to frame">
        {alignments.map(([axis, fraction, label, Icon]) => <button type="button" key={label} title={label} aria-label={label}
          onClick={() => align(axis, fraction)}><Icon size={15}/></button>)}
      </div>}
      <div className="layout-field-pair">
        <Numeric label="X" value={target.x} change={value => position('x', value)}/>
        <Numeric label="Y" value={target.y} change={value => position('y', value)}/>
      </div>
      {layer && !container && <div className="layout-transform-fields">
        <Numeric label="Rotation" value={layer.rotation ?? 0} min={-360} max={360} step={.1} change={rotation => changeLayer({ rotation })}/>
        <div className="layout-inspector-icons">
          <button type="button" title="Rotate 90°" aria-label="Rotate 90°" onClick={() => changeLayer({ rotation: ((layer.rotation ?? 0) + 90) % 360 })}><RotateCw size={15}/></button>
          <button type="button" title="Flip horizontally" aria-label="Flip horizontally" aria-pressed={!!layer.flipX}
            onClick={() => changeLayer({ flipX: !layer.flipX })}><FlipHorizontal size={15}/></button>
          <button type="button" title="Flip vertically" aria-label="Flip vertically" aria-pressed={!!layer.flipY}
            onClick={() => changeLayer({ flipY: !layer.flipY })}><FlipVertical size={15}/></button>
        </div>
      </div>}
    </section>
    {!container && <section>
      <div className="layout-panel-heading"><h3>Dimensions</h3>{layer && !textSizing && <button type="button" className="layout-icon-button" title="Lock aspect ratio"
        aria-label="Lock aspect ratio" aria-pressed={!!layer.aspectLocked} onClick={() => changeLayer({ aspectLocked: !layer.aspectLocked })}>
        {layer.aspectLocked ? <Lock size={14}/> : <Unlock size={14}/>}</button>}</div>
      <div className="layout-field-pair">
        <Numeric label="Width" value={target.width} min={1} max={8192} disabled={textSizing === 'auto-width'} change={value => geometry('width', value)}/>
        <Numeric label="Height" value={target.height} min={1} max={8192} disabled={!!textSizing && textSizing !== 'fixed'} change={value => geometry('height', value)}/>
      </div>
    </section>}
    {layer ? <>
      {layer.kind === 'boolean' && <section>
        <label>Boolean operation<select aria-label="Boolean operation" value={layer.operation}
          onChange={event => changeLayer({ operation: event.currentTarget.value as LayoutBoolean })}>
          {Object.entries(booleanOperations).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
      </section>}
      <section>
        <h3>Appearance</h3>
        <div className="layout-field-pair">
          <Numeric label="Opacity %" value={layer.opacity ?? 100} min={0} max={100} change={opacity => changeLayer({ opacity })}/>
          {(layer.kind === 'rectangle' || media) && <Numeric label="Radius" value={layer.radius ?? 0} min={0} max={8192} change={radius => changeLayer({ radius })}/>}
        </div>
        <BlendMode layer={layer} change={blend => changeLayer({ blend })}/>
        {!booleanOperand && layoutMaskKinds.includes(layer.kind) && <label className="layout-check">
          <input type="checkbox" checked={!!layer.mask} onChange={event => changeLayer({ mask: event.currentTarget.checked })}/> Use as mask</label>}
      </section>
      {layer.kind === 'text' && <TypographyFields key={layer.id} layer={layer} change={changeLayer}/>}
      {(layer.kind === 'polygon' || layer.kind === 'star') && <section>
        <h3>Shape</h3>
        <div className="layout-field-pair">
          <Numeric label={layer.kind === 'polygon' ? 'Sides' : 'Points'} value={layer.vertices ?? (layer.kind === 'polygon' ? 3 : 5)}
            min={3} max={32} change={vertices => changeLayer({ vertices: Math.round(vertices) })}/>
          {layer.kind === 'star' && <Numeric label="Inner radius %" value={layer.innerRadius ?? 50} min={5} max={95}
            change={innerRadius => changeLayer({ innerRadius })}/>}
        </div>
      </section>}
      {layer.kind === 'arrow' && <section>
        <h3>Arrow</h3>
        <label className="layout-check"><input type="checkbox" checked={!!layer.reverse}
          onChange={event => changeLayer({ reverse: event.currentTarget.checked })}/> Reverse direction</label>
      </section>}
      {media ? <section>
        <h3>{layer.kind === 'video' ? 'Video frame' : 'Image'}</h3>
        <label>Fit<select value={layer.fit ?? 'contain'} onChange={event => changeLayer({ fit: event.currentTarget.value as LayoutLayer['fit'] })}>
          <option value="contain">Contain</option><option value="cover">Cover</option><option value="stretch">Stretch</option>
        </select></label>
        <label className="layout-check"><input type="checkbox" checked={!!layer.crop}
          onChange={event => changeLayer({ crop: event.currentTarget.checked ? { ...emptyCrop } : undefined })}/>{layer.kind === 'video' ? 'Crop video frame' : 'Crop image'}</label>
        {layer.crop && <div className="layout-field-pair">
          {(['left', 'right', 'top', 'bottom'] as const).map(edge => {
            const opposite = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' } as const;
            const crop = layer.crop ?? emptyCrop;
            return <Numeric key={edge} label={`${edge[0].toUpperCase() + edge.slice(1)} %`} value={crop[edge]} min={0}
              max={99 - crop[opposite[edge]]} change={value => changeLayer({ crop: { ...crop, [edge]: value } })}/>;
          })}
        </div>}
      </section> : !container && <section>
        <h3>Fill</h3>
        <div className="layout-color-field">
          <input type="checkbox" aria-label="Enable fill" checked={layer.fillEnabled !== false} onChange={event => changeLayer({ fillEnabled: event.currentTarget.checked })}/>
          <LayoutPaintPicker label="Fill color" paint={layer.fill} onChange={fill => changeLayer({ fill, fillEnabled: true })}/>
        </div>
      </section>}
      {!container && <>
        <section>
          <h3>Stroke</h3>
          <label className="layout-check"><input type="checkbox" checked={!!layer.stroke} onChange={event => changeLayer({
            stroke: event.currentTarget.checked ? { ...defaultStroke } : undefined,
          })}/> Enable stroke</label>
          {layer.stroke && <>
            <LayoutPaintPicker label="Stroke color" paint={layer.stroke.color}
              onChange={color => changeLayer({ stroke: { ...defaultStroke, ...layer.stroke, color } })}/>
            <Numeric label="Stroke width" value={layer.stroke.width} min={0} max={256} change={width => changeLayer({ stroke: { ...defaultStroke, ...layer.stroke, width } })}/>
          </>}
        </section>
      </>}
      <Effects layer={layer} change={changeLayer}/>
    </> : <>
      <section><h3>Background</h3>
        <label className="layout-check"><input type="checkbox" checked={!!frame.transparent} onChange={event => changeFrame({ transparent: event.currentTarget.checked })}/> Transparent</label>
        <LayoutPaintPicker label="Frame color" paint={frame.fill} disabled={frame.transparent} onChange={fill => changeFrame({ fill })}/>
      </section>
      <section><h3>Export</h3>
        <label className="layout-check"><input type="checkbox" checked={frame.exportEnabled !== false}
          onChange={event => changeFrame({ exportEnabled: event.currentTarget.checked })}/> Include in SVG render</label>
      </section>
    </>}
  </fieldset>;
}

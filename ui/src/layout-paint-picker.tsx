import { useId, useRef, useState, type PointerEvent } from 'react';
import { ChevronRight, Pipette, Plus, X } from 'lucide-react';
import { isHexColor, paintBackground, paintColor, paintOpacity, solidPaint, withPaintOpacity, type LayoutPaint } from '../../apps/desktop/layout-paint.mjs';
import { limit } from './layout-model';

function hexToHsv(color: string) {
  const [red, green, blue] = [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16) / 255);
  const value = Math.max(red, green, blue);
  const spread = value - Math.min(red, green, blue);
  const saturation = value ? spread / value : 0;
  const hue = !spread ? 0 : value === red ? (green - blue) / spread : value === green ? 2 + (blue - red) / spread : 4 + (red - green) / spread;
  return { hue: (60 * hue + 360) % 360, saturation, value };
}

function hsvToHex(hue: number, saturation: number, value: number) {
  return '#' + [5, 3, 1].map(offset => {
    const section = (offset + hue / 60) % 6;
    const channel = value - value * saturation * Math.max(0, Math.min(section, 4 - section, 1));
    return Math.round(255 * channel).toString(16).padStart(2, '0');
  }).join('');
}

type PaintMode = 'solid' | 'gradient' | 'pattern';
const modes = [['solid', 'Solid'], ['gradient', 'Gradient'], ['pattern', 'Pattern']] as const;
const presets = [['stripes', 'Stripes'], ['checker', 'Checker'], ['dots', 'Dots'], ['grid', 'Grid']] as const;
const kind = (paint: LayoutPaint) => typeof paint === 'string' ? 'solid' : paint.kind;

export function LayoutPaintPicker({ label, paint, onChange, disabled, solidOnly }: {
  label: string; paint: LayoutPaint; onChange: (paint: LayoutPaint) => void; disabled?: boolean; solidOnly?: boolean;
}) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const [stop, setStop] = useState(0);
  const [patternColor, setPatternColor] = useState<'first' | 'second'>('first');
  const [rememberedHue, setRememberedHue] = useState(0);
  const gradient = typeof paint !== 'string' && paint.kind === 'gradient' ? paint : undefined;
  const pattern = typeof paint !== 'string' && paint.kind === 'pattern' ? paint : undefined;
  const stopIndex = gradient ? Math.min(stop, gradient.stops.length - 1) : 0;
  const color = gradient?.stops[stopIndex].color ?? (pattern ? pattern[patternColor] : paintColor(paint));
  const opacity = paintOpacity(paint);
  const hsv = hexToHsv(color);
  const hue = hsv.saturation ? hsv.hue : rememberedHue;
  const eyeDropper = (window as Window & { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper;

  function switchMode(next: PaintMode) {
    if (kind(paint) === next) return;
    const contrast = color === '#ffffff' ? '#151515' : '#ffffff';
    if (next === 'solid') onChange(solidPaint(color, opacity));
    if (next === 'gradient') {
      setStop(0);
      onChange({ kind: 'gradient', type: 'linear', angle: 90, stops: [{ color, offset: 0 }, { color: contrast, offset: 100 }], opacity });
    }
    if (next === 'pattern') {
      setPatternColor('first');
      onChange({ kind: 'pattern', type: 'stripes', first: color, second: contrast, size: 18, opacity });
    }
  }

  function setColor(value: string) {
    if (!isHexColor(value)) return;
    const color = value.toLowerCase();
    if (gradient) onChange({ ...gradient, stops: gradient.stops.map((item, index) =>
      index === stopIndex ? { ...item, color } : item) });
    else if (pattern) onChange({ ...pattern, [patternColor]: color });
    else onChange(solidPaint(color, opacity));
  }

  async function sampleColor() {
    if (!eyeDropper) return;
    try {
      const { sRGBHex } = await new eyeDropper().open();
      setColor(sRGBHex);
    } catch {}
  }

  function selectSaturation(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const saturation = limit((event.clientX - bounds.left) / bounds.width, 0, 1);
    const value = 1 - limit((event.clientY - bounds.top) / bounds.height, 0, 1);
    setColor(hsvToHex(hue, saturation, value));
  }

  return <div className="layout-paint-picker">
    <button type="button" className="layout-paint-trigger" aria-label={label} popoverTarget={id} disabled={disabled}
      onClick={event => {
        if (!popover.current) return;
        const anchor = event.currentTarget.getBoundingClientRect();
        const top = Math.max(8, Math.min(anchor.bottom + 6, window.innerHeight - 520));
        const left = Math.max(8, Math.min(anchor.left, window.innerWidth - 304));
        Object.assign(popover.current.style, { top: top + 'px', left: left + 'px' });
      }}>
      <span className="layout-paint-label" title={label}>{label}</span>
      <ChevronRight className="layout-paint-chevron" size={13} aria-hidden="true"/>
      <span className="layout-paint-chip" aria-hidden="true"><span style={{ background: paintBackground(paint) }}/></span>
    </button>
    {eyeDropper && <button type="button" className="layout-paint-eyedropper" aria-label={`${label} eyedropper`}
      title="Pick from screen" disabled={disabled} onClick={() => void sampleColor()}>
      <Pipette size={15} aria-hidden="true"/>
    </button>}
    <div id={id} ref={popover} popover="auto" className="layout-paint-popover" role="dialog" aria-label={label}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        popover.current?.hidePopover();
      }}>
      {!solidOnly && <div className="layout-paint-modes" role="group" aria-label="Paint mode">
        {modes.map(([mode, name]) => <button type="button" key={mode} aria-pressed={kind(paint) === mode}
          onClick={() => switchMode(mode)}>{name}</button>)}
      </div>}
      {gradient && <>
        <div className="layout-field-pair">
          <label>Gradient type<select aria-label="Gradient type" value={gradient.type} onChange={event =>
            onChange({ ...gradient, type: event.currentTarget.value === 'radial' ? 'radial' : 'linear' })}>
            <option value="linear">Linear</option><option value="radial">Radial</option>
          </select></label>
          {gradient.type === 'linear' && <label>Angle °<input type="number" min={-360} max={360} value={gradient.angle}
            onChange={event => { if (Number.isFinite(event.currentTarget.valueAsNumber)) onChange({ ...gradient, angle: limit(event.currentTarget.valueAsNumber, -360, 360) }); }}/></label>}
        </div>
        <div className="layout-paint-samples" role="group" aria-label="Gradient stops">
          {gradient.stops.map((item, index) => <button type="button" key={index} aria-label={`Stop ${index + 1}`}
            aria-pressed={index === stopIndex} onClick={() => setStop(index)} style={{ background: item.color }}/>)}
          <button type="button" title="Add stop" aria-label="Add stop" disabled={gradient.stops.length >= 8}
            onClick={() => {
              setStop(gradient.stops.length);
              onChange({ ...gradient, stops: [...gradient.stops, { color, offset: 50 }] });
            }}><Plus size={14}/></button>
          <button type="button" title="Remove stop" aria-label="Remove stop" disabled={gradient.stops.length <= 2}
            onClick={() => {
              setStop(Math.max(0, stopIndex - 1));
              onChange({ ...gradient, stops: gradient.stops.filter((_, index) => index !== stopIndex) });
            }}><X size={14}/></button>
        </div>
        <label>Stop position %<input type="number" min={0} max={100} value={gradient.stops[stopIndex].offset}
          onChange={event => {
            const offset = event.currentTarget.valueAsNumber;
            if (Number.isFinite(offset)) onChange({ ...gradient, stops: gradient.stops.map((item, index) =>
              index === stopIndex ? { ...item, offset: limit(offset, 0, 100) } : item) });
          }}/></label>
      </>}
      {pattern && <>
        <div className="layout-field-pair">
          <label>Pattern<select aria-label="Pattern preset" value={pattern.type} onChange={event => onChange({ ...pattern, type: event.currentTarget.value as typeof pattern.type })}>
            {presets.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select></label>
          <label>Tile size<input type="number" min={2} max={256} value={pattern.size} onChange={event => {
            if (Number.isFinite(event.currentTarget.valueAsNumber)) onChange({ ...pattern, size: limit(event.currentTarget.valueAsNumber, 2, 256) });
          }}/></label>
        </div>
        <div className="layout-paint-samples" role="group" aria-label="Pattern colors">
          {(['first', 'second'] as const).map((sample, index) => <button type="button" key={sample} aria-label={index ? 'Pattern background' : 'Pattern foreground'}
            aria-pressed={patternColor === sample} onClick={() => setPatternColor(sample)} style={{ background: pattern[sample] }}/>)}
        </div>
      </>}
      <div className="layout-paint-spectrum" role="slider" tabIndex={0} aria-label="Saturation and brightness"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(hsv.saturation * 100)}
        aria-valuetext={`Saturation ${Math.round(hsv.saturation * 100)}%, brightness ${Math.round(hsv.value * 100)}%`}
        style={{ backgroundColor: `hsl(${hue} 100% 50%)` }}
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          selectSaturation(event);
        }}
        onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) selectSaturation(event); }}
        onKeyDown={event => {
          const [x, y] = ({ ArrowLeft: [-.01, 0], ArrowRight: [.01, 0], ArrowUp: [0, .01], ArrowDown: [0, -.01] })[
            event.key as 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'] ?? [];
          if (x === undefined) return;
          event.preventDefault();
          setColor(hsvToHex(hue, limit(hsv.saturation + x, 0, 1), limit(hsv.value + y, 0, 1)));
        }}>
        <span style={{ left: hsv.saturation * 100 + '%', top: (1 - hsv.value) * 100 + '%' }}/>
      </div>
      <label className="layout-paint-range">Hue<input type="range" min={0} max={360} value={hue}
        onChange={event => {
          const hue = event.currentTarget.valueAsNumber;
          setRememberedHue(hue);
          setColor(hsvToHex(hue, hsv.saturation, hsv.value));
        }}/></label>
      <label className="layout-paint-range layout-paint-alpha">Opacity<input type="range" min={0} max={100} value={opacity}
        style={{ '--paint-color': color } as React.CSSProperties}
        onChange={event => onChange(withPaintOpacity(paint, event.currentTarget.valueAsNumber))}/></label>
      <div className="layout-paint-values">
        <label>Hex<input key={color} type="text" spellCheck={false} maxLength={7} defaultValue={color}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }}
          onBlur={event => {
            const input = event.currentTarget;
            const value = '#' + input.value.trim().replace(/^#/, '');
            input.value = isHexColor(value) ? value : color;
            setColor(input.value);
          }}/></label>
        <label>Opacity %<input type="number" min={0} max={100} value={opacity} onChange={event => {
          const value = event.currentTarget.valueAsNumber;
          if (Number.isFinite(value)) onChange(withPaintOpacity(paint, limit(value, 0, 100)));
        }}/></label>
        {eyeDropper && <button type="button" title="Pick from screen" aria-label="Pick from screen"
          onClick={() => void sampleColor()}><Pipette size={15}/></button>}
      </div>
    </div>
  </div>;
}

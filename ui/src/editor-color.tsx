import { useContext, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { ProjectDialog } from './project-chrome';
import type { Rgba } from './project-api';
import { resetEditorControl } from './editor-reset';
import { EditorLivePreview } from './editor-live-preview';

export const byte = (value: number) => Math.round(Math.max(0, Math.min(255, value)));
export const colorCss = ([r, g, b, a]: Rgba) => `rgb(${r} ${g} ${b} / ${a / 255})`;
const hex = (color: Rgba) => '#' + color.slice(0, 3).map(value => value.toString(16).padStart(2, '0')).join('').toUpperCase();
type Hsv = [number, number, number];

function toHsv([r, g, b]: Rgba): Hsv {
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  const hue = !delta ? 0 : max === r ? (g - b) / delta : max === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
  return [(hue * 60 + 360) % 360, max ? delta / max * 100 : 0, max / 255 * 100];
}

function fromHsv([h, s, v]: Hsv, a: number): Rgba {
  const channel = (n: number) => {
    const k = (n + h / 60) % 6;
    return byte(v / 100 * (1 - s / 100 * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
  };
  return [channel(5), channel(3), channel(1), a];
}

export function EditorColorDialog({ initial, resetColor, onApply, onPreview, onClose, showAlpha = true }: {
  initial: Rgba; resetColor: Rgba; onApply: (color: Rgba) => void; onPreview: (color: Rgba) => void; onClose: () => void; showAlpha?: boolean;
}) {
  const live = useContext(EditorLivePreview);
  const [color, setColor] = useState(initial);
  const [hsv, setHsv] = useState(() => toHsv(initial));
  const [hexText, setHexText] = useState(() => hex(initial));
  const validHex = /^#?[\da-f]{6}$/i.test(hexText.trim());
  const [h, s, v] = hsv;
  const resetHsv = toHsv(resetColor);
  const roundedHue = Math.min(359, Math.round(h));
  function changeHsv(next: Hsv) {
    const nextColor = fromHsv(next, color[3]);
    setHsv(next);
    setColor(nextColor);
    setHexText(hex(nextColor));
    live(() => onPreview(nextColor));
  }
  function changeRgb(next: Rgba) {
    setColor(next);
    setHsv(toHsv(next));
    setHexText(hex(next));
    live(() => onPreview(next));
  }
  function changeHsvChannel(index: number, value: number) {
    const next = [...hsv] as Hsv;
    next[index] = value;
    changeHsv(next);
  }
  function changeRgbChannel(index: number, value: number) {
    const next = [...color] as Rgba;
    next[index] = value;
    changeRgb(next);
  }
  function changeHex(value: string) {
    const match = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(value.trim());
    if (match) changeRgb([parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16), color[3]]);
    setHexText(value);
  }
  function point(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const unit = (value: number) => Math.min(1, Math.max(0, value));
    changeHsv([h, unit((event.clientX - box.x) / box.width) * 100,
      (1 - unit((event.clientY - box.y) / box.height)) * 100]);
  }

  function close() { live(); onClose(); }

  return createPortal(<ProjectDialog title="Color" onClose={close}>
    <form className="editor-color-form" onSubmit={event => {
      event.preventDefault();
      if (validHex) onApply(color);
    }}>
      <div className="editor-color-plane" style={{ backgroundColor: `hsl(${h} 100% 50%)` }}
        {...resetEditorControl(() => changeHsv([h, resetHsv[1], resetHsv[2]]))}
        onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); point(event); }}
        onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) point(event); }}>
        <span aria-hidden style={{ left: s + '%', top: 100 - v + '%' }} />
      </div>
      <input className="editor-color-hue" type="range" min={0} max={359} value={roundedHue}
        {...resetEditorControl(() => changeHsvChannel(0, resetHsv[0]))}
        aria-label="Hue slider" onChange={event => changeHsv([event.currentTarget.valueAsNumber, s, v])} />
      <div className="editor-color-channels">
        {(['Hue', 'Saturation', 'Value'] as const).map((label, index) => <label key={label}>{label}
          <input type="number" min={0} max={index === 0 ? 359 : 100} value={index === 0 ? roundedHue : Math.round(hsv[index])}
            {...resetEditorControl(() => changeHsvChannel(index, resetHsv[index]))}
            onChange={event => changeHsvChannel(index, Math.min(index === 0 ? 359 : 100, Math.max(0, Number(event.currentTarget.value))))} />
        </label>)}
        {(['Red', 'Green', 'Blue'] as const).map((label, index) => <label key={label}>{label}
          <input type="number" min={0} max={255} value={color[index]}
            {...resetEditorControl(() => changeRgbChannel(index, resetColor[index]))}
            onChange={event => changeRgbChannel(index, byte(Number(event.currentTarget.value)))} />
        </label>)}
      </div>
      <div className="editor-color-footer">
        <div className="alpha-checker editor-color-sample" aria-hidden><div style={{ background: colorCss(color) }} /></div>
        <label>HEX<input required aria-invalid={!validHex} value={hexText}
          {...resetEditorControl(() => changeRgb([resetColor[0], resetColor[1], resetColor[2], color[3]]))}
          onChange={event => changeHex(event.currentTarget.value)} /></label>
        {showAlpha && <label>Alpha<input type="number" min={0} max={255} value={color[3]}
          {...resetEditorControl(() => changeRgb([color[0], color[1], color[2], resetColor[3]]))} onChange={event => {
          const alpha = byte(Number(event.currentTarget.value));
          changeRgb([color[0], color[1], color[2], alpha]);
        }} /></label>}
      </div>
      <div className="dialog-actions">
        <button type="button" onClick={close}>Cancel</button>
        <button type="submit" disabled={!validHex}>OK</button>
      </div>
    </form>
  </ProjectDialog>, document.body);
}

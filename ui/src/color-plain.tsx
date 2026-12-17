import { useState } from 'react';
import { EditorColorDialog } from './editor-color';
import { EditorLivePreview } from './editor-live-preview';
import type { Rgba } from './project-api';

export const colorType = 'forge.color';
const defaultColor = '#808080';
const validHex = /^#[a-f0-9]{6}$/i;

export function readColor(payload: string): string {
  const hex = JSON.parse(payload)?.config?.hex;
  return typeof hex === 'string' && validHex.test(hex) ? hex.toUpperCase() : defaultColor;
}

export function ColorSwatch({ value = defaultColor }: { value?: string }) {
  return <div className="color-swatch" role="img" aria-label={'Color ' + value} style={{ backgroundColor: value }} />;
}

export function ColorPlain({ value = defaultColor, disabled, onSave }: {
  value?: string; disabled: boolean; onSave: (value: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<string>();
  const [saving, setSaving] = useState(false);
  const toRgba = (hex: string): Rgba => [1, 3, 5].map(start => Number.parseInt(hex.slice(start, start + 2), 16))
    .concat(255) as Rgba;
  const fromRgba = (rgba: Rgba) => '#' + rgba.slice(0, 3).map(component => component.toString(16).padStart(2, '0')).join('').toUpperCase();
  function close() { setOpen(false); setPreview(undefined); }
  return <section className="color-plain" aria-label="Color">
    <button type="button" data-help="Choose an opaque sRGB color or type a six-digit hex code. Apply saves the swatch to the project." disabled={disabled || saving} onClick={() => setOpen(true)}>Choose color · {value}</button>
    <ColorSwatch value={preview ?? value} />
    {open && <EditorLivePreview.Provider value={change => change?.()}>
      <EditorColorDialog initial={toRgba(value)} resetColor={toRgba(defaultColor)} showAlpha={false}
      onPreview={rgba => setPreview(fromRgba(rgba))} onClose={close} onApply={rgba => {
        if (saving) return;
        const next = fromRgba(rgba);
        setSaving(true);
        void (next === value ? Promise.resolve(true) : onSave(next)).then(ok => { if (ok) close(); })
          .finally(() => setSaving(false));
      }} />
    </EditorLivePreview.Provider>}
  </section>;
}

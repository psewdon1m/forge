import { Crosshair, FlipHorizontal2, FlipVertical2, Grid3X3, X } from 'lucide-react';
import type { CSSProperties } from 'react';

const tools = [
  ['thirds', 'Rule of thirds', Grid3X3],
  ['axes', 'Center axes', Crosshair],
  ['diagonals', 'Diagonals', X],
  ['flipX', 'Flip horizontally', FlipVertical2],
  ['flipY', 'Flip vertically', FlipHorizontal2],
] as const;

export type MediaViewTool = typeof tools[number][0];
export type MediaView = Partial<Record<MediaViewTool, boolean>>;

export function MediaViewControls({ value, onChange, label = 'View tools', disableFlip = false }: {
  value: MediaView; onChange: (key: MediaViewTool) => void; label?: string; disableFlip?: boolean;
}) {
  return <div className="media-view-tools nodrag nopan nokey" role="group" aria-label={label}
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
    {tools.map(([key, name, Icon]) => <button key={key} type="button" aria-label={name} aria-pressed={value[key] === true}
      title={name} disabled={disableFlip && (key === 'flipX' || key === 'flipY')} onClick={() => onChange(key)}>
      <Icon size={14} aria-hidden />
    </button>)}
  </div>;
}

export function mediaFlip({ flipX, flipY }: MediaView) {
  return flipX || flipY ? 'scale(' + (flipX ? -1 : 1) + ', ' + (flipY ? -1 : 1) + ')' : undefined;
}

const paths = {
  thirds: 'M100 0v300 M200 0v300 M0 100h300 M0 200h300',
  axes: 'M150 0v300 M0 150h300',
  diagonals: 'M0 0l300 300 M300 0L0 300',
};

// Pass the intrinsic aspect when the media uses object-fit: contain inside a larger box.
export function MediaGuides({ value, aspect, style }: { value: MediaView; aspect?: number; style?: CSSProperties }) {
  if (!value.thirds && !value.axes && !value.diagonals) return null;
  const ratio = aspect ?? 1;
  return <svg className="media-guides" aria-hidden="true" viewBox={`0 0 ${300 * ratio} 300`}
    preserveAspectRatio={aspect ? 'xMidYMid meet' : 'none'} style={style}>
    <g transform={`scale(${ratio} 1)`}>
      {(['thirds', 'axes', 'diagonals'] as const).map(key => value[key] &&
        <path key={key} data-guide={key} d={paths[key]} vectorEffect="non-scaling-stroke" />)}
    </g>
  </svg>;
}

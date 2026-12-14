import { useMemo } from 'react';
import { EditorAmount } from './editor-amount';

export const defaultLens = { distortion: 0, squeeze: 1, curvatureX: 0, curvatureY: 0 };
export type EditorLens = typeof defaultLens;
export const lensControls = [
  ['distortion', 'Distortion', -1, 1],
  ['squeeze', 'Anamorphic squeeze', .5, 2],
  ['curvatureX', 'Curvature X', -1, 1],
  ['curvatureY', 'Curvature Y', -1, 1],
] as const;

export function lensSource(x: number, y: number, { distortion, squeeze, curvatureX, curvatureY }: EditorLens) {
  const px = x / squeeze;
  const radial = 1 + distortion * (px * px + y * y) / 2;
  return [px * (radial + curvatureX * y * y), y * (radial + curvatureY * px * px)];
}

function contours(lens: EditorLens) {
  // Draw contours of the source coordinates in the output plane, including folded mappings.
  const steps = 40;
  const length = steps + 1;
  const samples = Array.from({ length: length * length }, (_, i) =>
    lensSource(i % length * 2 / steps - 1, Math.floor(i / length) * 2 / steps - 1, lens));
  const paths = [[], []] as string[][];
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (let y = 0; y < steps; y++) for (let x = 0; x < steps; x++) {
    const vertices = corners.map(([dx, dy]) => samples[(y + dy) * length + x + dx]);
    for (const axis of [0, 1]) {
      for (let line = -4; line <= 4; line++) {
        const level = line / 5;
        const intersections: string[] = [];
        for (let index = 0; index < 4; index++) {
          const next = (index + 1) % 4;
          const a = vertices[index][axis], b = vertices[next][axis];
          if ((a < level) === (b < level)) continue;
          const other = 1 - axis;
          const fraction = (level - a) / (b - a);
          const transverse = vertices[index][other] * (1 - fraction) + vertices[next][other] * fraction;
          if (Math.abs(transverse) > 1.02) continue;
          const [ax, ay] = corners[index], [bx, by] = corners[next];
          intersections.push([x + ax + (bx - ax) * fraction, y + ay + (by - ay) * fraction]
            .map(value => (value * 100 / steps).toFixed(2)).join(','));
        }
        for (let pair = 1; pair < intersections.length; pair += 2) {
          paths[axis].push('M' + intersections[pair - 1] + 'L' + intersections[pair]);
        }
      }
    }
  }
  return paths.map(path => path.join(''));
}

export function LensGrid({ lens }: { lens: EditorLens }) {
  const { distortion, squeeze, curvatureX, curvatureY } = lens;
  const paths = useMemo(() => contours({ distortion, squeeze, curvatureX, curvatureY }),
    [distortion, squeeze, curvatureX, curvatureY]);
  return <svg className="lens-grid" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Lens distortion grid">
    <path d={paths[0]} />
    <path d={paths[1]} />
  </svg>;
}

export function LensInspector({ value, locked, onChange }: {
  value: EditorLens; locked: boolean; onChange: (value: EditorLens) => void;
}) {
  return <fieldset className="editor-inspector nodrag nopan nokey nowheel" disabled={locked}>
    {lensControls.map(([key, label, min, max]) => <EditorAmount key={key} label={label} value={value[key]}
      initial={defaultLens[key]} min={min} max={max} onChange={next => onChange({ ...value, [key]: next })} />)}
  </fieldset>;
}

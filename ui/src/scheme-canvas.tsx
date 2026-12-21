import { monitorLabels } from './monitor-labels';
import type { ProjectPosition, SchemeDocument, SchemeElement, SchemeGraph } from './project-api';
import { ArrowPath } from './space-arrows';

export const schemeLabels: Record<SchemeElement['kind'], string> = {
  rectangle: 'Rectangle', ellipse: 'Circle', diamond: 'Diamond', text: 'Note', line: 'Line',
  note: 'Note', checklist: 'Checklist', asset: 'File', arrow: 'Arrow', import: 'Import', export: 'Export', view: 'Viewer', crop: 'Crop',
  ...monitorLabels,
  background: 'Background', frame: 'Frame', transform: 'Transform', merge: 'Merge', editorText: 'Text',
  tonalAdjustment: 'Tonal Adjustment', chromaticAdjustment: 'Chromatic Adjustment', statisticalAdjustment: 'Statistical Adjustment',
  processingControls: 'Processing Controls', rawDevelop: 'RAW Develop', autoMask: 'Auto Mask', selectObject: 'Select Object', parallax: 'Parallax', exrSlicer: 'EXR Slicer',
  corrector: 'Corrector', curves: 'Curves', contrast: 'Contrast', blur: 'Blur', lens: 'Lens', shapeMask: 'Shape mask', channels: 'Channel Separation',
  inverseMatrix: 'Inverse Matrix', invert: 'Invert',
  junction: 'Junction',
};

export const isFigure = (element: SchemeElement) =>
  element.kind === 'rectangle' || element.kind === 'ellipse' || element.kind === 'diamond' || element.kind === 'line';
export const center = (item: SchemeElement) => ({
  x: item.position.x + item.width / 2, y: item.position.y + item.height / 2,
});
export function rotate(point: ProjectPosition, angle: number): ProjectPosition {
  const a = angle * Math.PI / 180;
  return { x: point.x * Math.cos(a) - point.y * Math.sin(a), y: point.x * Math.sin(a) + point.y * Math.cos(a) };
}

function edgePoint(item: SchemeElement, toward: ProjectPosition) {
  const origin = center(item);
  const delta = rotate({ x: toward.x - origin.x, y: toward.y - origin.y }, -(item.angle ?? 0));
  const x = delta.x / (item.width / 2);
  const y = delta.y / (item.height / 2);
  const ratio = (item.kind === 'ellipse' ? Math.hypot(x, y) : item.kind === 'diamond' ? Math.abs(x) + Math.abs(y)
    : Math.max(Math.abs(x), Math.abs(y))) || 1;
  const edge = rotate({ x: delta.x / ratio, y: delta.y / ratio }, item.angle ?? 0);
  return { x: origin.x + edge.x, y: origin.y + edge.y };
}

export function arrowPoints(item: SchemeElement, elements: ReadonlyMap<string, SchemeElement>) {
  const arrow = item.arrow;
  if (!arrow) return [];
  const points = arrow.points.map(point => ({
    x: item.position.x + point.x * item.width, y: item.position.y + point.y * item.height,
  }));
  const first = arrow.from && elements.get(arrow.from);
  const last = arrow.to && elements.get(arrow.to);
  const end = points.length - 1;
  // Preserve the adjacent Bézier handles as a connected object moves.
  if (first && end > 1) {
    const dx = center(first).x - points[0].x;
    const dy = center(first).y - points[0].y;
    points[1] = { x: points[1].x + dx, y: points[1].y + dy };
  }
  if (last && end > 1) {
    const dx = center(last).x - points[end].x;
    const dy = center(last).y - points[end].y;
    points[end - 1] = { x: points[end - 1].x + dx, y: points[end - 1].y + dy };
  }
  if (first) points[0] = edgePoint(first, end === 1 && last ? center(last) : points[1]);
  if (last) points[end] = edgePoint(last, end === 1 && first ? center(first) : points[end - 1]);
  return points;
}

export function arrowBox(points: ProjectPosition[]) {
  const left = Math.min(...points.map(point => point.x)) - 12;
  const top = Math.min(...points.map(point => point.y)) - 12;
  const width = Math.max(24, Math.ceil(Math.max(...points.map(point => point.x)) - left + 12));
  const height = Math.max(24, Math.ceil(Math.max(...points.map(point => point.y)) - top + 12));
  return { position: { x: left, y: top }, width, height,
    points: points.map(point => ({ x: (point.x - left) / width, y: (point.y - top) / height })) };
}

export function noteValues(graph: SchemeGraph, assetTexts?: ReadonlyMap<string, string>) {
  const elements = new Map(graph.elements.map(item => [item.id, item]));
  const inputs = new Map<string, string[]>();
  for (const line of graph.lines) {
    if (line.sourcePort !== 'text' && line.sourcePort !== 'routed') continue;
    const sources = inputs.get(line.to) ?? [];
    sources.push(line.from);
    inputs.set(line.to, sources);
  }
  const outputs = new Map<string, string>();
  const evaluating = new Set<string>();
  function output(id: string): string {
    const cached = outputs.get(id);
    if (cached !== undefined) return cached;
    const item = elements.get(id);
    if (!item || evaluating.has(id)) return '';
    evaluating.add(id);
    const text = item.asset ? assetTexts?.get(item.asset.versionId) ?? '' : item.kind === 'checklist'
      ? (item.items ?? []).map(task => '- [' + (task.done ? 'x' : ' ') + '] ' + task.label).join('\n')
      : [item.text, ...(inputs.get(id) ?? []).map(output)].filter(Boolean).join('\n\n').slice(0, 256 * 1024);
    evaluating.delete(id);
    outputs.set(id, text);
    return text;
  }
  return new Map([...inputs].map(([id, nodes]) => [id, nodes.map(output).filter(Boolean)]));
}

export function schemeBounds(graph: SchemeGraph) {
  if (!graph.elements.length && !graph.groups?.length) return;
  const elements = new Map(graph.elements.map(item => [item.id, item]));
  const points = graph.elements.flatMap(item => {
    if (item.arrow) return arrowPoints(item, elements);
    const origin = center(item);
    return [-1, 1].flatMap(x => [-1, 1].map(y => {
      const point = rotate({ x: x * item.width / 2, y: y * item.height / 2 }, item.angle ?? 0);
      return { x: origin.x + point.x, y: origin.y + point.y };
    }));
  });
  for (const { frame } of graph.groups ?? []) if (frame) points.push(frame.position,
    { x: frame.position.x + frame.size.width, y: frame.position.y + frame.size.height });
  const left = Math.min(...points.map(point => point.x));
  const right = Math.max(...points.map(point => point.x));
  const top = Math.min(...points.map(point => point.y));
  const bottom = Math.max(...points.map(point => point.y));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function FigureGeometry({ kind, width, height }: Pick<SchemeElement, 'kind' | 'width' | 'height'>) {
  const x = width / 2;
  const y = height / 2;
  switch (kind) {
    case 'rectangle': return <rect width={width} height={height} />;
    case 'ellipse': return <ellipse cx={x} cy={y} rx={x} ry={y} />;
    case 'diamond': return <polygon points={x + ',0 ' + width + ',' + y + ' ' + x + ',' + height + ' 0,' + y} />;
    case 'line': return <line x1="0" x2={width} y1={y} y2={y} />;
    default: return null;
  }
}

export function SchemePreview({ document, print }: { document: SchemeDocument;
  print?: { width: number; height: number; margin: number; pictures: ReadonlySet<string> };
}) {
  const bounds = schemeBounds(document);
  if (!bounds) return null;
  const elements = new Map(document.elements.map(item => [item.id, item]));
  const margin = print?.margin ?? 12;
  return <svg className="scheme-preview" role="img" aria-label="Schematic preview" xmlns="http://www.w3.org/2000/svg"
    width={print?.width} height={print?.height}
    viewBox={`${bounds.x - margin} ${bounds.y - margin} ${bounds.width + margin * 2} ${bounds.height + margin * 2}`}>
    {(document.groups ?? []).map(({ id, label, frame, color }) => frame && <g key={id} className="scheme-preview-group" data-space-color={color}
      transform={`translate(${frame.position.x} ${frame.position.y})`}>
      <rect className="scheme-check-frame" width={frame.size.width} height={frame.size.height} />
      {label && <text y={-3}>{label}</text>}
    </g>)}
    {document.lines.map(line => {
      const from = elements.get(line.from);
      const to = elements.get(line.to);
      if (!from || !to) return null;
      const start = { x: from.position.x + from.width, y: center(from).y };
      const end = { x: to.position.x, y: center(to).y };
      const mid = (start.x + end.x) / 2;
      return <g key={line.id}>
        <path className="scheme-legacy-line" d={line.route === 'straight' ?
          `M${start.x} ${start.y} L${end.x} ${end.y}` :
          `M${start.x} ${start.y} H${mid} V${end.y} H${end.x}`} />
        {line.text && <text x={mid} y={(start.y + end.y) / 2 - 3} textAnchor="middle">{line.text}</text>}
      </g>;
    })}
    {document.elements.filter(item => !item.arrow).map(item => <g key={item.id} data-space-color={item.color}
      transform={`translate(${item.position.x} ${item.position.y}) rotate(${item.angle ?? 0} ${item.width / 2} ${item.height / 2})`}>
      {isFigure(item) && <g className="scheme-figure"><FigureGeometry {...item} /></g>}
      {item.kind === 'checklist' && <rect className="scheme-check-frame" width={item.width} height={item.height} />}
      {item.kind === 'junction' && <>
        <rect className="scheme-check-frame" width={item.width} height={item.height} />
        <text x={item.width / 2} y={item.height / 2} textAnchor="middle" dominantBaseline="central" className="junction-label">TextContent</text>
      </>}
      {(item.kind === 'note' || item.kind === 'text') && <path className="scheme-note-rule" d={`M0 0 V${item.height}`} />}
      {print && item.asset && <>
        <rect className="scheme-check-frame" width={item.width} height={item.height} />
        <foreignObject x={8} y={4} width={Math.max(1, item.width - 16)} height="24">
          <div className="scheme-print-file">{item.asset.name}</div>
        </foreignObject>
        <line className="scheme-legacy-line" x1={0} x2={item.width} y1={28} y2={28} />
        {print.pictures.has(item.asset.versionId) && item.height > 42 && <image
          href={'forge-scheme-image:' + item.asset.versionId} x={8} y={34}
          width={Math.max(1, item.width - 16)} height={item.height - 42} preserveAspectRatio="xMidYMid meet" />}
      </>}
      {(item.kind === 'checklist' || item.text && !(print && item.asset)) && <foreignObject width={item.width} height={item.height}>
        {item.kind === 'checklist' ? <div className="scheme-check-preview">
          <strong>{item.text || 'Checklist'}</strong>
          {item.items?.map(task => <div key={task.id}><i data-done={task.done} />{task.label}</div>)}
        </div> : <div className={'scheme-preview-text' + (isFigure(item) ? ' scheme-preview-centered' : '')}>{item.text}</div>}
      </foreignObject>}
    </g>)}
    {document.elements.filter(item => item.arrow).map(item => <g key={item.id} data-space-color={item.color}>
      <ArrowPath points={arrowPoints(item, elements)} />
    </g>)}
  </svg>;
}

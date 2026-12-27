import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useStore, type Edge, type Node as FlowNode } from '@xyflow/react';
import { Check } from 'lucide-react';
import type { Command } from './project-chrome';
import type { ProjectPosition, SpaceColor } from './project-api';
import { arrowPathData, type ArrowDrawing } from './space-arrows';

const mapWidth = 218;
const mapHeight = 114;
const margin = 8;
export const spaceColors: readonly SpaceColor[] = ['red', 'amber', 'green', 'teal', 'blue', 'violet'];

type SpaceNode = FlowNode<{ kind?: string; color?: SpaceColor; arrow?: ArrowDrawing; size?: { width: number; height: number } }>;

export function spaceNodeSize(node: SpaceNode) {
  return {
    width: node.measured?.width || node.width || node.data.size?.width || (node.data.arrow ? 160 : 232),
    height: node.measured?.height || node.height || node.data.size?.height || (node.data.arrow ? 64 : 116),
  };
}

export function SpaceMinimap({ nodes, edges, navigate, label = 'Space minimap' }: {
  nodes: SpaceNode[]; edges: Edge[]; navigate: (point: ProjectPosition) => void; label?: string;
}) {
  const [x, y, zoom] = useStore(state => state.transform);
  const width = useStore(state => state.width);
  const height = useStore(state => state.height);
  const pointer = useRef<number | undefined>(undefined);
  const graph = useMemo(() => {
    if (!nodes.length) return undefined;
    const boxes = nodes.map(node => ({
      id: node.id, x: node.position.x, y: node.position.y, selected: node.selected,
      ...spaceNodeSize(node),
      color: node.data.color,
      arrow: node.data.arrow,
      isGroup: node.data.kind === 'group',
    }));
    const left = Math.min(...boxes.map(box => box.x));
    const top = Math.min(...boxes.map(box => box.y));
    const right = Math.max(...boxes.map(box => box.x + box.width));
    const bottom = Math.max(...boxes.map(box => box.y + box.height));
    const scale = Math.min((mapWidth - margin * 2) / (right - left), (mapHeight - margin * 2) / (bottom - top));
    const offsetX = (mapWidth - (right - left) * scale) / 2 - left * scale;
    const offsetY = (mapHeight - (bottom - top) * scale) / 2 - top * scale;
    const positions = new Map(boxes.map(box => [box.id, box]));
    return { boxes, scale, offsetX, offsetY, lines: edges.flatMap(edge => {
      const source = positions.get(edge.source);
      const target = positions.get(edge.target);
      return source && target ? [{ id: edge.id, source, target }] : [];
    }) };
  }, [nodes, edges]);

  function move(event: ReactPointerEvent<SVGSVGElement>) {
    if (!graph) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    navigate({
      x: ((event.clientX - bounds.left) * mapWidth / bounds.width - graph.offsetX) / graph.scale,
      y: ((event.clientY - bounds.top) * mapHeight / bounds.height - graph.offsetY) / graph.scale,
    });
  }

  return <svg className="space-minimap" aria-label={label} role="group" tabIndex={graph ? 0 : undefined}
    data-help={graph ? 'Click or drag on the minimap to move the canvas view. Use the arrow keys when it has focus.' : 'off'}
    viewBox={'0 0 ' + mapWidth + ' ' + mapHeight}
    onPointerDown={event => {
      if (!graph || event.button !== 0) return;
      event.currentTarget.focus();
      pointer.current = event.pointerId;
      event.currentTarget.setPointerCapture(event.pointerId);
      move(event);
    }}
    onPointerMove={event => { if (pointer.current === event.pointerId) move(event); }}
    onLostPointerCapture={() => { pointer.current = undefined; }}
    onKeyDown={event => {
      const xDirection = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
      const yDirection = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
      if (!graph || (!xDirection && !yDirection)) return;
      event.preventDefault();
      event.stopPropagation();
      navigate({ x: (width / 2 - x + xDirection * width * .2) / zoom,
        y: (height / 2 - y + yDirection * height * .2) / zoom });
    }}>
    {graph && <>
      {graph.lines.map(({ id, source, target }) => <line className="minimap-edge" key={id}
        x1={graph.offsetX + (source.x + source.width) * graph.scale}
        x2={graph.offsetX + target.x * graph.scale}
        y1={graph.offsetY + (source.y + source.height / 2) * graph.scale}
        y2={graph.offsetY + (target.y + target.height / 2) * graph.scale} />)}
      {graph.boxes.map(box => {
        const left = graph.offsetX + box.x * graph.scale;
        const top = graph.offsetY + box.y * graph.scale;
        const width = box.width * graph.scale;
        const height = box.height * graph.scale;
        if (box.arrow) return <path className="minimap-arrow" key={box.id} data-node-id={box.id} data-selected={Boolean(box.selected)}
          data-space-color={box.color}
          d={arrowPathData(box.arrow.points.map(point => ({
            x: left + point.x * width, y: top + point.y * height,
          })))} />;
        const stroke = Math.min(box.selected ? 1.4 : .7, width / 4, height / 4);
        return <rect className={box.isGroup ? "minimap-node minimap-group" : "minimap-node"} data-node-id={box.id} data-selected={Boolean(box.selected)} key={box.id}
          data-space-color={box.color}
          x={left + stroke / 2} y={top + stroke / 2}
          width={width - stroke} height={height - stroke} strokeWidth={stroke} />;
      })}
      <rect className="minimap-viewport" x={graph.offsetX - x * graph.scale / zoom}
        y={graph.offsetY - y * graph.scale / zoom}
        width={width * graph.scale / zoom} height={height * graph.scale / zoom} />
    </>}
  </svg>;
}

const commandNames = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

export function SpaceCommandMenu({ title, screen, commands, templates = [], search = false, twoColumns = false, hideScrollbar = false, onClose, onSelect }: {
  title: string; screen: ProjectPosition; commands: Command[]; templates?: Command[]; search?: boolean; twoColumns?: boolean;
  hideScrollbar?: boolean;
  onClose: (focus: boolean) => void; onSelect: (command: Command) => void;
}) {
  const popup = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const filter = (command: Command) => !search || command.label.toLowerCase().includes(query.trim().toLowerCase());
  const matchingTemplates = templates.filter(filter);
  const matches = commands.filter(filter);
  if (twoColumns) matches.sort((left, right) => commandNames.compare(left.label, right.label));
  const rows = twoColumns ? Math.ceil(matches.length / 2) : 0;

  useLayoutEffect(() => {
    const menu = popup.current;
    const canvas = menu?.parentElement;
    if (!menu || !canvas) return;
    function place() {
      if (!menu || !canvas) return;
      const area = canvas.getBoundingClientRect();
      const left = Math.max(8, Math.min(screen.x - area.left, area.width - menu.offsetWidth - 8));
      const top = Math.max(8, Math.min(screen.y - area.top, area.height - menu.offsetHeight - 8));
      menu.style.left = left + 'px';
      menu.style.top = top + 'px';
    }
    place();
    (searchInput.current ?? menu.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? menu).focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(canvas);
    observer.observe(menu);
    const dismiss = (event: PointerEvent) => { if (!menu.contains(event.target as Node)) onClose(false); };
    const blur = () => onClose(false);
    document.addEventListener('pointerdown', dismiss, true);
    window.addEventListener('blur', blur);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', dismiss, true);
      window.removeEventListener('blur', blur);
    };
  }, [screen, title, onClose]);

  return <div className="command-popup space-command-menu" data-searchable={search || undefined} data-two-columns={twoColumns || undefined}
    data-hide-scrollbar={hideScrollbar || undefined}
    ref={popup} tabIndex={-1} role="menu" aria-label={title}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose(true);
        return;
      }
      const input = searchInput.current;
      if (input && event.target !== input && !event.ctrlKey && !event.metaKey && !event.altKey &&
        event.key.length === 1 && event.key !== ' ') {
        event.preventDefault();
        event.stopPropagation();
        setQuery(value => value + event.key);
        input.focus({ preventScroll: true });
        event.currentTarget.scrollTop = 0;
        return;
      }
      if (twoColumns && event.target !== input && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        const parent = (event.target as Element).closest('.command-group, .template-commands');
        const items = Array.from(parent?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') ?? []);
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        const step = parent?.classList.contains('template-commands') ? 1 : rows;
        const neighbor = items[index + (event.key === 'ArrowRight' ? step : -step)];
        if (index >= 0 && neighbor && !neighbor.disabled) {
          event.preventDefault();
          event.stopPropagation();
          neighbor.focus();
        }
        return;
      }
      if (input && event.target === input && query && (event.key === 'Home' || event.key === 'End')) return;
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const entries = Array.from(popup.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
      if (!entries.length) return;
      event.preventDefault();
      event.stopPropagation();
      const index = entries.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1
        : index < 0 ? (event.key === 'ArrowDown' ? 0 : entries.length - 1)
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length;
      entries[next]?.focus();
    }}>
    {search && <input ref={searchInput} className="space-command-search" aria-label="Search objects"
      data-empty={!query.trim() || undefined} tabIndex={-1} value={query}
      onChange={event => {
        setQuery(event.currentTarget.value);
        if (popup.current) popup.current.scrollTop = 0;
      }}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        const first = [...matchingTemplates, ...matches].find(command => !command.disabled);
        if (first) onSelect(first);
      }} />}
    {matchingTemplates.length > 0 && <div className="template-commands" role="group" aria-label="Templates">
      <div className="command-group-title">Templates</div>
      {matchingTemplates.map(item => <button type="button" role="menuitem" key={item.key}
        aria-label={item.label} data-help={item.help} onClick={() => onSelect(item)}>
        {item.icon}<span>{item.label}</span>
      </button>)}
    </div>}
    <div className="command-group" style={rows > 0 ? { gridTemplateRows: 'repeat(' + rows + ', auto)' } : undefined}>
      {matches.length === 0 && matchingTemplates.length === 0 && <p role="status" className="space-command-empty">{query.trim() ? 'No matching objects' : 'No compatible objects'}</p>}
      {matches.map(command => <button key={command.label} type="button" data-help={command.help}
        role={command.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={command.checked} disabled={command.disabled}
        onClick={() => onSelect(command)}>
        {command.icon && <span className="command-icon" aria-hidden="true">{command.icon}</span>}
        <span className="command-label">{command.label}</span>
        {command.checked && <Check size={13} aria-hidden="true" />}
        {command.shortcut && <kbd aria-hidden="true">{command.shortcut}</kbd>}
      </button>)}
    </div>
  </div>;
}

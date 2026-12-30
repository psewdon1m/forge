import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useStore, type Edge, type Node as FlowNode } from '@xyflow/react';
import { Check } from 'lucide-react';
import type { Command } from './project-chrome';
import { CanvasPreviewContext } from './canvas-text-card';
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

const recentLimit = 4;
const recentKey = (scope: string) => 'forge:recent-nodes:' + scope;

function recentNodes(scope: string, commands: Command[]) {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(recentKey(scope)) ?? '[]');
    if (!Array.isArray(ids)) return [];
    const byId = new Map(commands.map(command => [command.key, command]));
    return [...new Set(ids)].flatMap(id => {
      const command = typeof id === 'string' ? byId.get(id) : undefined;
      return command ? [command] : [];
    }).slice(0, recentLimit);
  } catch { return []; }
}

type DragPoint = ProjectPosition & { impulse?: ProjectPosition };

export function landSpaceItems(canvas: HTMLElement, ids: Set<string>, impulse: ProjectPosition, zoom: number) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // Animate the independent translate property, leaving React Flow's positioning transform intact.
  // Finish the preview's trailing motion in one pass, without reversing direction.
  const frames = [
    { translate: `${-impulse.x * .18 / zoom}px ${-impulse.y * .18 / zoom}px` },
    { translate: '0px 0px' },
  ];
  let remaining = 3;
  function play() {
    if (!canvas.isConnected || canvas.hidden) return;
    // React Flow draws links after measuring the newly inserted cards.
    const items = Array.from(canvas.querySelectorAll<HTMLElement>('.react-flow__node, .react-flow__edge'))
      .filter(item => item.dataset.id && ids.has(item.dataset.id));
    if (items.length < ids.size && remaining-- > 0) {
      requestAnimationFrame(play);
      return;
    }
    for (const item of items) {
      item.animate(frames, { duration: 120, easing: 'ease-out', id: 'space-landing' });
    }
  }
  requestAnimationFrame(play);
}

function CanvasItemPreview({ command, point }: { command: Command; point: DragPoint }) {
  const zoom = useStore(state => state.transform[2]);
  const content = useMemo(() => command.dragPreview?.(), [command]);
  const surface = useRef<HTMLDivElement>(null);
  const compactness = useRef(0);
  useLayoutEffect(() => {
    const item = surface.current;
    if (!item) return;
    // Measure in canvas units so zooming does not change the tilt of the same item.
    const size = Math.max(item.offsetWidth, item.offsetHeight);
    compactness.current = Math.max(0, Math.min(1, (600 - size) / 340));
  }, [content]);
  useLayoutEffect(() => {
    if (!point.impulse || !surface.current) return;
    // The outer preview stays at the pointer. Only the lifted surface trails it.
    const item = surface.current;
    const { x, y } = point.impulse;
    item.style.translate = `${-x * .18 / zoom}px ${-y * .18 / zoom}px`;
    // Tip the leading edge away from the viewer, with no rotation in the canvas plane.
    const angle = .6 + compactness.current * 1.0;
    const distance = (900 - compactness.current * 420) / zoom;
    item.style.transform = `perspective(${distance}px) rotateX(${y * angle}deg) rotateY(${-x * angle}deg)`;
    const settle = window.setTimeout(() => {
      item.style.translate = '';
      item.style.transform = '';
    }, 55);
    return () => window.clearTimeout(settle);
  }, [point, zoom]);
  return <div aria-hidden="true" inert className="canvas-item-preview"
    style={{ left: point.x, top: point.y, transform: 'scale(' + zoom + ')' }}>
    <div ref={surface} className={point.impulse ? 'space-drag-surface' : undefined}>
      <CanvasPreviewContext.Provider value>{content}</CanvasPreviewContext.Provider>
    </div>
  </div>;
}

export function SpaceCommandMenu({ title, screen, commands, canvasItems = false, recentScope, templates = [], search = false, twoColumns = false, hideScrollbar = false, onClose, onSelect }: {
  title: string; screen: ProjectPosition; commands: Command[]; templates?: Command[]; search?: boolean; twoColumns?: boolean;
  canvasItems?: boolean; hideScrollbar?: boolean; recentScope?: 'space' | 'pipeline';
  onClose: (focus: boolean) => void; onSelect: (command: Command, point?: ProjectPosition, impulse?: ProjectPosition) => void;
}) {
  const popup = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const filter = (command: Command) => !search || command.label.toLowerCase().includes(query.trim().toLowerCase());
  const recent = recentScope && !query.trim() ? recentNodes(recentScope, commands) : [];
  const allTemplates = templates.filter(filter);
  const matches = commands.filter(filter);
  if (twoColumns) matches.sort((left, right) => commandNames.compare(left.label, right.label));
  const rows = twoColumns && !recentScope ? Math.ceil(matches.length / 2) : 0;

  const drag = useRef<{
    command: Command; pointer: number; start: ProjectPosition;
    last: ProjectPosition; time: number; impulse?: ProjectPosition;
  } | undefined>(undefined);
  const [preview, setPreview] = useState<DragPoint>();
  const suppressClick = useRef(false);

  function select(command: Command, point?: ProjectPosition, impulse?: ProjectPosition) {
    if (recentScope && command.key && commands.includes(command)) {
      const ids = [command.key, ...recentNodes(recentScope, commands).map(item => item.key).filter(key => key !== command.key)];
      try { localStorage.setItem(recentKey(recentScope), JSON.stringify(ids.slice(0, recentLimit))); }
      catch { /* The menu still works when profile storage is unavailable. */ }
    }
    onSelect(command, point, impulse);
  }

  function itemHelp(command: Command) {
    if (!canvasItems || !command.dragPreview || command.disabled) return command.help;
    const placement = 'Click to use the menu position. Drag to see the actual size at this zoom and place the top-left corner at the pointer.';
    return command.help ? command.help + ' ' + placement : placement;
  }

  function itemEvents(command: Command) {
    return {
      onClick: () => select(command),
      onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => {
        if (!canvasItems || command.disabled || !event.isPrimary || event.button !== 0) return;
        suppressClick.current = false;
        const start = { x: event.clientX, y: event.clientY };
        drag.current = { command, pointer: event.pointerId, start, last: start, time: event.timeStamp,
          impulse: !matchMedia('(prefers-reduced-motion: reduce)').matches
            ? { x: 0, y: 0 } : undefined };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
    };
  }

  function moveItem(event: ReactPointerEvent) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) return;
    if (!preview && Math.hypot(event.clientX - active.start.x, event.clientY - active.start.y) < 5) return;
    const bounds = popup.current?.parentElement?.getBoundingClientRect();
    if (!bounds) return;
    suppressClick.current = true;
    if (active.impulse) {
      const elapsed = Math.max(8, event.timeStamp - active.time);
      const blend = 1 - Math.exp(-elapsed / 32);
      const x = active.impulse.x * (1 - blend) + (event.clientX - active.last.x) / elapsed * 6 * blend;
      const y = active.impulse.y * (1 - blend) + (event.clientY - active.last.y) / elapsed * 6 * blend;
      const limit = Math.max(1, Math.hypot(x, y) / 8);
      active.impulse = { x: x / limit, y: y / limit };
      active.last = { x: event.clientX, y: event.clientY };
      active.time = event.timeStamp;
    }
    setPreview({ x: event.clientX - bounds.left, y: event.clientY - bounds.top, impulse: active.impulse });
  }

  function finishItem(event: ReactPointerEvent, cancel = false) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) return;
    drag.current = undefined;
    setPreview(undefined);
    if (cancel || !suppressClick.current || active.command.disabled) return;
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (target?.matches('.react-flow__pane') && popup.current?.parentElement?.contains(target)) {
      const decay = Math.exp(-Math.max(0, event.timeStamp - active.time) / 65);
      const impulse = active.impulse && { x: active.impulse.x * decay, y: active.impulse.y * decay };
      select(active.command, { x: event.clientX, y: event.clientY }, impulse);
    }
  }

  useLayoutEffect(() => {
    if (!recentScope) return;
    popup.current?.querySelectorAll<HTMLElement>('.command-group, .template-commands').forEach(column => {
      column.scrollTop = 0;
    });
  }, [query, recentScope]);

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

  return <><div className="command-popup space-command-menu" data-canvas-items={canvasItems || undefined} data-dragging={!!preview || undefined} data-searchable={search || undefined} data-two-columns={twoColumns && !recentScope || undefined}
    data-nodes={recentScope}
    onWheel={recentScope ? event => event.stopPropagation() : undefined}
    data-hide-scrollbar={hideScrollbar || undefined}
    ref={popup} tabIndex={-1} role="menu" aria-label={title}
    onPointerMove={moveItem} onPointerUp={event => finishItem(event)}
    onPointerCancel={event => finishItem(event, true)} onLostPointerCapture={event => finishItem(event, true)}
    onClickCapture={event => {
      if (event.detail && suppressClick.current) {
        event.stopPropagation();
        suppressClick.current = false;
      }
    }}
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
        return;
      }
      if (twoColumns && event.target !== input && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        const parent = (event.target as Element).closest('.command-group, .template-commands, .recent-nodes');
        const items = Array.from(parent?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') ?? []);
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        const right = event.key === 'ArrowRight';
        if (index < 0) return;
        let neighbor: HTMLButtonElement | undefined;
        if (recentScope) {
          const column = right ? parent?.nextElementSibling : parent?.previousElementSibling;
          const choices = column?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
          if (choices?.length) neighbor = choices[Math.min(index, choices.length - 1)];
        } else {
          neighbor = items[index + (right ? rows : -rows)];
        }
        if (neighbor && !neighbor.disabled) {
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
      }}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        const first = [...allTemplates, ...matches].find(command => !command.disabled);
        if (first) select(first);
      }} />}
    {recent.length > 0 && <div className="recent-nodes" role="group" aria-label="Recents">
      <span className="command-group-title">Recents</span>
      {recent.map(command => <button key={command.key} type="button" role="menuitem"
        aria-label={'Recent: ' + command.label} data-help={itemHelp(command)} disabled={command.disabled}
        {...itemEvents(command)}>
        {command.icon}<span>{command.label}</span>
      </button>)}
    </div>}
    <div className="command-group" style={rows > 0 ? {
      gridTemplateRows: 'repeat(' + rows + ', auto)',
    } : undefined}>
      {matches.length === 0 && allTemplates.length === 0 && <p role="status" className="space-command-empty">{query.trim() ? 'No matching objects' : 'No compatible objects'}</p>}
      {matches.map(command => <button key={command.key ?? command.label} type="button" data-help={itemHelp(command)}
        role={command.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={command.checked} disabled={command.disabled}
        {...itemEvents(command)}>
        {command.icon && <span className="command-icon" aria-hidden="true">{command.icon}</span>}
        <span className="command-label">{command.label}</span>
        {command.checked && <Check size={13} aria-hidden="true" />}
        {command.shortcut && <kbd aria-hidden="true">{command.shortcut}</kbd>}
      </button>)}
    </div>
    {(allTemplates.length > 0 || (recentScope && !query.trim())) && <div className="template-commands" role="group" aria-label="Templates">
      <div className="command-group-title">Templates</div>
      {allTemplates.map(item => <button type="button" role="menuitem" key={item.key}
        aria-label={item.label} data-help={itemHelp(item)} {...itemEvents(item)}>
        {item.icon}<span>{item.label}</span>
      </button>)}
    </div>}
  </div>
  {preview && drag.current && <CanvasItemPreview command={drag.current.command} point={preview} />}</>;
}

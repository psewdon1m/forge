import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useStore, type Edge, type Node as FlowNode } from '@xyflow/react';
import { Check, ChevronLeft, ChevronRight } from 'lucide-react';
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

function PageArrows({ name, current, count, change }: {
  name: string; current: number; count: number; change: (page: number) => void;
}) {
  if (count <= 1) return null;
  return <div className="node-pages">
    <button type="button" aria-label={'Previous ' + name + ' page'} disabled={current === 0}
      onClick={() => change(current - 1)}><ChevronLeft size={14} /></button>
    <span>{current + 1} / {count}</span>
    <button type="button" aria-label={'Next ' + name + ' page'} disabled={current + 1 === count}
      onClick={() => change(current + 1)}><ChevronRight size={14} /></button>
  </div>;
}

function CanvasItemPreview({ command, point }: { command: Command; point: ProjectPosition }) {
  const zoom = useStore(state => state.transform[2]);
  const content = useMemo(() => command.dragPreview?.(), [command]);
  return <div aria-hidden="true" inert className="canvas-item-preview"
    style={{ left: point.x, top: point.y, transform: 'scale(' + zoom + ')' }}>
    <CanvasPreviewContext.Provider value>{content}</CanvasPreviewContext.Provider>
  </div>;
}

export function SpaceCommandMenu({ title, screen, commands, canvasItems = false, recentScope, templates = [], search = false, twoColumns = false, hideScrollbar = false, onClose, onSelect }: {
  title: string; screen: ProjectPosition; commands: Command[]; templates?: Command[]; search?: boolean; twoColumns?: boolean;
  canvasItems?: boolean; hideScrollbar?: boolean; recentScope?: 'space' | 'pipeline';
  onClose: (focus: boolean) => void; onSelect: (command: Command, point?: ProjectPosition) => void;
}) {
  const popup = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const filter = (command: Command) => !search || command.label.toLowerCase().includes(query.trim().toLowerCase());
  const [bounds, setBounds] = useState({ width: 720, height: 800 });
  const [nodePage, setNodePage] = useState(0);
  const [templatePage, setTemplatePage] = useState(0);
  const recent = recentScope && !query.trim() ? recentNodes(recentScope, commands) : [];
  const allTemplates = templates.filter(filter);
  const matches = commands.filter(filter);
  if (twoColumns) matches.sort((left, right) => commandNames.compare(left.label, right.label));
  const available = bounds.height - (recent.length ? 38 : query.trim() ? 32 : 0);
  const fullRows = Math.ceil(matches.length / 2);
  const needsPages = recentScope && fullRows * 22 + 10 > available;
  const capacity = needsPages ? Math.max(1, Math.floor((available - 40) / 22)) * 2 : Math.max(1, matches.length);
  const nodePages = Math.ceil(matches.length / capacity);
  const currentNodePage = Math.min(nodePage, Math.max(0, nodePages - 1));
  const visibleNodes = matches.slice(currentNodePage * capacity, (currentNodePage + 1) * capacity);
  const rows = twoColumns ? Math.ceil(visibleNodes.length / 2) : 0;
  const rowHeight = Math.min(30, Math.max(22, Math.floor((available - (needsPages ? 40 : 10)) / Math.max(1, rows))));
  const templateColumns = matches.length ? 1 : Math.max(1, Math.floor((Math.min(bounds.width, 720) - 16) / 218));
  const templateCapacity = recentScope ? Math.max(1, Math.floor((available - 38) / 120)) * templateColumns : Math.max(1, allTemplates.length);
  const templatePages = Math.ceil(allTemplates.length / templateCapacity);
  const currentTemplatePage = Math.min(templatePage, Math.max(0, templatePages - 1));
  const matchingTemplates = allTemplates.slice(currentTemplatePage * templateCapacity, (currentTemplatePage + 1) * templateCapacity);

  const drag = useRef<{ command: Command; pointer: number; start: ProjectPosition } | undefined>(undefined);
  const [preview, setPreview] = useState<ProjectPosition>();
  const suppressClick = useRef(false);

  function select(command: Command, point?: ProjectPosition) {
    if (recentScope && command.key && commands.includes(command)) {
      const ids = [command.key, ...recentNodes(recentScope, commands).map(item => item.key).filter(key => key !== command.key)];
      try { localStorage.setItem(recentKey(recentScope), JSON.stringify(ids.slice(0, recentLimit))); }
      catch { /* The menu still works when profile storage is unavailable. */ }
    }
    onSelect(command, point);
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
        drag.current = { command, pointer: event.pointerId, start: { x: event.clientX, y: event.clientY } };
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
    setPreview({ x: event.clientX - bounds.left, y: event.clientY - bounds.top });
  }

  function finishItem(event: ReactPointerEvent, cancel = false) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) return;
    drag.current = undefined;
    setPreview(undefined);
    if (cancel || !suppressClick.current || active.command.disabled) return;
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (target?.matches('.react-flow__pane') && popup.current?.parentElement?.contains(target)) {
      select(active.command, { x: event.clientX, y: event.clientY });
    }
  }

  useLayoutEffect(() => {
    setNodePage(0);
    setTemplatePage(0);
  }, [query]);  useLayoutEffect(() => {
    const menu = popup.current;
    const canvas = menu?.parentElement;
    if (!menu || !canvas) return;
    function place() {
      if (!menu || !canvas) return;
      const area = canvas.getBoundingClientRect();
      if (recentScope) {
        const width = Math.floor(area.width) - 16;
        const height = Math.floor(area.height) - 16;
        setBounds(previous => previous.width === width && previous.height === height ? previous : { width, height });
      }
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
  }, [screen, title, onClose, recentScope]);

  return <><div className="command-popup space-command-menu" data-canvas-items={canvasItems || undefined} data-dragging={!!preview || undefined} data-searchable={search || undefined} data-two-columns={twoColumns || undefined}
    data-nodes={recentScope} data-templates={matchingTemplates.length > 0 || undefined}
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
        if (parent?.classList.contains('recent-nodes')) {
          neighbor = items[index + (right ? 1 : -1)];
        } else if (parent?.classList.contains('template-commands')) {
          const nodes = popup.current?.querySelectorAll<HTMLButtonElement>('.command-group button');
          if (!right && nodes?.length) neighbor = nodes[Math.min(rows + index, nodes.length - 1)];
        } else if (right && index >= rows) {
          const cards = popup.current?.querySelectorAll<HTMLButtonElement>('.template-commands button[role=menuitem]');
          if (cards?.length) neighbor = cards[Math.min(index - rows, cards.length - 1)];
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
        const first = [...matchingTemplates, ...visibleNodes].find(command => !command.disabled);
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
    {needsPages && <PageArrows name="nodes" current={currentNodePage} count={nodePages} change={setNodePage} />}
    <div className="command-group" style={rows > 0 ? {
      gridTemplateRows: 'repeat(' + rows + ', ' + (recentScope ? rowHeight + 'px' : 'auto') + ')',
    } : undefined}>
      {matches.length === 0 && matchingTemplates.length === 0 && <p role="status" className="space-command-empty">{query.trim() ? 'No matching objects' : 'No compatible objects'}</p>}
      {visibleNodes.map(command => <button key={command.key ?? command.label} type="button" data-help={itemHelp(command)}
        role={command.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={command.checked} disabled={command.disabled}
        {...itemEvents(command)}>
        {command.icon && <span className="command-icon" aria-hidden="true">{command.icon}</span>}
        <span className="command-label">{command.label}</span>
        {command.checked && <Check size={13} aria-hidden="true" />}
        {command.shortcut && <kbd aria-hidden="true">{command.shortcut}</kbd>}
      </button>)}
    </div>
    {matchingTemplates.length > 0 && <div className="template-commands" role="group" aria-label="Templates">
      <div className="command-group-title">Templates
        <PageArrows name="templates" current={currentTemplatePage} count={templatePages} change={setTemplatePage} />
      </div>
      {matchingTemplates.map(item => <button type="button" role="menuitem" key={item.key}
        aria-label={item.label} data-help={itemHelp(item)} {...itemEvents(item)}>
        {item.icon}<span>{item.label}</span>
      </button>)}
    </div>}
  </div>
  {preview && drag.current && <CanvasItemPreview command={drag.current.command} point={preview} />}</>;
}

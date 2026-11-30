import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { CircleHelp } from 'lucide-react';
import { describeControl } from './control-help-text';
import './control-help.css';

const dwell = 950;
const stillRadius = 3;
const visibleFor = 5200;
const edge = 8;
const controlSelector = [
  'button', 'input:not([type="hidden"])', 'textarea', 'select', 'summary', 'a[href]', '[contenteditable="true"]',
  '[role="button"]', '[role="slider"]', '[role="switch"]', '[role="tab"]', '[role="combobox"]', '[role="spinbutton"]',
  '[role="checkbox"]', '[role="radio"]', '[role^="menuitem"]', '[data-help]',
].join(',');

type Point = { x: number; y: number };
type Hover = { control: Element; point: Point; blocked: boolean; nativeTitle: string | null; suppressedTitle: boolean };

function findControl(target: EventTarget | null) {
  if (!(target instanceof Element) || target.closest('[data-help="off"], [inert]')) return null;
  return target.closest(controlSelector);
}

function clean(value: string | null | undefined) {
  return value?.replace(/\s+/g, ' ').trim() || '';
}

function limit(value: string, length: number) {
  return value.length <= length ? value : value.slice(0, length - 1).trimEnd().replace(/[\uD800-\uDBFF]$/, '') + '…';
}

function labelText(label: Element) {
  const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const nested = node.parentElement?.closest('svg, input, select, textarea, output, small, [aria-hidden="true"]');
    if (nested && label !== nested && label.contains(nested)) continue;
    const text = clean(node.textContent);
    if (text) parts.push(text);
  }
  return parts.join(' ');
}

function hintFor(control: Element, nativeTitle: string | null) {
  const field = control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement;
  const enclosingLabel = field ? control.labels?.[0] : undefined;
  const labelledBy = control.getAttribute('aria-labelledby')?.split(/\s+/)
    .map(id => document.getElementById(id)?.textContent).filter(Boolean).join(' ');
  const title = clean(control.getAttribute('title')) || clean(nativeTitle);
  const label = clean(control.getAttribute('aria-label')) || clean(labelledBy) || clean(control.getAttribute('data-command')) ||
    (enclosingLabel && labelText(enclosingLabel)) || (!field && labelText(control)) ||
    title || clean(control.getAttribute('placeholder')) || (control instanceof HTMLInputElement && control.type === 'submit' ? clean(control.value) : '');
  const explicit = clean(control.getAttribute('data-help')) || clean(control.getAttribute('aria-description'));
  const detail = explicit || clean(enclosingLabel?.querySelector('small')?.textContent) ||
    (label && describeControl(control, label)) || (title !== label ? title : '');
  if (!label && !detail) return null;
  const heading = label && title.startsWith(label + ' (') ? title : label;
  return { heading: limit(heading, 110), detail: !detail || detail === heading ? '' : limit(detail, 230) };
}

function setDescription(control: Element, id: string, show: boolean) {
  const tokens = (control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(token => token && token !== id);
  if (show) tokens.push(id);
  if (tokens.length) control.setAttribute('aria-describedby', tokens.join(' '));
  else control.removeAttribute('aria-describedby');
}

export function ControlHelp() {
  const popup = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const id = useId();

  useEffect(() => {
    const bubble = popup.current;
    const heading = title.current;
    const detail = text.current;
    if (!bubble || !heading || !detail) return;
    let hover: Hover | undefined;
    let pending = 0;
    let expiration = 0;
    let shown: Element | undefined;

    function close() {
      window.clearTimeout(pending);
      window.clearTimeout(expiration);
      if (!shown) return;
      setDescription(shown, id, false);
      if (bubble!.matches(':popover-open')) bubble!.hidePopover();
      shown = undefined;
    }

    function leave() {
      close();
      if (hover?.suppressedTitle && hover.control.getAttribute('title') === '') {
        if (hover.nativeTitle === null) hover.control.removeAttribute('title');
        else hover.control.setAttribute('title', hover.nativeTitle);
      }
      hover = undefined;
    }

    function block() {
      if (hover) hover.blocked = true;
      close();
    }

    function appear(current: Hover) {
      const { point, control } = current;
      if (current !== hover || current.blocked || document.hidden || findControl(document.elementFromPoint(point.x, point.y)) !== control) return;
      const hint = hintFor(control, current.nativeTitle);
      if (!hint) return;
      current.blocked = true;
      shown = control;
      heading!.hidden = !hint.heading;
      heading!.textContent = hint.heading;
      detail!.hidden = !hint.detail;
      detail!.textContent = hint.detail ?? '';
      bubble!.style.left = '0px';
      bubble!.style.top = '0px';
      bubble!.showPopover();
      const { width, height } = bubble!.getBoundingClientRect();
      const x = Math.max(edge, Math.min(point.x + 13, window.innerWidth - width - edge));
      const below = point.y + 18;
      const y = below + height <= window.innerHeight - edge ? below : Math.max(edge, point.y - height - 12);
      bubble!.style.left = x + 'px';
      bubble!.style.top = y + 'px';
      setDescription(control, id, true);
      expiration = window.setTimeout(close, visibleFor);
    }

    function arm(current: Hover) {
      if (!current.blocked) pending = window.setTimeout(() => appear(current), dwell);
    }

    function track(event: PointerEvent) {
      if (event.pointerType !== 'mouse') return;
      if (event.buttons) { block(); return; }
      const control = findControl(event.target);
      if (!control) {
        if (hover) leave();
        return;
      }
      const point = { x: event.clientX, y: event.clientY };
      if (control !== hover?.control) {
        leave();
        const nativeTitle = control.getAttribute('title');
        const suppressedTitle = Boolean(control.closest('[title]')?.getAttribute('title'));
        // Preserve native titles for non-controls and restore the control's title when the pointer leaves.
        if (suppressedTitle) control.setAttribute('title', '');
        hover = { control, point, blocked: false, nativeTitle, suppressedTitle };
      } else {
        if (!hover || Math.hypot(point.x - hover.point.x, point.y - hover.point.y) <= stillRadius) return;
        close();
        hover.point = point;
      }
      arm(hover);
    }

    function exit(event: PointerEvent) {
      if (event.pointerType === 'mouse' && hover && findControl(event.relatedTarget) !== hover.control) leave();
    }

    const events = new AbortController();
    const options = { capture: true, passive: true, signal: events.signal };
    document.addEventListener('pointerover', track, options);
    document.addEventListener('pointermove', track, options);
    document.addEventListener('pointerout', exit, options);
    document.addEventListener('change', event => { if (hover?.control === findControl(event.target)) block(); }, options);
    document.addEventListener('scroll', () => {
      close();
      if (hover) arm(hover);
    }, options);
    for (const event of ['pointerdown', 'pointercancel', 'wheel', 'keydown', 'contextmenu']) {
      document.addEventListener(event, block, options);
    }
    document.addEventListener('visibilitychange', leave, options);
    window.addEventListener('blur', leave, options);
    window.addEventListener('resize', block, options);
    return () => { events.abort(); leave(); };
  }, [id]);

  return createPortal(<div className="control-help" ref={popup} popover="manual" id={id} role="tooltip">
    <CircleHelp size={16} aria-hidden />
    <span><strong ref={title} /><span ref={text} /></span>
  </div>, document.body);
}

export function isHexColor(value) { return typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value); }

function range(value, min, max) { return Number.isFinite(value) && value >= min && value <= max; }

export function isLayoutPaint(value) {
  if (isHexColor(value)) return true;
  if (!value || !range(value.opacity, 0, 100)) return false;
  switch (value.kind) {
    case 'solid': return isHexColor(value.color);
    case 'gradient': return ['linear', 'radial'].includes(value.type) && range(value.angle, -360, 360) &&
      Array.isArray(value.stops) && value.stops.length >= 2 && value.stops.length <= 8 &&
      value.stops.every(stop => isHexColor(stop?.color) && range(stop.offset, 0, 100));
    case 'pattern': return ['stripes', 'checker', 'dots', 'grid'].includes(value.type) &&
      isHexColor(value.first) && isHexColor(value.second) && range(value.size, 2, 256);
    default: return false;
  }
}

export function readLayoutPaint(value, fallback) {
  if (isLayoutPaint(value)) return value;
  if (typeof value === 'string') {
    try {
      const decoded = JSON.parse(value);
      if (isLayoutPaint(decoded)) return decoded;
    } catch {}
  }
  return fallback;
}

export function saveLayoutPaint(value) { return typeof value === 'string' ? value : JSON.stringify(value); }

export function paintColor(value) {
  if (typeof value === 'string') return value;
  if (value.kind === 'gradient') return value.stops[0].color;
  return value.kind === 'solid' ? value.color : value.second;
}

export function paintOpacity(value) { return typeof value === 'string' ? 100 : value.opacity; }

export function solidPaint(color, opacity = 100) { return opacity === 100 ? color : { kind: 'solid', color, opacity }; }

export function withPaintOpacity(value, opacity) {
  return typeof value === 'string' || value.kind === 'solid' ? solidPaint(paintColor(value), opacity) : { ...value, opacity };
}

export function paintDefinition(value, id, bounds) {
  if (value.kind === 'gradient') {
    const stops = [...value.stops].sort((a, b) => a.offset - b.offset)
      .map(stop => `<stop offset="${stop.offset}%" stop-color="${stop.color}"/>`).join('');
    const units = bounds ? ` gradientUnits="userSpaceOnUse" gradientTransform="translate(${bounds.x} ${bounds.y}) scale(${Math.max(1, bounds.width)} ${Math.max(1, bounds.height)})"` : '';
    const coord = bounds ? value => value / 100 : value => `${value}%`;
    if (value.type === 'radial') {
      const circle = bounds ? ' cx="0.5" cy="0.5" r="0.5"' : '';
      return `<radialGradient id="${id}"${units}${circle}>${stops}</radialGradient>`;
    }
    const angle = (value.angle - 90) * Math.PI / 180;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const length = 50 * (Math.abs(dx) + Math.abs(dy));
    const x = dx * length;
    const y = dy * length;
    return `<linearGradient id="${id}"${units} x1="${coord(50 - x)}" y1="${coord(50 - y)}" x2="${coord(50 + x)}" y2="${coord(50 + y)}">${stops}</linearGradient>`;
  }

  const { size, first, second } = value;
  const half = size / 2;
  let tile;
  switch (value.type) {
    case 'checker': tile = `<path d="M0 0 H${half} V${half} H0 Z M${half} ${half} H${size} V${size} H${half} Z" fill="${first}"/>`; break;
    case 'dots': tile = `<circle cx="${half}" cy="${half}" r="${size / 5}" fill="${first}"/>`; break;
    case 'grid': tile = `<path d="M0 0 H${size} M0 0 V${size}" fill="none" stroke="${first}" stroke-width="${size / 8}"/>`; break;
    default: tile = `<path d="M0 ${size} L${size} 0 M${-size} ${size} L0 0 M${size} ${size} L${size * 2} 0" fill="none" stroke="${first}" stroke-width="${size / 3}"/>`;
  }
  return `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="${second}"/>${tile}</pattern>`;
}

export function paintImage(value, width = 160, height = 112) {
  const complex = typeof value !== 'string' && value.kind !== 'solid';
  const definition = complex ? '<defs>' + paintDefinition(value, 'paint') + '</defs>' : '';
  const fill = complex ? 'url(#paint)' : paintColor(value);
  const scale = Math.min(1, 2048 / Math.max(width, height));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(width * scale)}" height="${Math.ceil(height * scale)}" viewBox="0 0 ${width} ${height}">${definition}` +
    `<rect width="100%" height="100%" fill="${fill}" fill-opacity="${paintOpacity(value) / 100}"/></svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}

export function paintBackground(value) {
  if (typeof value === 'string') return value;
  if (value.kind === 'solid') return value.color + Math.round(value.opacity * 255 / 100).toString(16).padStart(2, '0');
  const size = value.kind === 'pattern' ? value.size : undefined;
  return `url("${paintImage(value, size, size)}") ${size ? 'left top / auto repeat' : 'center / 100% 100% no-repeat'}`;
}

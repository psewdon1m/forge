export type Point = { row: number; column: number };
export type CellRange = { top: number; bottom: number; left: number; right: number };

export function cellRange(a: Point, b: Point): CellRange {
  return { top: Math.min(a.row, b.row), bottom: Math.max(a.row, b.row),
    left: Math.min(a.column, b.column), right: Math.max(a.column, b.column) };
}

export function containsCell(range: CellRange, { row, column }: Point) {
  return row >= range.top && row <= range.bottom && column >= range.left && column <= range.right;
}

export function* cellsIn(range: CellRange) {
  for (let row = range.top; row <= range.bottom; row++) {
    for (let column = range.left; column <= range.right; column++) yield { row, column };
  }
}

export function fillTarget(source: CellRange, point: Point) {
  const row = point.row < source.top ? point.row - source.top : Math.max(0, point.row - source.bottom);
  const column = point.column < source.left ? point.column - source.left : Math.max(0, point.column - source.right);
  if (row === 0 && column === 0) return;
  const vertical = Math.abs(row) >= Math.abs(column);
  const range = vertical
    ? { ...source, top: row < 0 ? point.row : source.bottom + 1, bottom: row < 0 ? source.top - 1 : point.row }
    : { ...source, left: column < 0 ? point.column : source.right + 1, right: column < 0 ? source.left - 1 : point.column };
  return { range, vertical };
}

function arithmetic(values: number[]) {
  if (values.length < 2 || !values.every(Number.isFinite)) return;
  const step = values[1] - values[0];
  if (values.every((value, index) => Math.abs(value - (values[0] + step * index)) <= Math.abs(step) * 1e-9)) {
    return (index: number) => values[0] + step * index;
  }
}

function series(values: string[]) {
  if (values.every(value => /^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value))) {
    const next = arithmetic(values.map(Number));
    if (next) {
      const decimals = Math.min(12, Math.max(...values.map(value => value.split('.')[1]?.length ?? 0)));
      const padding = values.every(value => /^\d+$/.test(value) && value.length === values[0].length) &&
        values.some(value => /^0\d/.test(value)) ? values[0].length : 0;
      return (index: number) => next(index).toFixed(decimals).padStart(padding, '0');
    }
  }
  if (values.every(value => /^\d{4}-\d{2}-\d{2}$/.test(value))) {
    const next = arithmetic(values.map(value => {
      const time = Date.parse(value);
      return Number.isFinite(time) && new Date(time).toISOString().startsWith(value) ? time : NaN;
    }));
    if (next) return (index: number) => {
      const time = new Date(next(index));
      return Number.isFinite(time.valueOf()) && time.getUTCFullYear() >= 0 && time.getUTCFullYear() <= 9999
        ? time.toISOString().slice(0, 10) : '';
    };
  }
  const parts = values.map(value => /^(.*?\D)(\d+)$/.exec(value));
  const first = parts[0];
  if (first && parts.every(part => part?.[1] === first[1])) {
    const next = arithmetic(parts.map(part => Number(part![2])));
    if (next) {
      const padding = parts.some(part => /^0\d/.test(part![2])) ? first[2].length : 0;
      return (index: number) => {
        const number = next(index);
        return first[1] + (number < 0 ? '-' : '') + String(Math.abs(number)).padStart(padding, '0');
      };
    }
  }
  return (index: number) => values[(index % values.length + values.length) % values.length];
}

export function fillValues(source: CellRange, { range, vertical }: NonNullable<ReturnType<typeof fillTarget>>, read: (point: Point) => string) {
  const lines = Array.from({ length: vertical ? source.right - source.left + 1 : source.bottom - source.top + 1 }, (_, line) =>
    series(Array.from({ length: vertical ? source.bottom - source.top + 1 : source.right - source.left + 1 }, (_, index) =>
      read(vertical ? { row: source.top + index, column: source.left + line } : { row: source.top + line, column: source.left + index }))));
  return Array.from({ length: range.bottom - range.top + 1 }, (_, y) =>
    Array.from({ length: range.right - range.left + 1 }, (_, x) => vertical
      ? lines[x](range.top + y - source.top) : lines[y](range.left + x - source.left)));
}

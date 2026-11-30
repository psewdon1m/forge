const kb = 1_000n;
const mb = 1_000_000n;
const gib = 1n << 30n;
const largeUnits = [
  ['EiB', 1n << 60n, 'PiB', 1n << 50n],
  ['PiB', 1n << 50n, 'TiB', 1n << 40n],
  ['TiB', 1n << 40n, 'GiB', gib],
  ['GiB', gib, 'MB', mb],
] as const;

export function formatBytes(value: number | bigint | null | undefined): string {
  if (value == null || (typeof value === 'number' && !Number.isInteger(value)) || value < 0) return '—';
  const bytes = BigInt(value);
  for (const [label, unit, remainderLabel, remainderUnit] of largeUnits) {
    if (bytes < unit) continue;
    const remainder = bytes % unit / remainderUnit;
    return bytes / unit + ' ' + label + (remainder ? ' ' + remainder + ' ' + remainderLabel : '');
  }
  if (bytes < kb) return bytes + ' B';
  const unit = bytes >= mb - kb / 20n ? mb : kb;
  const tenths = (bytes * 10n + unit / 2n) / unit;
  const fraction = tenths % 10n;
  return tenths / 10n + (fraction ? '.' + fraction : '') + (unit === mb ? ' MB' : ' KB');
}

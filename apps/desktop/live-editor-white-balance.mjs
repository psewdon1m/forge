export function whiteBalanceCoefficients(temperature = 0, tint = 0) {
  // A midtone-weighted RGB curve keeps black and white fixed. Limit the
  // slope correction to less than one so combined edits stay monotonic.
  const warm = .8 * temperature;
  const magenta = .4 * tint;
  const scale = Math.max(1, (Math.abs(warm) + Math.abs(magenta)) / .96);
  return [(warm + magenta) / scale, -.72 * tint / scale, (-warm + magenta) / scale];
}

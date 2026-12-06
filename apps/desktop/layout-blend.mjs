export const blendModeGroups = Object.freeze([
  { label: 'General', modes: ['pass-through', 'normal'] },
  { label: 'Darker', modes: ['darken', 'multiply', 'plus-darker', 'color-burn'] },
  { label: 'Lighter', modes: ['lighten', 'screen', 'plus-lighter', 'color-dodge'] },
  { label: 'Contrast', modes: ['overlay', 'soft-light', 'hard-light'] },
  { label: 'Difference', modes: ['difference', 'exclusion'] },
  { label: 'Color components', modes: ['hue', 'saturation', 'color', 'luminosity'] },
]);
export const blendModes = Object.freeze(blendModeGroups.flatMap(group => group.modes));

// Linear burn on the pixels shared by the source and backdrop. Their
// nonoverlapping contributions are preserved with their original alpha.
export function plusDarker(source, backdrop, result, overlayOnly = false) {
  const prefix = result + '-';
  const arithmetic = (first, second, a, b, name) =>
    `<feComposite in="${first}" in2="${second}" operator="arithmetic" k2="${a}" k3="${b}" result="${name}"/>`;
  return [
    `<feComposite in="${source}" in2="${backdrop}" operator="in" result="${prefix}source"/>`,
    `<feComposite in="${backdrop}" in2="${source}" operator="in" result="${prefix}backdrop"/>`,
    '<feFlood flood-color="white"/>',
    `<feComposite in2="${prefix}source" operator="in" result="${prefix}white"/>`,
    arithmetic(prefix + 'source', prefix + 'backdrop', .5, .5, prefix + 'mean'),
    arithmetic(prefix + 'mean', prefix + 'white', 2, -1, prefix + 'overlap'),
    `<feComposite in="${source}" in2="${backdrop}" operator="out" result="${prefix}source-only"/>`,
    arithmetic(prefix + 'overlap', prefix + 'source-only', 1, 1, overlayOnly ? result : prefix + 'front'),
    ...overlayOnly ? [] : [
      `<feComposite in="${backdrop}" in2="${source}" operator="out" result="${prefix}backdrop-only"/>`,
      arithmetic(prefix + 'front', prefix + 'backdrop-only', 1, 1, result),
    ],
  ].join('');
}

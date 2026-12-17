const legacyMonitorLabels = {
  vectorscope: 'Vectorscope',
  histogram: 'Histogram',
  rgbParade: 'RGB Parade',
  waveform: 'Waveform',
  wavelength: 'Wavelength',
  falseColor: 'False Color',
  stopZone: 'Stop Zone Map',
  zebra: 'Zebra',
  frequencySpectrum: 'Frequency Spectrum',
  spectrogram: 'Spectrogram',
  audioWaveform: 'Audio Waveform',
  oscilloscope: 'Oscilloscope',
} as const;

type MonitorKind = keyof typeof legacyMonitorLabels;

export const monitorLabels = Object.fromEntries(
  Object.entries(legacyMonitorLabels).map(([kind, label]) => [kind, label + ' Monitor']),
) as Record<MonitorKind, string>;

export function monitorCardTitle(kind: MonitorKind, title: string) {
  return title === legacyMonitorLabels[kind] ? monitorLabels[kind] : title;
}

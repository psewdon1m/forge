import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeExposure, exposureDefaults, exposureFlags, exposureRegion, exposureSettings, measureExposure, monitorProfile, zebraMatches }
  from '../ui/src/exposure-analysis.ts';

function frame(samples, input = 'linear') {
  return { data: new Float32Array(samples.flat()), width: samples.length, height: 1, input };
}
const gray = (v, alpha = 1) => [v, v, v, alpha];
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < .0001, actual + ' ≠ ' + expected);

test('scene-linear stops preserve HDR, separate invalid samples, and honor alpha and ROI', () => {
  const r = measureExposure('stopZone', frame([gray(.09), gray(.18), gray(.36), gray(1.44), gray(0), gray(-.01), gray(.36, 0)]), exposureDefaults);
  r.stopsFromGrey.slice(0, 4).forEach((value, i) => close(value, [-1, 0, 1, 3][i]));
  assert.equal(r.stopsFromGrey[4], -Infinity);
  assert.deepEqual(Array.from(r.ids), [5, 7, 9, 11, -1, -1, -1]);
  assert.equal(r.summary.valid, 6);
  assert.equal(r.summary.black, 1);
  assert.equal(r.summary.undefinedStops, 1);
  assert.equal(r.summary.excludedInRegion, 1);
  assert.equal(r.profile.status, 'relative_exposure');
  const roi = measureExposure('stopZone', frame([gray(.18), gray(.36, .5)]),
    { ...exposureDefaults, region: { x: .5, y: 0, width: .5, height: 1 }, opaqueOnly: true });
  assert.equal(roi.summary.valid, 0);
});

test('IRE boundaries use the declared legal range without clamping and retain single-channel high flags', () => {
  const settings = { ...exposureDefaults, source: 'native', range: 'legal' };
  const r = measureExposure('falseColor', frame([64, 940, 1023].map(c => gray(c / 1023)), 'native'), settings);
  r.signal.forEach((value, i) => close(value, [0, 100, 109.47488584][i]));
  assert.deepEqual([...r.signal.subarray(0, 2)], [0, 100]);
  assert.deepEqual([r.summary.boundaryLow, r.summary.boundaryHigh], [1, 1]);
  const display = measureExposure('falseColor', frame([[1, 0, 0, 1]], 'display'), exposureDefaults);
  close(display.signal[0], 21.26);
  assert.ok(display.flags[0] & exposureFlags.highR);
  assert.equal(display.summary.anyHigh, 1);
  assert.equal(display.summary.allHigh, 0);
  assert.equal(display.summary.zones.reduce((sum, n) => sum + n, 0), 0);
});

test('Zebra interval edges include endpoints; overlapping layers keep two masks', () => {
  const rule = { enabled: true, mode: 'range', low: 65, high: 75, color: '#ff0000' };
  assert.deepEqual([64.9, 65, 70, 75, 75.1, NaN].map(value => zebraMatches(rule, value)), [false, true, true, true, false, false]);
  const settings = { ...exposureDefaults, zebras: [rule, { ...rule, mode: 'above', low: 68 }] };
  const r = measureExposure('zebra', frame([gray(.7)], 'display'), settings);
  assert.deepEqual(r.summary.zebras, [1, 1]);
  assert.equal(r.flags[0] & (exposureFlags.zebraA | exposureFlags.zebraB), exposureFlags.zebraA | exposureFlags.zebraB);
});

test('the same decoded gray swatches share signal, stops and the analyzed population', () => {
  const p = frame([gray(0), gray(128 / 255), gray(1), gray(.5, 0)], 'display');
  for (const kind of ['falseColor', 'stopZone', 'zebra']) {
    const r = measureExposure(kind, p, exposureDefaults);
    [0, 50.196078, 100].forEach((ire, i) => close(r.signal[i], ire));
    close(r.stopsFromGrey[1], Math.log2(decodeExposure(128 / 255, 'srgb') / .18));
    assert.equal(r.summary.valid, 3);
    assert.equal(r.summary.omitted, 1);
    assert.equal(r.summary.boundaryLow, 1);
    assert.equal(r.summary.boundaryHigh, 1);
    assert.equal(r.summary.sourceClipped, 0);
  }
});

test('Zebra evaluates inclusive intervals on each selected channel and strict outside intervals', () => {
  const p = frame([[.9, .65, .75, 1], [.9, .9, .9, 1], [0, 1, 0, 1], gray(.899)], 'display');
  const rule = { ...exposureDefaults.zebras[0], mode: 'range', low: 65, high: 75 };
  const cases = [
    ['luma', 2], ['red', 0], ['green', 1], ['blue', 1], ['any', 1], ['all', 0],
  ];
  for (const [channel, count] of cases) {
    const r = measureExposure('zebra', p, { ...exposureDefaults,
      zebras: [{ ...rule, channel }, { ...rule, channel, mode: 'above', low: 90 }] });
    assert.equal(r.summary.zebras[0], count, channel);
    assert.ok(r.flags[1] & exposureFlags.zebraB, channel);
    assert.ok(!(r.flags[3] & exposureFlags.zebraB), channel);
  }
  const outside = measureExposure('zebra', p, { ...exposureDefaults,
    zebras: [{ ...rule, channel: 'all', mode: 'outside' }, { ...rule, channel: 'any', mode: 'outside' }] });
  assert.deepEqual(outside.summary.zebras, [3, 4]);
});

test('palette anchors, outliers and black form mutually exclusive stop counts', () => {
  const s = exposureSettings({ stopPalette: [{ value: -1, color: '#123456' }, { value: 1, color: '#fedcba' }] });
  const r = measureExposure('stopZone', frame([gray(0), gray(.045), gray(.09), gray(.18), gray(.36), gray(.72), gray(-.01)]), s);
  assert.deepEqual(Array.from(r.ids), [-1, -1, 0, 1, 1, -1, -1]);
  assert.deepEqual(r.summary.zones, [1, 2]);
  assert.deepEqual([r.summary.black, r.summary.underPalette, r.summary.overPalette, r.summary.undefinedStops], [1, 1, 1, 1]);
  close(r.summary.min, -2);
  close(r.summary.max, 2);
});

test('False Color counts gaps, uses exclusive upper edges, and offers the RED Video IRE preset', () => {
  const r = measureExposure('falseColor', frame([0, .025, .04, .38, .42, .9, .97, .99, 1].map(v => gray(v)), 'display'), exposureDefaults);
  assert.deepEqual(Array.from(r.ids), [0, 1, -1, 2, -1, -1, 4, 5, 5]);
  assert.equal(r.summary.unmapped, 3);
  assert.equal(r.summary.unmapped + r.summary.zones.reduce((a, b) => a + b), r.summary.valid);
  const preset = measureExposure('falseColor', frame([.045, .055, .12, .48, .5, .985, 1].map(v => gray(v)), 'display'),
    exposureSettings({ falseProfile: 'redVideo' }));
  assert.deepEqual(Array.from(preset.ids), [1, -1, 2, 3, -1, 8, 8]);
});

test('pixel ROI and alpha exclusions partition the source identically in all three monitors', () => {
  const size = { width: 1919, height: 1079 };
  assert.deepEqual(exposureRegion(size, { x: 503 / size.width, y: 63 / size.height, width: 1 / size.width, height: 1 / size.height }),
    { left: 503, top: 63, right: 504, bottom: 64 });
  const p = frame([gray(1), gray(1), gray(0), gray(.5, .5)]);
  const settings = exposureSettings({ region: { x: .5, y: 0, width: .5, height: 1 }, opaqueOnly: true });
  for (const kind of ['falseColor', 'stopZone', 'zebra']) {
    const { summary } = measureExposure(kind, p, settings);
    assert.deepEqual([summary.valid, summary.omitted, summary.outsideRegion, summary.excludedInRegion], [1, 3, 2, 1]);
  }
  const one = exposureSettings({ region: { x: 0, y: 0, width: 1 / size.width, height: 1 / size.height } });
  assert.ok(one.region);
});

test('signal excursions, nominal code boundaries and source clipping are independent', () => {
  const p = frame([gray(-.1), gray(0), gray(.5), gray(1), gray(1.5)]);
  const s = exposureSettings({ clip: 1.25, noise: .01 });
  const { signal, linearY, flags, summary } = measureExposure('zebra', p, s);
  assert.ok(signal[0] < 0 && signal[4] > 100);
  assert.equal(linearY[4], 1.5);
  assert.deepEqual([summary.signalBelow, summary.signalAbove, summary.boundaryLow, summary.boundaryHigh, summary.sourceClipped, summary.noise],
    [1, 1, 1, 1, 1, 1]);
  assert.ok(flags[4] & exposureFlags.sourceClipped);
});

test('camera warnings require native pre-LUT encoding and honor the ARRI legal EI 800 scale', () => {
  const s = { ...exposureDefaults, source: 'native', falseProfile: 'arri3', encoding: 'logc3', range: 'legal', ei: 800 };
  assert.equal(monitorProfile('falseColor', 'display', s).status, 'signal_only');
  assert.equal(monitorProfile('falseColor', 'native', { ...s, stage: 'postLut' }).status, 'signal_only');
  const r = measureExposure('falseColor', frame([gray(860 / 1023), gray(880 / 1023)], 'native'), s);
  assert.equal(r.profile.status, 'camera_calibrated');
  close(r.profile.zones.at(-1).low, (878 - 64) * 100 / 876);
  assert.deepEqual(Array.from(r.ids), [4, 5]);
  assert.equal(r.headroom, undefined);
});

test('S-Log3 restores middle gray and uses decoded RGB rather than inversing encoded luma', () => {
  close(decodeExposure(420 / 1023, 'slog3'), .18);
  close(decodeExposure(95 / 1023, 'slog3'), 0);
  const s = { ...exposureDefaults, source: 'native', encoding: 'slog3', gamut: '709' };
  const r = measureExposure('stopZone', frame([[.6, .4, .3, 1]], 'native'), s);
  close(r.linearY[0], .2126 * decodeExposure(.6, 'slog3') + .7152 * decodeExposure(.4, 'slog3') + .0722 * decodeExposure(.3, 'slog3'));
  assert.notEqual(r.linearY[0], decodeExposure(r.signal[0] / 100, 'slog3'));
});

test('configured linear clipping and noise provide independent flags without affecting stops', () => {
  const settings = { ...exposureDefaults, clip: 4, noise: .02 };
  const r = measureExposure('stopZone', frame([gray(2), gray(3.5), gray(.01)]), settings);
  close(r.headroom[0], 1);
  assert.ok(r.flags[1] & exposureFlags.nearClip);
  assert.ok(r.flags[2] & exposureFlags.noise);
  assert.equal(r.summary.nearClip, 1);
  assert.equal(r.summary.noise, 1);
});

test('profile validation rejects conflicting zones and bounds from saved JSON', () => {
  const a = exposureSettings({ grey: 0, opacity: 9, zones: [
    { label: 'A', low: 0, high: 20, color: '#001111' }, { label: 'B', low: 10, high: 30, color: '#000000' },
  ] });
  assert.equal(a.opacity, exposureDefaults.opacity);
  assert.equal(a.grey, exposureDefaults.grey);
  assert.equal(a.zones, exposureDefaults.zones);
});

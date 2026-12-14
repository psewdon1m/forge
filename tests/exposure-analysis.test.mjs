import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeExposure, exposureDefaults, exposureFlags, exposureSettings, measureExposure, monitorProfile, zebraMatches }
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
  assert.deepEqual(Array.from(r.ids), [5, 7, 9, 11, 0, -1, -1]);
  assert.equal(r.summary.valid, 5);
  assert.equal(r.summary.black, 1);
  assert.equal(r.profile.status, 'relative_exposure');
  const roi = measureExposure('stopZone', frame([gray(.18), gray(.36, .5)]),
    { ...exposureDefaults, region: { x: .5, y: 0, width: .5, height: 1 }, opaqueOnly: true });
  assert.equal(roi.summary.valid, 0);
});

test('IRE boundaries use the declared legal range without clamping and retain single-channel high flags', () => {
  const settings = { ...exposureDefaults, source: 'native', range: 'legal' };
  const r = measureExposure('falseColor', frame([64, 940, 1023].map(c => gray(c / 1023)), 'native'), settings);
  r.signal.forEach((value, i) => close(value, [0, 100, 109.47488584][i]));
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

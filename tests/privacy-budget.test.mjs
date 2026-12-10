import assert from 'node:assert/strict';
import test from 'node:test';
import { BatchBudget, legacyPdfPixelLimits, rasterScanLimits, verifiedRasterOutputLimits } from '../apps/desktop/privacy-budget.mjs';

test('canonical scan accounting refuses oversized frames and preserves capacity after an invalid charge', () => {
  const scan = new BatchBudget(rasterScanLimits);
  for (const invalid of [20_000_001, 0, -1, 0.25, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(scan.charge(invalid), false);
    assert.equal(scan.remaining, 128_000_000);
  }
  for (let index = 0; index < 6; index++) assert.equal(scan.charge(20_000_000), true);
  assert.equal(scan.nextLimit, 8_000_000);
  assert.equal(scan.charge(8_000_001), false);
  assert.equal(scan.charge(8_000_000), true);
  assert.equal(scan.nextLimit, 0);
});

test('legacy PDF pixels and verified output bytes use independent limits', () => {
  const legacy = new BatchBudget(legacyPdfPixelLimits);
  assert.equal(legacy.charge(80_000_000), true);
  assert.equal(legacy.charge(1), false);
  const exportBudget = new BatchBudget(verifiedRasterOutputLimits);
  const item = 128 * 1024 * 1024;
  assert.equal(exportBudget.charge(item + 1), false);
  for (let index = 0; index < 3; index++) assert.equal(exportBudget.charge(item), true);
  assert.equal(exportBudget.charge(item - 37), true);
  assert.equal(exportBudget.nextLimit, 37);
  assert.equal(exportBudget.charge(38), false);
  assert.equal(exportBudget.charge(37), true);
  assert.equal(exportBudget.nextLimit, 0);
});

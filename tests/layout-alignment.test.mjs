import assert from 'node:assert/strict';
import { test } from 'node:test';
import { snapLayoutMove } from '../ui/src/layout-alignment.ts';

const box = (x, y, width = 40, height = 40) => ({ x, y, width, height });

test('Layout aligns edges on both axes with a screen-pixel threshold', () => {
  const targets = [box(100, 100)];
  const result = snapLayoutMove(box(0, 0), { x: 98, y: 103 }, targets, [], 1);
  assert.deepEqual(result.delta, { x: 100, y: 100 });
  assert.deepEqual(result.marks.map(mark => mark.axis), ['x', 'y']);
  assert.deepEqual(snapLayoutMove(box(0, 0), { x: 98, y: 103 }, targets, [], 4).delta, { x: 98, y: 103 });
});

test('Layout snaps to custom guides and continues matching ordinary objects', () => {
  const guides = [{ id: 'vertical', axis: 'x', position: 80 }, { id: 'horizontal', axis: 'y', position: -25 }];
  const result = snapLayoutMove(box(0, 0), { x: 44, y: -23 }, [], guides, 1);
  assert.deepEqual(result.delta, { x: 40, y: -25 });
  assert.deepEqual(result.marks.map(mark => mark.position), [80, -25]);
});

test('Layout makes the gap equal when moving artwork between or beyond neighbors', () => {
  const row = [box(0, 0), box(140, 0)];
  const between = snapLayoutMove(box(0, 0), { x: 73, y: 0 }, row, [], 1);
  assert.equal(between.delta.x, 70);
  assert.deepEqual(between.marks[0].gaps.map(gap => gap.end - gap.start), [30, 30]);
  const beyond = snapLayoutMove(box(0, 0), { x: 278, y: 0 }, row, [], 1);
  assert.equal(beyond.delta.x, 280);
  assert.deepEqual(beyond.marks[0].gaps.map(gap => gap.end - gap.start), [100, 100]);
});

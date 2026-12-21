import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changedGroupMembers, reconcileGroupMembers } from '../ui/src/group-membership.ts';

const rectangle = (x, y, width, height) => ({ position: { x, y }, size: { width, height } });

test('a framed group releases crossed objects and picks up fully contained objects', () => {
  const groups = [{ id: 'frame', members: ['outside', 'edge'], frame: rectangle(0, 0, 100, 100) }];
  const objects = [
    { id: 'outside', ...rectangle(85, 20, 20, 20) },
    { id: 'edge', ...rectangle(80, 80, 20, 20) },
    { id: 'inside', ...rectangle(35, 10, 20, 20) },
  ];
  const next = reconcileGroupMembers(groups, objects);
  assert.deepEqual(next[0].members, ['edge', 'inside']);
  assert.deepEqual(changedGroupMembers(groups, next), [{ id: 'frame', members: ['edge', 'inside'] }]);
});

test('overlapping frames retain the current valid owner and legacy groups retain their members', () => {
  const groups = [
    { id: 'left', members: ['overlap', 'moves'], frame: rectangle(0, 0, 100, 100) },
    { id: 'right', members: [], frame: rectangle(40, 0, 100, 100) },
    { id: 'legacy', members: ['kept', 'other'] },
  ];
  const objects = [
    { id: 'overlap', ...rectangle(55, 10, 20, 20) },
    { id: 'moves', ...rectangle(90, 10, 20, 20) },
    { id: 'new', ...rectangle(55, 40, 20, 20) },
    { id: 'kept', ...rectangle(55, 70, 20, 20) },
    { id: 'other', ...rectangle(200, 70, 20, 20) },
  ];
  assert.deepEqual(reconcileGroupMembers(groups, objects).map(group => group.members),
    [['overlap'], ['moves', 'new'], ['kept', 'other']]);
});

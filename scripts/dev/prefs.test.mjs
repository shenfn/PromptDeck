import assert from 'node:assert/strict';
import {
  DEFAULT_DIRECTIONS, WHEEL_FUNCTIONS, directionsOf, pinnedProjectsOf, recentProjectsOf, togglePinned, functionLabel,
} from '../../src/prefsModel.ts';

// 默认八向与交接规格一致：上切换项目、右上资料、右随手记、右下待办、下工作台、左下中转站、左快捷指令、左上交接
assert.deepEqual(DEFAULT_DIRECTIONS, [
  'switch-project', 'project-docs', 'note', 'todo', 'workbench', 'tray', 'prompts', 'handoff',
]);
assert.equal(directionsOf(undefined).length, 8);
assert.deepEqual(directionsOf({}), DEFAULT_DIRECTIONS);
assert.deepEqual(directionsOf({wheel: {directions: ['manager']}}).length, 8, '不足 8 个时其余回退默认');
assert.equal(directionsOf({wheel: {directions: ['manager']}})[0], 'manager');
assert.equal(directionsOf({wheel: {directions: ['manager']}})[1], 'project-docs');
assert.equal(directionsOf({wheel: {directions: ['bogus', 'handoff']}})[0], 'switch-project', '非法值回退默认');
assert.equal(directionsOf({wheel: {directions: ['bogus', 'handoff']}})[1], 'handoff');
assert.equal(directionsOf({wheel: {directions: new Array(8).fill('note')}}).every(x => x === 'note'), true);
assert.equal(new Set(WHEEL_FUNCTIONS.map(f => f.id)).size, WHEEL_FUNCTIONS.length);
assert.equal(functionLabel('tray'), '中转站');

assert.deepEqual(pinnedProjectsOf(undefined), []);
assert.deepEqual(pinnedProjectsOf({wheel: {pinnedProjects: ['a', 3, 'b']}}), ['a', 'b']);
assert.deepEqual(togglePinned([], 'a'), ['a']);
assert.deepEqual(togglePinned(['a', 'b'], 'b'), ['a']);
assert.deepEqual(togglePinned(['a'], 'c'), ['c', 'a']);
assert.deepEqual(recentProjectsOf({recentProjects: ['x', 'y']}), ['x', 'y']);
assert.deepEqual(recentProjectsOf({}), []);

console.log('prefs: checks passed');

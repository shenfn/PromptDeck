import assert from 'node:assert/strict';
import {
  DIAL, HUB_R, INNER_OUTER_R, OUTER_R, LONG_PRESS_MS, DRAG_MIN,
  dialCoords, hitTest, pointOn, pickOuterProjects,
  startGesture, armGesture, moveGesture, dragReady, shouldExecute, endGesture, IDLE,
} from '../../src/wheelModel.ts';

// ---- 坐标换算：CSS 缩放后仍然命中同一目标（停靠靠左缩小、DPI 缩放共用） ----
const rect2x = {left: 100, top: 50, width: DIAL * 2, height: DIAL * 2};
const center = dialCoords(100 + DIAL, 50 + DIAL, rect2x);
assert.ok(Math.abs(center.x) < 1e-9 && Math.abs(center.y) < 1e-9);
const up = dialCoords(100 + DIAL, 50 + DIAL - 155 * 2, rect2x);
assert.ok(Math.abs(up.x) < 1e-9 && Math.abs(up.y + 155) < 1e-9);
const docked = dialCoords(10 + (DIAL * .55) / 2, 20 + (DIAL * .55) / 2, {left: 10, top: 20, width: DIAL * .55, height: DIAL * .55});
assert.ok(Math.abs(docked.x) < 1e-6 && Math.abs(docked.y) < 1e-6);

const opts = (secondOpen, outerCount) => ({secondOpen, outerCount});

// ---- 八向命中 ----
assert.equal(hitTest(0, 0, opts(false, 0)), null, '中心不命中');
assert.equal(hitTest(0, -60, opts(false, 0)), null, '中心圆内不命中');
assert.equal(hitTest(0, -HUB_R - 1, opts(false, 0)).index, 0);
assert.equal(hitTest(0, -155, opts(false, 0)).index, 0, '上');
assert.equal(hitTest(110, -110, opts(false, 0)).index, 1, '右上');
assert.equal(hitTest(155, 0, opts(false, 0)).index, 2, '右');
assert.equal(hitTest(110, 110, opts(false, 0)).index, 3, '右下');
assert.equal(hitTest(0, 155, opts(false, 0)).index, 4, '下');
assert.equal(hitTest(-110, 110, opts(false, 0)).index, 5, '左下');
assert.equal(hitTest(-155, 0, opts(false, 0)).index, 6, '左');
assert.equal(hitTest(-110, -110, opts(false, 0)).index, 7, '左上');
assert.equal(hitTest(0, -INNER_OUTER_R, opts(false, 0)).index, 0, '内圈外沿仍命中');
assert.equal(hitTest(0, INNER_OUTER_R + 30, opts(false, 0)), null, '外圈没展开时盘外不命中');
assert.equal(hitTest(0, -OUTER_R - 1, opts(true, 6)), null, '盘外不命中');

// ---- 外圈：全部项目在正中，项目槽位稳定、跨圈连续 ----
assert.deepEqual(hitTest(0, -240, opts(true, 6)), {ring: 'outer', slot: 'all'});
assert.deepEqual(hitTest(0, -INNER_OUTER_R - 1, opts(true, 6)), {ring: 'outer', slot: 'all'}, '内圈外沿紧接外圈，不留空隙');
const p1 = pointOn(290, 0.31);
assert.deepEqual(hitTest(p1.x, p1.y, opts(true, 6)), {ring: 'outer', slot: 1});
const p0 = pointOn(290, -0.31);
assert.deepEqual(hitTest(p0.x, p0.y, opts(true, 2)), {ring: 'outer', slot: 0});
assert.equal(hitTest(p1.x, p1.y, opts(true, 1)), null, '没有第 2 个项目时该槽位不命中');
const far = pointOn(290, 0.93);
assert.deepEqual(hitTest(far.x, far.y, opts(true, 6)), {ring: 'outer', slot: 5}, '18 个项目时外圈仍只有 6 个槽 + 全部项目');
assert.equal(hitTest(...Object.values(pointOn(290, 1.4)), opts(true, 6)), null, '超出外圈角度范围');
assert.equal(hitTest(pointOn(400, 0).x, pointOn(400, 0).y, opts(true, 6)), null, '超出外圈半径');
// 内圈顶部与外圈正中的缝隙由连续区间覆盖：220 → inner 0, 221 → outer all
assert.deepEqual(hitTest(0, -220, opts(true, 6)), {ring: 'inner', index: 0});
assert.deepEqual(hitTest(0, -221, opts(true, 6)), {ring: 'outer', slot: 'all'});

// ---- 外圈项目挑选：固定优先、最近补位、其余按树序、上限 6 ----
const projects = Array.from({length: 20}, (_, i) => ({id: 'p' + i}));
assert.deepEqual(pickOuterProjects([], [], []), []);
assert.deepEqual(pickOuterProjects(projects.slice(0, 1), [], []).map(p => p.id), ['p0']);
assert.deepEqual(pickOuterProjects(projects.slice(0, 3), [], []).map(p => p.id), ['p0', 'p1', 'p2']);
assert.deepEqual(
  pickOuterProjects(projects, ['p18', 'p5', 'missing'], ['p1', 'p18']).map(p => p.id),
  ['p18', 'p5', 'p1', 'p0', 'p2', 'p3'],
);
assert.equal(pickOuterProjects(projects, [], []).length, 6);
assert.equal(new Set(pickOuterProjects(projects, ['p1'], ['p1']).map(p => p.id)).size, 6, '固定和最近重复不占两个位');

// ---- 手势：短按不执行 ----
assert.equal(LONG_PRESS_MS, 300);
assert.equal(DRAG_MIN, 24);
let g = startGesture();
assert.equal(g.phase, 'pressing');
assert.equal(shouldExecute(g, {x: 0, y: -155}, {ring: 'inner', index: 0}), false, '短按松键即使指针在扇区上也不执行');
assert.deepEqual(endGesture(), IDLE);

// 长按到阈值：重新取位移基准
g = startGesture();
g = armGesture(g, {x: 0, y: 0});
assert.equal(g.phase, 'armed');
assert.equal(dragReady(g, {x: 10, y: -10}), false, '轻微抖动不够 24px');
assert.equal(shouldExecute(g, {x: 10, y: -10}, {ring: 'inner', index: 0}), false);
assert.equal(dragReady(g, {x: 0, y: -24}), true, '刚好 24px');
assert.equal(shouldExecute(g, {x: 0, y: -24}, null), false, '位移够但没命中目标不执行');
assert.equal(shouldExecute(g, {x: 0, y: -24}, {ring: 'inner', index: 0}), true);
assert.equal(dragReady(g, {x: 0, y: 0}), false, '移回基准点不算');
assert.equal(dragReady(g, {x: 300, y: 0}), true);
assert.equal(shouldExecute(g, {x: 300, y: 0}, null), false, '移出盘外没目标不执行');
// 长按但没移动：不执行也不关
assert.equal(shouldExecute(g, {x: 0, y: 0}, {ring: 'inner', index: 0}), false);
// 松键后回到点击模式，旧目标不残留
assert.deepEqual(endGesture(), IDLE);

// 阈值到达时还没收到过指针位置：第一次移动作为基准，位移从 0 算
g = armGesture(startGesture(), null);
assert.equal(dragReady(g, {x: 50, y: 50}), false);
g = moveGesture(g, {x: 50, y: 50});
assert.deepEqual(g.base, {x: 50, y: 50});
assert.equal(dragReady(g, {x: 60, y: 50}), false);
assert.equal(dragReady(g, {x: 80, y: 50}), true);

console.log('wheel: checks passed');

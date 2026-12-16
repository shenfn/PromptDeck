import assert from 'node:assert/strict';
import { filterClips, countByKind, isFiltered, periodCutoff, TRAY_PERIODS } from '../../src/trayModel.ts';

const now = new Date('2026-12-16T15:00:00').getTime();
const HOUR = 3600000;
const clip = (id, over = {}) => ({id, time: now - HOUR, project: 'p1', kind: '文字', body: '文字内容', star: false, ...over});
const clips = [
  clip('a', {time: now - 2 * HOUR, body: '会员加办计费规则', project: 'p1', kind: '文字', star: true}),
  clip('b', {time: now - 6 * HOUR, body: 'https://example.com', project: 'p2', kind: '链接'}),
  clip('c', {time: now - 24 * HOUR * 5, body: '', project: 'p1', kind: '截图', meta: '截图 滑雪场 2026-12-11'}),
  clip('d', {time: now - 24 * HOUR * 20, body: '旧版计费说明', project: 'p1', kind: '文字', meta: '滑雪场'}),
  clip('e', {time: now - 60 * 1000, body: '今天的记录', project: 'p3', kind: '文字'}),
];
const base = {kind: '全部', project: '*', periodDays: 0, query: ''};

// 不筛选时全量倒序由调用方保证；筛选只按条件过滤
assert.equal(filterClips(clips, base, now).length, 5);
assert.equal(filterClips(clips, {...base, kind: '收藏'}, now).map(c => c.id).join(), 'a');
assert.equal(filterClips(clips, {...base, kind: '截图'}, now).map(c => c.id).join(), 'c');
assert.equal(filterClips(clips, {...base, kind: '链接'}, now).map(c => c.id).join(), 'b');

// 项目过滤：支持包含下级（projectIds）
assert.equal(filterClips(clips, {...base, project: 'p1'}, now).length, 3);
assert.equal(filterClips(clips, {...base, project: 'p1', projectIds: ['p1', 'p2']}, now).length, 4);

// 时间筛选：今天 = 本地零点起；近 7 天不含 20 天前
assert.equal(filterClips(clips, {...base, periodDays: 1}, now).map(c => c.id).join(), 'a,b,e', '今天 = 本地零点之后');
assert.equal(filterClips(clips, {...base, periodDays: 3}, now).map(c => c.id).join(), 'a,b,e');
assert.equal(filterClips(clips, {...base, periodDays: 7}, now).map(c => c.id).join(), 'a,b,c,e');
assert.equal(filterClips(clips, {...base, periodDays: 30}, now).map(c => c.id).join(), 'a,b,c,d,e');
assert.equal(periodCutoff(0, now), 0);
assert.equal(periodCutoff(1, now), new Date('2026-12-16T00:00:00').getTime());
assert.equal(periodCutoff(3, now), now - 3 * 24 * HOUR);

// 搜索：覆盖全部留存条目（不只是最近几条）；截图按元数据也能找到
assert.equal(filterClips(clips, {...base, query: '旧版'}, now).map(c => c.id).join(), 'd');
assert.equal(filterClips(clips, {...base, query: '滑雪场'}, now).map(c => c.id).join(), 'c,d', '截图正文为空也能按项目元数据搜到');
assert.equal(filterClips(clips, {...base, query: 'EXAMPLE'}, now).map(c => c.id).join(), 'b');
assert.equal(filterClips(clips, {...base, query: '不存在'}, now).length, 0);

// 组合：收藏 + 项目 + 时间 + 关键字
const combo = filterClips(clips, {kind: '收藏', project: 'p1', periodDays: 1, query: '计费'}, now);
assert.equal(combo.map(c => c.id).join(), 'a');

// 数量与筛选状态
assert.equal(countByKind(clips, '全部'), 5);
assert.equal(countByKind(clips, '收藏'), 1);
assert.equal(countByKind(clips, '截图'), 1);
assert.equal(isFiltered(base), false);
assert.equal(isFiltered({...base, query: ' '}), false);
assert.equal(isFiltered({...base, kind: '收藏'}), true);
assert.equal(isFiltered({...base, project: 'p1'}), true);
assert.equal(isFiltered({...base, periodDays: 3}), true);
assert.equal(TRAY_PERIODS.length, 6);

console.log('tray: checks passed');

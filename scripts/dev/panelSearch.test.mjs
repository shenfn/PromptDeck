import assert from 'node:assert/strict';
import {
  scorePrompt, sortPrompts, searchAll, groupResults,
  docKind, docPreviewText, docProjectName, clipTitle, clipProjectName, formatWhen,
  projectPaths, PER_KIND_LIMIT,
} from '../../src/panelSearch.ts';

// ---------- 测试数据 ----------
const project = (id, name, parentId) => ({
  id, name, parentId,
  paths: { windows: { workspace: '', contextPaths: [] }, macos: { workspace: '', contextPaths: [] } },
});
const projects = [
  project('p-root', '雁游'),
  project('p-sub', '押金台', 'p-root'),
  project('p-other', '滑雪场'),
];
const prompt = (o) => ({
  id: 'pr', title: '标题', category: '默认', tags: [], pinned: false, order: 100,
  shortcut: '', body: '', useCount: 0, lastUsedAt: 0, file: '', ...o,
});
const doc = (o) => ({ id: 'd', title: '资料', body: '', project: 'p-root', name: '雁游', time: 1000, ...o });
const note = (o) => ({
  id: 'n', revision: 1, createdAt: 1000, updatedAt: 1000, project: '', originProject: '',
  source: 'wheel', body: '', assets: [], ...o,
});
const clip = (o) => ({ id: 'c', time: 1000, project: '', kind: '文本', body: '', star: false, ...o });

// ---------- 指令评分沿用原规则 ----------
const head = prompt({ id: 'a', title: '押金结算', tags: ['收银'], category: '业务', body: '押金计算' });
const tagOnly = prompt({ id: 'b', title: '其他', tags: ['结算'] });
const bodyOnly = prompt({ id: 'c', title: '无关', tags: [], category: '杂项', body: '这里提到结算流程' });
assert.equal(scorePrompt(head, '押金'), 80);
assert.equal(scorePrompt(head, '结算'), 60);
assert.equal(scorePrompt(head, '收银'), 40);
assert.ok(scorePrompt(bodyOnly, '结算') === 10);
assert.equal(scorePrompt(head, '不存在的词'), 0);
assert.equal(scorePrompt(head, ''), 0);

// 指令排序：置顶在前 → 最近用过 → 手写顺序
const sorted = sortPrompts([
  prompt({ id: '1', order: 2, title: '乙' }),
  prompt({ id: '2', order: 1, title: '甲' }),
  prompt({ id: '3', order: 3, title: '置顶', pinned: true }),
  prompt({ id: '4', order: 9, title: '用过', lastUsedAt: 500 }),
]);
assert.deepEqual(sorted.map((p) => p.id), ['3', '4', '2', '1']);

// ---------- 项目路径 ----------
const paths = projectPaths(projects);
assert.equal(paths.get('p-root'), '雁游');
assert.equal(paths.get('p-sub'), '雁游 / 押金台');
assert.equal(docProjectName(doc({ project: '' }), paths), '未归类');
assert.equal(docProjectName(doc({ project: 'p-sub', name: '' }), paths), '雁游 / 押金台');
assert.equal(clipProjectName(clip({ project: '' }), paths), '未归类');

// ---------- 资料预览文本与标题帮手 ----------
assert.equal(docKind(doc({ kind: '短期记忆' })), '短期记忆');
assert.equal(docKind(doc({})), '交接');
assert.equal(docPreviewText(doc({ body: '正文', snapshot: '快照' })), '正文');
assert.equal(docPreviewText(doc({ body: '   ', snapshot: '快照' })), '快照');
assert.equal(docPreviewText(doc({ body: '', snapshot: undefined })), '');
assert.equal(clipTitle(clip({ kind: '截图', body: '' })), '截图');
assert.equal(clipTitle(clip({ body: '第一行\n第二行' })), '第一行');
assert.match(formatWhen(new Date(2026, 1, 11, 9, 5).getTime()), /^2026-02-11 09:05$/);
assert.equal(formatWhen(0), '');

// ---------- 跨类型检索：展平顺序与分组 ----------
const prompts = [
  prompt({ id: 'p1', title: '押金结算指令', tags: [] }),
  prompt({ id: 'p2', title: '无关指令' }),
];
const docs = [
  doc({ id: 'd1', title: '押金台交接', body: '', kind: '交接', project: 'p-sub', name: '', time: 2000 }),
  doc({ id: 'd2', title: '其他资料', body: '其他内容', kind: '长期记忆', project: 'p-other', name: '滑雪场', time: 3000 }),
];
const notes = [
  note({ id: 'n1', body: '押金退款流程\n细节', project: 'p-sub', updatedAt: 5000 }),
  note({ id: 'n2', body: '无关内容', updatedAt: 6000 }),
];
const clips = [
  clip({ id: 'c1', body: '押金收银话术', project: 'p-sub', time: 4000 }),
  clip({ id: 'c2', body: '别的内容', time: 9000 }),
];
const all = searchAll({ query: '押金', prompts, docs, notes, clips, projects });
// 顺序：指令 → 资料 → 随手记 → 中转站 → 项目
assert.deepEqual(all.map((r) => r.kind + ':' + r.key.split(':')[1]), [
  'prompt:p1', 'doc:d1', 'note:n1', 'clip:c1', 'project:p-sub',
]);
assert.equal(all.find((r) => r.kind === 'doc').projectName, '雁游 / 押金台');
assert.equal(all.find((r) => r.kind === 'note').title, '押金退款流程');
assert.equal(all.find((r) => r.kind === 'note').projectName, '雁游 / 押金台');
assert.equal(all.find((r) => r.kind === 'project').path, '雁游 / 押金台');
// 项目的父级路径也匹配到（雁游 包含「雁游」而不是「押金」）——这里只应有 p-sub
assert.equal(all.filter((r) => r.kind === 'project').length, 1);

// 空查询不产生结果
assert.deepEqual(searchAll({ query: '   ', prompts, docs, notes, clips, projects }), []);

// 分组渲染：下标和扁平列表一致
const groups = groupResults(all);
assert.deepEqual(groups.map((g) => g.kind), ['prompt', 'doc', 'note', 'clip', 'project']);
assert.deepEqual(groups.map((g) => g.label), ['指令', '项目资料', '随手记', '中转站', '项目']);
const flatFromGroups = groups.flatMap((g) => g.items.map((it) => [it.index, it.result.key]));
assert.deepEqual(flatFromGroups.map(([i]) => i), all.map((_, i) => i));
assert.equal(groups[1].items[0].result.key, 'doc:d1');

// ---------- 各类型匹配细节 ----------
// 资料：按 kind / snapshot / path / 项目名都能命中
const docs2 = [
  doc({ id: 'k', title: 'A', body: '', kind: '服务器', time: 3 }),
  doc({ id: 's', title: 'B', body: '', snapshot: '快照里有 redis 端口', time: 2 }),
  doc({ id: 'p', title: 'C', body: '', path: 'D:/notes/redis.md', time: 1 }),
  doc({ id: 'n', title: 'D', body: '', project: 'p-other', name: '滑雪场', time: 4 }),
];
assert.deepEqual(searchAll({ query: '服务器', prompts: [], docs: docs2, notes: [], clips: [], projects }).map((r) => r.key), ['doc:k']);
assert.deepEqual(searchAll({ query: 'REDIS', prompts: [], docs: docs2, notes: [], clips: [], projects }).map((r) => r.key), ['doc:s', 'doc:p']);
assert.deepEqual(searchAll({ query: '滑雪场', prompts: [], docs: docs2, notes: [], clips: [], projects }).map((r) => r.key), ['doc:n', 'project:p-other']);
// 资料按 time 倒序、最多 8 条
const manyDocs = Array.from({ length: 10 }, (_, i) => doc({ id: 'x' + i, title: '同词', time: i + 1 }));
const manyHit = searchAll({ query: '同词', prompts: [], docs: manyDocs, notes: [], clips: [], projects });
assert.equal(manyHit.length, PER_KIND_LIMIT);
assert.deepEqual(manyHit.map((r) => r.key), ['doc:x9', 'doc:x8', 'doc:x7', 'doc:x6', 'doc:x5', 'doc:x4', 'doc:x3', 'doc:x2']);

// 随手记：摘要 / 正文 / originProject / 附件名
const notes2 = [
  note({ id: 'a', body: '## 押金规则\n正文', updatedAt: 5 }),
  note({ id: 'b', body: '别的', originProject: 'p-other', updatedAt: 6 }),
  note({
    id: 'c',
    body: '![截图](note-asset://11111111-1111-1111-1111-111111111111)',
    assets: [{ id: '11111111-1111-1111-1111-111111111111', name: '押金截图.png', mime: 'image/png' }],
    updatedAt: 7,
  }),
  note({ id: 'd', body: '无关', updatedAt: 8 }),
];
assert.deepEqual(searchAll({ query: '押金', prompts: [], docs: [], notes: notes2, clips: [], projects }).map((r) => r.key), ['note:c', 'note:a', 'project:p-sub']);
// 举列：附件名命中的那条摘要为「图片记录」，未归类
const noteC = searchAll({ query: '押金', prompts: [], docs: [], notes: notes2, clips: [], projects }).find((r) => r.key === 'note:c');
assert.equal(noteC.title, '图片记录');
assert.equal(noteC.projectName, undefined);
const noteB = searchAll({ query: '滑雪场', prompts: [], docs: [], notes: notes2, clips: [], projects }).find((r) => r.key === 'note:b');
assert.equal(noteB.projectName, undefined, '只有 originProject 不当作归属项目显示');

// 中转站：正文 / kind / 项目名；time 倒序
const clips2 = [
  clip({ id: 'a', body: '押金话术', time: 1 }),
  clip({ id: 'b', kind: '截图', body: '', project: 'p-sub', time: 3 }),
  clip({ id: 'c', body: '无关', time: 2 }),
];
assert.deepEqual(searchAll({ query: '押金', prompts: [], docs: [], notes: [], clips: clips2, projects }).map((r) => r.key), ['clip:b', 'clip:a', 'project:p-sub']);
assert.deepEqual(searchAll({ query: '截图', prompts: [], docs: [], notes: [], clips: clips2, projects }).map((r) => r.key), ['clip:b']);
assert.deepEqual(searchAll({ query: '押金台', prompts: [], docs: [], notes: [], clips: clips2, projects }).map((r) => r.key), ['clip:b', 'project:p-sub']);

// 项目：按名称/路径匹配，树顺序
const projHit = searchAll({ query: '雁游', prompts: [], docs: [], notes: [], clips: [], projects });
assert.deepEqual(projHit.map((r) => r.key), ['project:p-root', 'project:p-sub']);
assert.equal(projHit[1].path, '雁游 / 押金台');

// 多词查询需要同时命中
assert.equal(searchAll({ query: '押金 不存在', prompts, docs, notes, clips, projects }).length, 0);

console.log('panelSearch.test.mjs 全部断言通过');

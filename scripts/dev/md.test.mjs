// Markdown 渲染逻辑测试：待办识别、嵌套层级、与 Obsidian 行为对齐
import assert from 'node:assert/strict';
import { parseTaskLine } from '../../src/noteText.ts';

// marked 是否真的给出了 task / checked（渲染依赖这两个字段）
import { marked } from '../../src/vendor/marked/marked.js';

const lex = (src) => marked.lexer(src, { gfm: true, breaks: true });

// ---- 1. 待办被 marked 识别为 task ----
const t1 = lex('- [ ] 你好');
const item1 = t1[0].items[0];
assert.equal(item1.task, true, '未勾选待办被识别为 task');
assert.equal(item1.checked, false, '未勾选状态正确');

const t2 = lex('- [x] 完成');
const item2 = t2[0].items[0];
assert.equal(item2.task, true, '已勾选待办被识别为 task');
assert.equal(item2.checked, true, '已勾选状态正确');

// ---- 2. 嵌套待办：子项在父项的 tokens 里形成子 list ----
const t3 = lex('- [ ] 父\n  - [ ] 子');
const parent = t3[0].items[0];
assert.equal(parent.task, true, '父项是待办');
const childList = (parent.tokens ?? []).find((t) => t.type === 'list');
assert.ok(childList, '子列表被解析为嵌套 list');
assert.equal(childList.items[0].task, true, '子项也是待办');
assert.equal(childList.items[0].text, '子');

// ---- 3. 三级嵌套 ----
const t4 = lex('- a\n  - b\n    - c');
const lvl1 = t4[0].items[0];
const lvl2 = (lvl1.tokens ?? []).find((t) => t.type === 'list');
assert.ok(lvl2, '二级列表存在');
const lvl3 = (lvl2.items[0].tokens ?? []).find((t) => t.type === 'list');
assert.ok(lvl3, '三级列表存在');
assert.equal(lvl3.items[0].text, 'c');

// ---- 4. 待办带自动 ID 注释时，正文不含注释 ----
const withId = '- [ ] 任务 <!--td:abc123-->';
const parsed = parseTaskLine(withId);
assert.equal(parsed.text, '任务', '正文已剥离 ID 注释');
assert.equal(parsed.id, 'abc123', 'ID 被单独取出');

// ---- 5. 有序列表 ----
const t5 = lex('1. 一\n2. 二');
assert.equal(t5[0].ordered, true, '有序列表被识别');
assert.equal(t5[0].items.length, 2, '两条有序项');

console.log('md: checks passed');

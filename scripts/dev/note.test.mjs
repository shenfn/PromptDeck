import assert from 'node:assert/strict';
import {
  ensureTaskMarkers, parseTaskLine, parseNoteTasks, toggleTaskInBody, findTaskLine,
  assetIdsIn, summaryOf, plainText, toRichHtml, insertAt, wrapSelection, toggleLinePrefix,
  markdownImage, splitDataUrl, stripTaskMarkers, indentSelection,
} from '../../src/noteText.ts';

let n = 0;
const makeId = () => 'id' + String(++n).padStart(4, '0');

// ---- 任务标记：保存时补稳定 ID，已有标记保留 ----
const raw = '买菜\n- [ ] 买牛奶\n- [x] 已办事项\n  - [ ] 子任务\n普通行';
const once = ensureTaskMarkers(raw, makeId);
assert.equal(once.changed, true);
assert.match(once.body, /- \[ \] 买牛奶 <!--td:id0001-->/);
assert.match(once.body, /- \[x\] 已办事项 <!--td:id0002-->/);
assert.match(once.body, /  - \[ \] 子任务 <!--td:id0003-->/, '缩进保留');
const again = ensureTaskMarkers(once.body, makeId);
assert.equal(again.changed, false, '已经补过就不重复改');
assert.equal(again.body, once.body);

// 同一行重复 ID 会被纠正
const dup = '- [ ] 甲 <!--td:same01-->\n- [ ] 乙 <!--td:same01-->';
const fixed = ensureTaskMarkers(dup, makeId);
const ids = fixed.body.split('\n').map(l => parseTaskLine(l).id);
assert.notEqual(ids[0], ids[1]);

// ---- 解析 ----
assert.deepEqual(parseTaskLine('- [ ] 买牛奶 <!--td:abcd1234-->'), {indent: '', checked: false, text: '买牛奶', id: 'abcd1234'});
assert.equal(parseTaskLine('普通行'), null);
assert.equal(parseTaskLine('- [ ]无空格'), null);
const unmarked = parseTaskLine('- [ ] 无标记');
assert.equal(unmarked?.id, '');
assert.equal(unmarked?.text, '无标记');

const tasks = parseNoteTasks('12345678-aaaa-bbbb-cccc-123456789012', once.body);
assert.equal(tasks.length, 3);
assert.deepEqual(tasks.map(t => [t.text, t.done, t.line]), [['买牛奶', false, 1], ['已办事项', true, 2], ['子任务', false, 3]]);
assert.equal(tasks[0].id, 'id0001');
const autoTasks = parseNoteTasks('12345678-aaaa-bbbb-cccc-123456789012', '- [ ] 还没保存过');
assert.equal(autoTasks[0].id, 'auto-12345678-0');

// ---- 双向勾选：正文移位仍能靠标记找回 ----
let body = once.body;
// 在最上面插入两行，任务整体下移
body = '新增一行\n再增一行\n' + body;
assert.equal(findTaskLine(body, 'id0002'), 4, '移动后仍能定位');
const toggled = toggleTaskInBody(body, 'id0001', null, makeId);
assert.equal(toggled.found, true);
assert.equal(toggled.done, true);
assert.match(toggled.body, /- \[x\] 买牛奶 <!--td:id0001-->/);
const back = toggleTaskInBody(toggled.body, 'id0001', false, makeId);
assert.equal(back.done, false);
// 指定状态幂等：已经是 x 再设 true 不重复变
const same = toggleTaskInBody(back.body, 'id0002', true, makeId);
assert.match(same.body, /- \[x\] 已办事项 <!--td:id0002-->/);
// 行里没有标记也能勾：先补标记再翻转（按行号兜底）
const noMark = '- [ ] 临时任务\n- [ ] 另一条';
const filled = ensureTaskMarkers(noMark, makeId);
const firstId = parseTaskLine(filled.body.split('\n')[0]).id;
const flipped = toggleTaskInBody(noMark, `auto-12345678-0`, null, makeId);
assert.equal(flipped.found, true);
assert.equal(flipped.done, true);
assert.match(flipped.body, /- \[x\] 临时任务/);
// 找不到的任务
assert.equal(toggleTaskInBody(body, 'nope0001', null, makeId).found, false);

// ---- 摘要 ----
assert.equal(summaryOf('第一行摘要\n第二行'), '第一行摘要');
assert.equal(summaryOf('# 标题线\n正文'), '标题线');
assert.equal(summaryOf('   \n\n'), '空白草稿');
assert.equal(summaryOf('![截图](note-asset://12345678-1234-1234-1234-123456789012)'), '图片记录');
assert.equal(summaryOf('很长'.repeat(40)), '很长'.repeat(20) + '…');
assert.equal(summaryOf('- [ ] 待办一条'), '☐ 待办一条');

// ---- 纯文本复制 ----
const richBody = '# 小标题\n**加粗**文字\n- [x] 完成 <!--td:id0002-->\n![截图](note-asset://12345678-1234-1234-1234-123456789012)\n[官网](https://example.com)\n`code`';
const plain = plainText(richBody);
assert.doesNotMatch(plain, /<!--td:/);
assert.doesNotMatch(plain, /\*\*/);
assert.match(plain, /^小标题$/m);
assert.match(plain, /☑ 完成/);
assert.match(plain, /\[图片：截图\]/);
assert.match(plain, /官网 \(https:\/\/example\.com\)/);
assert.match(plain, /^code$/m);
assert.equal(stripTaskMarkers('- [ ] a <!--td:x12345-->'), '- [ ] a');

// ---- 富文本复制：转义 + 内嵌图片 ----
const assetUrl = 'data:image/png;base64,AAAA';
const html = toRichHtml('<b>x</b>\n![图](note-asset://12345678-1234-1234-1234-123456789012)', id => assetUrl);
assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/, '原文里的标签要转义');
assert.match(html, /<img src="data:image\/png;base64,AAAA"/);
assert.doesNotMatch(html, /&lt;img/);
const htmlNoAsset = toRichHtml('![图](note-asset://12345678-1234-1234-1234-123456789012)', () => undefined);
assert.match(htmlNoAsset, /\[图片：图\]/);

// ---- 编辑辅助 ----
assert.deepEqual(insertAt({body: '你好世界', start: 2, end: 2}, '，'), {body: '你好，世界', start: 3, end: 3});
assert.deepEqual(insertAt({body: '你好世界', start: 2, end: 4}, '朋友'), {body: '你好朋友', start: 4, end: 4}, '替换选区');
assert.deepEqual(insertAt({body: 'abc', start: 99, end: 99}, '!'), {body: 'abc!', start: 4, end: 4}, '越界收敛');
const wrapped = wrapSelection({body: '这是重点', start: 2, end: 4}, '**', '**');
assert.deepEqual(wrapped, {body: '这是**重点**', start: 4, end: 6});
const wrapEmpty = wrapSelection({body: 'ab', start: 1, end: 1}, '**', '**');
assert.deepEqual(wrapEmpty, {body: 'a****b', start: 3, end: 3});
const emptyCheck = wrapSelection({body: 'ab', start: 1, end: 1}, '☐ ', '');
assert.equal(emptyCheck.body, 'a☐ b');
const heading = toggleLinePrefix({body: '标题\n正文', start: 1, end: 1}, '## ');
assert.equal(heading.body, '## 标题\n正文');
assert.equal(heading.start, 4);
const heading2 = toggleLinePrefix({body: '标题\n正文', start: 4, end: 4}, '## ');
assert.equal(heading2.body, '标题\n## 正文');
const unHeading = toggleLinePrefix({body: '## 标题', start: 4, end: 4}, '## ');
assert.equal(unHeading.body, '标题');
assert.equal(unHeading.start, 1);
assert.equal(markdownImage('截[图]', '12345678-1234-1234-1234-123456789012'), '![截 图](note-asset://12345678-1234-1234-1234-123456789012)');
assert.deepEqual(splitDataUrl('data:image/png;base64,QUJD'), {mime: 'image/png', base64: 'QUJD'});
assert.equal(splitDataUrl('not base64 <'), null);
assert.deepEqual(assetIdsIn('a ![x](note-asset://12345678-1234-1234-1234-123456789012) ![y](note-asset://12345678-1234-1234-1234-123456789012)'), ['12345678-1234-1234-1234-123456789012']);

console.log('note: checks passed');

// ---- Tab 缩进：单行插入 / 光标前有缩进时回删 ----
const s1 = indentSelection({ body: 'abc', start: 1, end: 1 }, false);
assert.equal(s1.body, '  abc', '单行缩进插入两个空格');
assert.equal(s1.start, 3, '光标随缩进右移');
const s2 = indentSelection({ body: '  abc', start: 2, end: 2 }, true);
assert.equal(s2.body, 'abc', '光标前有缩进则整块去掉');
assert.equal(s2.start, 0, '光标左移');
const s3 = indentSelection({ body: 'abc', start: 1, end: 1 }, true);
assert.equal(s3.body, 'abc', '没有缩进时反缩进不改内容');

// ---- Tab 缩进：多行选区整块处理，选区范围保持 ----
const multi = { body: 'a\nb\nc', start: 0, end: 5 };
const m1 = indentSelection(multi, false);
assert.equal(m1.body, '  a\n  b\n  c', '多行每行都加缩进');
assert.equal(m1.start, 0, '选区起点不动');
assert.equal(m1.end, 11, '选区终点覆盖全部新增缩进');

// 只选中间两行
const part = { body: 'a\nb\nc', start: 2, end: 4 };
const m2 = indentSelection(part, false);
assert.equal(m2.body, 'a\n  b\n  c', '从第二行起才缩进');
assert.equal(m2.start, 2, '起点在行首时保持行首（不插入到缩进中间）');

// 多行反缩进
const m3 = indentSelection({ body: '  a\n  b', start: 0, end: 7 }, true);
assert.equal(m3.body, 'a\nb', '多行反缩进去掉每行缩进');
assert.equal(m3.start, 0, '起点不动');
assert.equal(m3.end, 3, '终点按删除量收缩');

// 混合缩进：只去掉实际存在的
const m4 = indentSelection({ body: '  a\nb', start: 0, end: 5 }, true);
assert.equal(m4.body, 'a\nb', '没缩进的行原样保留');

// ---- 回车续写：列表 / 待办 / 有序列表 / 引用，空条目退出 ----
// 直接测 noteText 里的解析器，确认空条目和带 ID 的情况都能识别
const empty = parseTaskLine('- [ ] ');
assert.ok(empty, '空待办条目仍能解析出行结构');
assert.equal(empty.text, '', '空条目的文本为空');
const t1 = parseTaskLine('- [ ] 有内容');
assert.ok(t1, '有内容的待办能解析');
assert.equal(t1.text, '有内容');
const t2 = parseTaskLine('- [ ] 有内容 <!--td:abc123-->');
assert.ok(t2, '带自动 ID 的待办能解析');
assert.equal(t2.id, 'abc123', 'ID 被正确取出');
assert.equal(t2.text, '有内容', '文本不含注释');

// 列表前缀切换（回车续写依赖同样的前缀判断）
const lp = toggleLinePrefix({ body: 'abc', start: 0, end: 0 }, '- ');
assert.equal(lp.body, '- abc');
const lp2 = toggleLinePrefix({ body: '- abc', start: 2, end: 2 }, '- ');
assert.equal(lp2.body, 'abc', '已有前缀时去掉');

import assert from 'node:assert/strict';
import {candidates} from '../../src/candidates.ts';

// AI 回复里常见写法：正文给链接，链接是 file:///D:/...
const reply='已生成文档：\n\n- 文档路径：[雪场部署后配置检查与上线验收清单.md](file:///d:/Work/ShuYao/jlhxc/docs/雪场部署后配置检查与上线验收清单.md)\n';
assert.deepEqual(candidates(reply), ['d:/Work/ShuYao/jlhxc/docs/雪场部署后配置检查与上线验收清单.md']);

// 直接写路径仍然能提取，多个路径都拿到
const plain='输出 D:\\Work\\a\\交接文档.md 和 D:\\Work\\b\\清单.md';
assert.deepEqual(candidates(plain), ['D:\\Work\\a\\交接文档.md', 'D:\\Work\\b\\清单.md']);

// file:// 少写两层斜杠、带 %20 空格、localhost 前缀也要认
assert.deepEqual(candidates('file://D:/x/交接 说明.md'.replace(' ', '%20')), ['D:/x/交接 说明.md']);
assert.deepEqual(candidates('file://localhost/e:/y/清单.md'), ['e:/y/清单.md']);

// 不是本地路径的文字不要误当成路径
assert.deepEqual(candidates('详见 https://example.com/a/b.md'), []);
assert.deepEqual(candidates('域名 example:端口 80'), []);
assert.deepEqual(candidates('里面提到 file: 这个词'), []);

console.log('candidates: 4 groups of checks passed');

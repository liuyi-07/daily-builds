'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./engine.js');

function texts(r) { return r.candidates.map((c) => c.text); }
function kindTexts(r, k) { return r.candidates.filter((c) => c.kind === k).map((c) => c.text); }

test('示例对话：五个桶的候选数与离线预期一致', () => {
  const r = H.extractCandidates(H.SAMPLE);
  assert.equal(r.candidates.length, 10);
  assert.deepEqual(r.stats.perKind, { goal: 1, decided: 3, constraint: 2, open: 2, next: 2 });
  assert.deepEqual(r.stats.dropped, { goal: 0, decided: 0, constraint: 0, open: 0, next: 0 });
  assert.equal(r.stats.truncated, false);
  assert.equal(r.warnings.length, 0);
});

test('示例对话：行号指向原文、说话人都是用户、id 连续', () => {
  const r = H.extractCandidates(H.SAMPLE);
  assert.deepEqual(r.candidates.map((c) => c.id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10']);
  assert.deepEqual(r.candidates.map((c) => c.line), [1, 3, 5, 7, 9, 13, 15, 17, 18, 20]);
  assert.ok(r.candidates.every((c) => c.speaker === 'user'));
  assert.ok(r.candidates.every((c) => c.text.length <= 80 && !c.text.includes('我：')));
});

test('示例对话：类型归桶正确', () => {
  const r = H.extractCandidates(H.SAMPLE);
  assert.deepEqual(kindTexts(r, 'goal'), ['我想给实验室的新同学做一次 30 分钟的入门分享，主题是「怎么用 AI 读论文」。']);
  assert.equal(kindTexts(r, 'decided').length, 3);
  assert.ok(kindTexts(r, 'decided')[0].startsWith('决定用「三步读论文法」'));
  assert.ok(kindTexts(r, 'constraint').some((t) => t.startsWith('不要讲模型原理')));
  assert.ok(kindTexts(r, 'constraint').some((t) => t.startsWith('PPT 必须用实验室的老模板')));
  assert.equal(kindTexts(r, 'open').length, 2);
  assert.ok(kindTexts(r, 'open')[0].startsWith('时间还没定'));
  assert.ok(kindTexts(r, 'open')[1].includes('要不要留 5 分钟提问'));
  assert.equal(kindTexts(r, 'next').length, 2);
  assert.ok(kindTexts(r, 'next')[0].startsWith('下一步先做 6 页幻灯片'));
});

test('示例对话：AI 的问句没有混进候选', () => {
  const r = H.extractCandidates(H.SAMPLE);
  const all = texts(r).join('\n');
  assert.ok(!all.includes('你希望主线怎么走'));
  assert.ok(!all.includes('要不要在第 2 步加一个现场用 AI 示范的环节'));
  assert.ok(!all.includes('需要我帮你写幻灯片内容吗'));
  assert.ok(!all.includes('6 页的话'));
});

test('AI 问句：即使带「要不要」也跳过', () => {
  const r = H.extractCandidates('AI：要不要我把幻灯片也一起写好？\n用户：要不要现在发给他？');
  assert.equal(r.candidates.length, 1);
  assert.equal(r.candidates[0].speaker, 'user');
  assert.equal(r.candidates[0].kind, 'open');
});

test('AI 陈述句可以当候选，但说话人标成 ai', () => {
  const r = H.extractCandidates('AI：已经决定采用方案 B，周三前给答复。');
  assert.equal(r.candidates.length, 1);
  assert.equal(r.candidates[0].speaker, 'ai');
  assert.equal(r.candidates[0].kind, 'decided');
});

test('Markdown 标题切换说话人', () => {
  const raw = '# 对话导出\n\n## 用户\n我想做一个每天早上的天气小卡片。\n\n## ChatGPT\n好的。\n\n### 用户（你）\n下一步先写 HTML 骨架。\n\n## 助手\n要不要加语音播报？';
  const r = H.extractCandidates(raw);
  assert.deepEqual(r.candidates.map((c) => [c.kind, c.speaker]), [['goal', 'user'], ['next', 'user']]);
});

test('行内说话人前缀：加粗、冒号、全角都认', () => {
  const r = H.extractCandidates('**用户**：目标是周六前交初稿。\nAI: 下一步先做目录？\n我：下一步先写目录。\nQ: 还要不要加附录？');
  assert.deepEqual(r.candidates.map((c) => [c.kind, c.speaker]), [['goal', 'user'], ['next', 'user'], ['open', 'user']]);
  // AI 那句「下一步先做目录？」是问句，被跳过，所以 next 只来自用户那一行
  assert.deepEqual(kindTexts(r, 'next'), ['下一步先写目录。']);
});

test('代码块里的内容一律不扫，并计数', () => {
  const raw = '我：目标是做一个工具。\n```\n必须是这段代码里的句子\n下一步先做这个\n```\n我：下一步先写说明。';
  const r = H.extractCandidates(raw);
  assert.deepEqual(texts(r), ['目标是做一个工具。', '下一步先写说明。']);
  assert.equal(r.stats.skippedCode, 2);
});

test('~ 围栏也能识别', () => {
  const r = H.extractCandidates('~~~\n必须忽略这一行\n~~~\n必须保留这一行');
  assert.deepEqual(texts(r), ['必须保留这一行']);
});

test('表格行跳过并计数', () => {
  const raw = '| 事项 | 说明 |\n| --- | --- |\n| 必须做 | 必须做这个 |\n我：必须离线可用。';
  const r = H.extractCandidates(raw);
  assert.deepEqual(texts(r), ['必须离线可用。']);
  assert.equal(r.stats.skippedTable, 3);
});

test('列表符号、勾选框、编号都剥掉', () => {
  const raw = '- 必须用模板\n* 下一步先发给老师\n1. 决定改成周三\n2) 不能超过 10 分钟\n（3）先做封面草稿\n① 目标是用 A 方案\n- [ ] 待定：是否加附录\n- [x] 必须离线可用';
  const r = H.extractCandidates(raw);
  const t = texts(r);
  assert.ok(t.includes('必须用模板'));
  assert.ok(t.includes('下一步先发给老师'));
  assert.ok(t.includes('决定改成周三'));
  assert.ok(t.includes('不能超过 10 分钟'));
  assert.ok(t.includes('先做封面草稿'));
  assert.ok(t.includes('目标是用 A 方案'));
  assert.ok(t.includes('待定：是否加附录'));
  assert.ok(t.includes('必须离线可用'));
});

test('重复句子只留一条（忽略标点空白和大小写）', () => {
  const r = H.extractCandidates('我：必须用模板。\n用户：必须用模板\n用户：必须用模板！\n用户：必须用离线模板。');
  assert.equal(r.candidates.length, 2);
});

test('分号拆句、问号结尾保留', () => {
  const r = H.extractCandidates('我：必须用模板；必须离线；要不要加附录？');
  assert.deepEqual(r.candidates.map((c) => c.kind), ['constraint', 'constraint', 'open']);
  assert.equal(r.candidates[2].text, '要不要加附录？');
});

test('小数点不会被当句号拆开', () => {
  const r = H.extractCandidates('我：误差必须控制在 0.5 以内。');
  assert.equal(r.candidates.length, 1);
  assert.equal(r.candidates[0].text, '误差必须控制在 0.5 以内。');
});

test('短句和纯问句不当候选', () => {
  const r = H.extractCandidates('目标。\n这是今天完成的第三件事。\n这个要放哪里？\n嗯。');
  assert.equal(r.candidates.length, 0);
});

test('没有线索但含「要不要」的问句归未决', () => {
  const r = H.extractCandidates('周末去爬山？\n周末要不要去爬山？\n能不能改成周五？');
  assert.deepEqual(texts(r), ['周末要不要去爬山？', '能不能改成周五？']);
  assert.ok(r.candidates.every((c) => c.kind === 'open'));
});

test('目标优先级高于同一句里的约束', () => {
  const r = H.extractCandidates('我：目标是做一个必须离线可用的工具。');
  assert.equal(r.candidates[0].kind, 'goal');
});

test('「决定不用」归已定，不归约束', () => {
  const r = H.extractCandidates('我：决定不用花哨的模板。');
  assert.equal(r.candidates[0].kind, 'decided');
});

test('空输入、只有空白、只有说话人前缀都不崩', () => {
  for (const raw of ['', '   \n\n\t', '我：\nAI：', null, undefined]) {
    const r = H.extractCandidates(raw);
    assert.equal(r.candidates.length, 0);
    assert.equal(r.stats.totalBeforeCap, 0);
  }
});

test('CRLF 换行按一行算，行号正确', () => {
  const r = H.extractCandidates('我：目标是做一个工具。\r\nAI：好的。\r\n我：下一步先写说明。');
  assert.deepEqual(r.candidates.map((c) => c.line), [1, 3]);
});

test('同一类型超过 8 条只留 8 条并报告丢弃数', () => {
  let raw = '';
  for (let i = 1; i <= 12; i++) raw += '用户：决定采用方案 ' + i + ' 来推进这件事。\n';
  const r = H.extractCandidates(raw);
  assert.equal(r.candidates.length, 8);
  assert.equal(r.stats.totalBeforeCap, 12);
  assert.equal(r.stats.dropped.decided, 4);
  assert.ok(r.candidates.every((c) => c.kind === 'decided'));
  // 留下的按原文行号升序
  const lines = r.candidates.map((c) => c.line);
  assert.deepEqual(lines, lines.slice().sort((a, b) => a - b));
});

test('超长度截断到 MAX_CHARS 并警告', () => {
  const raw = '我：目标是做一个工具。\n' + '我：目标是' + '啊'.repeat(H.MAX_CHARS + 50);
  const r = H.extractCandidates(raw);
  assert.equal(r.stats.truncated, true);
  assert.equal(r.warnings.length, 1);
  assert.ok(r.candidates.some((c) => c.text === '目标是做一个工具。'));
  assert.ok(r.candidates.every((c) => c.text.length < H.MAX_CHARS));
});

test('元话术和「好的，」开头被清理', () => {
  const r = H.extractCandidates('如果需要我可以先做幻灯片。\n我：好的，下一步先写测试。\nAI：希望这些内容对你有帮助。');
  assert.deepEqual(texts(r), ['下一步先写测试。']);
});

test('fillFields 只填勾选的，按原文顺序，一行一条', () => {
  const r = H.extractCandidates(H.SAMPLE);
  const f = H.fillFields(r.candidates, ['c4', 'c1', 'c10', 'c4', 'nope']);
  assert.equal(f.goal, '我想给实验室的新同学做一次 30 分钟的入门分享，主题是「怎么用 AI 读论文」。');
  assert.equal(f.open, '时间还没定，是周五下午还是周六上午，等老师回复。');
  assert.equal(f.next, '不用，你先帮我把这三步法的每一步写一句给新同学看的解释。');
  assert.equal(f.decided, '');
  assert.equal(f.constraint, '');
});

test('fillFields 不修改候选对象，空选择返回五个空串', () => {
  const r = H.extractCandidates(H.SAMPLE);
  const before = JSON.stringify(r.candidates);
  H.fillFields(r.candidates, ['c1', 'c2', 'c3', 'c4', 'c5']);
  assert.equal(JSON.stringify(r.candidates), before);
  assert.deepEqual(H.fillFields(r.candidates, []), { goal: '', decided: '', constraint: '', open: '', next: '' });
  assert.deepEqual(H.fillFields(null, null), { goal: '', decided: '', constraint: '', open: '', next: '' });
});

test('fillFields 把同桶多条用换行连接', () => {
  const r = H.extractCandidates(H.SAMPLE);
  const ids = r.candidates.filter((c) => c.kind === 'decided').map((c) => c.id);
  const f = H.fillFields(r.candidates, ids);
  assert.equal(f.decided.split('\n').length, 3);
  assert.ok(f.decided.startsWith('决定用「三步读论文法」'));
});

test('composeBrief：空单也有完整结构和规则', () => {
  const b = H.composeBrief({});
  assert.ok(b.startsWith('【对话交接单】'));
  assert.ok(b.includes('以这张单为准；单里没写的事，不要自行假设，先问我。'));
  for (const t of ['## 一、这次要完成什么', '## 二、已经定下的事（不要再问，不要擅自改）', '## 三、必须守住的约束', '## 四、还没定的问题（先问我，别替我拍板）', '## 五、下一步（从这里开始）']) {
    assert.ok(b.includes(t), t);
  }
  assert.equal((b.match(/本单未写/g) || []).length, 5);
  assert.ok(b.trimEnd().endsWith('等我确认后再开始。'));
  assert.equal(b.trim().split('等我确认后再开始。')[0].split('以这张单为准').length, 2);
});

test('composeBrief：五段顺序固定，目标段不加 - 前缀', () => {
  const f = { goal: '交一份初稿', decided: '用 A 方案', constraint: '必须离线', open: '时间待定', next: '先写目录' };
  const b = H.composeBrief(f);
  const order = ['## 一、这次要完成什么\n交一份初稿\n', '## 二、已经定下的事（不要再问，不要擅自改）\n- 用 A 方案\n', '## 三、必须守住的约束\n- 必须离线\n', '## 四、还没定的问题（先问我，别替我拍板）\n- 时间待定\n', '## 五、下一步（从这里开始）\n- 先写目录\n'];
  let last = -1;
  for (const seg of order) {
    const i = b.indexOf(seg);
    assert.ok(i > last, seg);
    last = i;
  }
});

test('composeBrief：填了内容就不再出现该段的占位提示', () => {
  const b = H.composeBrief({ goal: '交初稿', decided: '用 A', constraint: '', open: '待定', next: '' });
  assert.equal((b.match(/本单未写/g) || []).length, 2);
  assert.ok(b.includes('## 三、必须守住的约束\n（本单未写：先问我有什么限制。）'));
});

test('composeBrief 保留尖括号和脚本字样，不做执行也不丢字', () => {
  const evil = '<img src=x onerror=alert(1)> 必须原样保留';
  const b = H.composeBrief({ constraint: evil });
  assert.ok(b.includes('- ' + evil));
});

test('toLines 清理列表符与空行', () => {
  assert.deepEqual(H.toLines('\n- A\n1. B\n  \n* C\r\nD'), ['A', 'B', 'C', 'D']);
  assert.deepEqual(H.toLines(''), []);
  assert.deepEqual(H.toLines(undefined), []);
});

test('auditFields：空单五桶全缺', () => {
  const a = H.auditFields({});
  assert.equal(a.filled, 0);
  assert.equal(a.total, 5);
  assert.deepEqual(a.missing, ['目标', '已定', '约束', '未决', '下一步']);
  assert.equal(a.items.length, 6);
  assert.equal(a.placeholders.length, 0);
  assert.equal(a.placeholderNote, '');
  assert.ok(a.items[0].note.includes('新对话不知道要做成什么'));
});

test('auditFields：填满后五桶全过，占位符被抓出且去重', () => {
  const a = H.auditFields({ goal: '交初稿 TODO', decided: '用 A 方案', constraint: '必须离线', open: '时间待定 待补', next: '下一步 待补' });
  assert.equal(a.filled, 5);
  assert.deepEqual(a.missing, []);
  assert.deepEqual(a.placeholders, ['TODO', '待补']);
  assert.ok(a.placeholderNote.includes('TODO'));
  assert.equal(a.placeholderNote.includes('待补」'), true);
  assert.equal(a.items[5].key, 'placeholder');
  assert.equal(a.items[5].ok, false);
});

test('auditFields：没有占位符时该项通过', () => {
  const a = H.auditFields({ goal: '交初稿', decided: '用 A', constraint: '必须离线', open: '时间待定', next: '先写目录' });
  assert.equal(a.items[5].ok, true);
  assert.equal(a.items[5].note, '');
});

test('端到端：示例 → 勾选 → 交接单 → 自检全过', () => {
  const r = H.extractCandidates(H.SAMPLE);
  const f = H.fillFields(r.candidates, r.candidates.map((c) => c.id));
  const a = H.auditFields(f);
  assert.equal(a.filled, 5);
  const b = H.composeBrief(f);
  assert.ok(b.includes('## 二、已经定下的事（不要再问，不要擅自改）\n- 决定用「三步读论文法」做主线'));
  assert.ok(b.includes('- 哦对，要不要留 5 分钟提问，等问完老师再定。'));
  assert.ok(b.includes('## 一、这次要完成什么\n我想给实验室的新同学'));
  assert.ok(!b.includes('本单未写'));
  assert.ok(!b.includes('请补充'));
});

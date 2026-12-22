'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('./engine.js');

const SAMPLE = `你是一个耐心的中文学习助手，请始终用“您”称呼用户。
【你的学科】是初中物理，主要帮学生弄懂概念。

回答要求：
- 必须用中文回答，语气亲切自然。
- 回答要尽量详细，概念、推导和例子都要展开讲。
- 回答要简洁，控制在 120 字以内，不要展开解释。
- 请用 Markdown 表格整理要点。
- 只输出 JSON，字段包括 summary 和 steps。
- 不要使用 Markdown 表格，也不要用 JSON。
- 必须用中文回答，语气亲切自然。
- 遇到不确定的知识点先向我确认，不要直接编。
- 直接给出答案，不要反问，也不要提问。
- 必须给每个结论标注来源；但不要给出处，也不要引用资料。
- 多使用 emoji 让回答活泼，必要时用表情符号。
- 不要使用 emoji 或表情符号。
- 请用“你”称呼用户。`;

function byType(r, type) { return r.findings.filter(f => f.type === type); }
function byCat(r, cat) { return r.findings.filter(f => f.category === cat); }

test('解析：按行与句号切、去列表符号、保留行号', () => {
  const p = E.parseRules('# 标题\n\n- 用中文回答。要简洁；别用英文！\n1. 必须给出处\n');
  assert.equal(p.rules.length, 4);
  assert.deepEqual(p.rules.map(r => r.text), ['用中文回答', '要简洁', '别用英文', '必须给出处']);
  assert.deepEqual(p.rules.map(r => r.line), [3, 3, 3, 4]);
});

test('解析：跳过代码块、示例行、标题、问句和空行', () => {
  const p = E.parseRules('## 规则\n示例：必须用英文回答。\n```\n必须用 JSON 输出 {{x}}\n```\n今天要做什么？\n用中文回答。\n');
  assert.equal(p.fencedLines, 1);
  assert.deepEqual(p.rules.map(r => r.text), ['用中文回答']);
});

test('解析：CRLF 与过短碎片不计入规矩', () => {
  const p = E.parseRules('用中文回答。\r\n是。\r\n嗯嗯\r\n');
  assert.deepEqual(p.rules.map(r => r.text), ['用中文回答']);
});

test('解析：最多 400 条规矩，超出置 truncated', () => {
  const lines = [];
  for (let i = 0; i < 420; i++) lines.push('第' + i + '条规则：用中文回答');
  const p = E.parseRules(lines.join('\n'));
  assert.equal(p.rules.length, 400);
  assert.equal(p.truncated, true);
  const r = E.analyze(lines.join('\n'));
  assert.equal(r.stats.rules, 400);
  assert.equal(r.stats.truncated, true);
});

test('空输入与只有空白：ok=false 并给出中文提示', () => {
  for (const s of ['', '   \n\t\n']) {
    const r = E.analyze(s);
    assert.equal(r.ok, false);
    assert.match(r.error, /先贴一段提示词/);
    assert.deepEqual(r.findings, []);
  }
});

test('只有标题 / 代码块 / 问句：ok=false 且说明原因', () => {
  const a = E.analyze('# 标题\n\n```\n{{name}}\n```');
  assert.equal(a.ok, false);
  assert.match(a.error, /代码块/);
  const b = E.analyze('今天天气怎么样？');
  assert.equal(b.ok, false);
  assert.match(b.error, /没有找到可以检查的规矩句/);
});

test('单条普通提示词：ok=true、无发现、统计正确', () => {
  const r = E.analyze('用中文回答。');
  assert.equal(r.ok, true);
  assert.equal(r.findings.length, 0);
  assert.deepEqual(r.counts, { conflict: 0, duplicate: 0, placeholder: 0 });
  assert.equal(r.stats.rules, 1);
  assert.equal(r.stats.chars, 6);
  assert.equal(r.stats.lines, 1);
});

test('格式对撞：JSON ↔ 表格', () => {
  const r = E.analyze('只输出 JSON。\n请用 Markdown 表格整理。');
  const f = byCat(r, 'format');
  assert.equal(f.length, 1);
  assert.match(f[0].title, /JSON ↔ 表格/);
  assert.deepEqual(f[0].evidence.map(e => e.line), [1, 2]);
});

test('格式对撞：列表 ↔ 纯文本 ↔ XML 多对', () => {
  const r = E.analyze('用列表输出。\n只输出纯文本。\n请以 XML 返回。');
  const f = byCat(r, 'format');
  assert.equal(f.length, 3); // list-plain, list-xml, plain-xml
  assert.ok(f.every(x => x.type === 'conflict' && x.suggestion && x.detail));
});

test('格式：同一条里「要 JSON、不要表格」不算对撞', () => {
  const r = E.analyze('只输出 JSON，不要用 Markdown 表格。');
  assert.equal(r.findings.length, 0);
});

test('格式：一边要表格、另一边不要表格', () => {
  const r = E.analyze('用表格回答。\n不要使用表格。');
  const f = byCat(r, 'format');
  assert.equal(f.length, 1);
  assert.match(f[0].title, /要 表格，又不要 表格/);
});

test('格式：同一句里「只输出 JSON，不要用 JSON」也算自我对撞', () => {
  const r = E.analyze('只输出 JSON，不要用 JSON。');
  const f = byCat(r, 'format');
  assert.equal(f.length, 1);
  assert.equal(f[0].evidence.length, 1);
  assert.match(f[0].title, /同一句里/);
});

test('格式：否定词里的「别」不误伤「特别」', () => {
  const r = E.analyze('特别要用 JSON 输出。');
  assert.equal(r.findings.length, 0);
});

test('格式：不要表格、改用分点——不算对撞，并识别出列表', () => {
  const r = E.analyze('不要用表格，改用分点列出。');
  assert.equal(r.findings.length, 0);
  const p = E.parseRules('不要用表格，改用分点列出。');
  const feat = E._internal.extractFeatures(p.rules[0]);
  assert.equal(feat.formats.list, true);
  assert.equal(feat.bannedFormats.table, true);
});

test('格式：提到资料里的表格但不是要输出表格，不误报', () => {
  const r = E.analyze('按资料里的表格整理要点，不要自己编。\n只输出 JSON。');
  assert.equal(byCat(r, 'format').length, 0);
});

test('详简对撞：详细 ↔ 简洁', () => {
  const r = E.analyze('回答要尽量详细，例子要展开讲。\n回答要简洁，不要解释。');
  const f = byCat(r, 'length');
  assert.equal(f.length, 1);
  assert.match(f[0].title, /要详细 ↔ 要简洁/);
});

test('详简：「不要详细展开」不被当成「要详细」', () => {
  const r = E.analyze('不要详细展开。\n回答要简洁。');
  assert.equal(byCat(r, 'length').length, 0);
  assert.equal(r.findings.length, 0);
});

test('详简：一句里「既要详细又要简洁」被点出', () => {
  const r = E.analyze('回答既要详细又要简洁。');
  const f = byCat(r, 'length');
  assert.equal(f.length, 1);
  assert.match(f[0].title, /同一句/);
});

test('字数上下限：至少 500 却不超过 200', () => {
  const r = E.analyze('字数不超过 200 字。\n字数不少于 500 字。');
  const f = byCat(r, 'bounds');
  assert.equal(f.length, 1);
  assert.match(f[0].title, /至少 500 字，却不超过 200 字/);
  assert.deepEqual(f[0].evidence.map(e => e.line).sort(), [1, 2]);
});

test('字数上下限：同一句里下限大于上限', () => {
  const r = E.analyze('回答不少于 500 个字，但不超过 200 个字。');
  const f = byCat(r, 'bounds');
  assert.equal(f.length, 1);
  assert.equal(f[0].evidence.length, 1);
});

test('字数上下限：合理区间、相等边界、不同单位不算对撞', () => {
  assert.equal(E.analyze('最多 300 字。\n至少 100 字。').findings.length, 0);
  assert.equal(E.analyze('不超过 200 字。\n不少于 200 字。').findings.length, 0);
  assert.equal(E.analyze('不超过 200 字。\n至少 500 token。').findings.length, 0);
});

test('字数上下限：解析「200-300 字」与「控制在 120 字以内」', () => {
  const a = E._internal.parseBounds('字数在 200-300 字之间');
  assert.deepEqual(a, [{ kind: 'min', value: 200, unit: '字' }, { kind: 'max', value: 300, unit: '字' }]);
  const b = E._internal.parseBounds('控制在 120 字以内');
  assert.deepEqual(b, [{ kind: 'max', value: 120, unit: '字' }]);
  const c = E._internal.parseBounds('600 token 以上');
  assert.deepEqual(c, [{ kind: 'min', value: 600, unit: 'token' }]);
});

test('回答语言：中文 ↔ 英文（含英文提示词）', () => {
  const r = E.analyze('请用中文回答。\nYou must respond in English.');
  const f = byCat(r, 'language');
  assert.equal(f.length, 1);
  assert.match(f[0].title, /中文 ↔ 英文/);
});

test('语言：「把英文翻译成中文」不算要求用英文回答', () => {
  const r = E.analyze('把英文翻译成中文。\n只输出中文。');
  assert.equal(byCat(r, 'language').length, 0);
});

test('语言：「不要出现英文」不当作要求英文', () => {
  const r = E.analyze('只使用中文，不要出现英文。\n用英文回答。');
  const f = byCat(r, 'language');
  assert.equal(f.length, 1);
  assert.deepEqual(f[0].evidence.map(e => e.line), [1, 2]);
});

test('称呼：「您」↔「你」；普通「你的话」不误报', () => {
  const r = E.analyze('请始终用“您”称呼用户。\n请用“你”称呼用户。');
  const f = byCat(r, 'address');
  assert.equal(f.length, 1);
  assert.match(f[0].title, /您.*你/);
  assert.equal(E.analyze('用你的话简要回答。\n请使用您的专业知识回答。').findings.length, 0);
});

test('表情符号：要用 ↔ 不要用；「不要使用 emoji」不当作要用', () => {
  const r = E.analyze('回答时多使用 emoji。\n不要使用 emoji 或表情符号。');
  const f = byCat(r, 'emoji');
  assert.equal(f.length, 1);
  assert.equal(E.analyze('不要使用 emoji，回答简洁。').findings.length, 0);
});

test('先问还是直接答：「不确定先确认」↔「直接回答不要反问」', () => {
  const r = E.analyze('遇到不确定的知识点先向我确认，不要直接编。\n直接给出答案，不要反问，也不要提问。');
  const f = byCat(r, 'clarify');
  assert.equal(f.length, 1);
  assert.match(f[0].title, /先问还是直接答/);
});

test('先问还是直接答：同一句「先确认，再直接回答」不算对撞', () => {
  const r = E.analyze('先向我确认，再直接回答。');
  assert.equal(byCat(r, 'clarify').length, 0);
});

test('先问还是直接答：「不要问我，直接给答案」作为直接答一方', () => {
  const r = E.analyze('信息不足时先提问。\n不要问我，直接给答案。');
  assert.equal(byCat(r, 'clarify').length, 1);
});

test('来源：要标注 ↔ 不要给出处；「不要编造来源」不算否定引用', () => {
  const r = E.analyze('必须给每个结论标注来源。\n不要给出处，也不要引用资料。');
  const f = byCat(r, 'citation');
  assert.equal(f.length, 1);
  assert.equal(E.analyze('只根据提供的资料回答，不要编造来源；每个结论标注来源。').findings.length, 0);
});

test('来源：「引用资料时注明出处」被认作要给出处', () => {
  const p = E.parseRules('引用资料时注明出处。');
  assert.equal(E._internal.extractFeatures(p.rules[0]).cite, true);
});

test('重复：去掉请/必须/标点后相同的两句', () => {
  const r = E.analyze('必须用中文回答，语气亲切自然。\n请用中文回答，语气亲切自然！');
  const f = byType(r, 'duplicate');
  assert.equal(f.length, 1);
  assert.match(f[0].title, /2 句几乎一样/);
  assert.deepEqual(f[0].evidence.map(e => e.line), [1, 2]);
});

test('重复：换了说法的近似重复', () => {
  const r = E.analyze('不要在回答里编造没有根据的来源信息。\n不要在回答里编造没有根据的来源信息哦。');
  const f = byType(r, 'duplicate');
  assert.equal(f.length, 1);
  assert.match(f[0].title, /换了说法/);
});

test('重复：相反要求（中文 vs 英文）不被当重复', () => {
  const r = E.analyze('用中文回答。\n用英文回答。');
  assert.equal(byType(r, 'duplicate').length, 0);
  assert.equal(byCat(r, 'language').length, 1);
});

test('占位符：{{}}、【你的…】、[请填写…]、TODO、XXX', () => {
  const r = E.analyze('请扮演【你的角色】回答。\n输出格式记作 {{format}}。\n项目名：[请填写项目名]。\nTODO 待补。\nXXX 是名字。');
  const f = byType(r, 'placeholder');
  const titles = f.map(x => x.title).join('\n');
  assert.match(titles, /\{\{format\}\}/);
  assert.match(titles, /【你的角色】/);
  assert.match(titles, /\[请填写项目名\]/);
  assert.match(titles, /TODO/);
  assert.match(titles, /XXX/);
  assert.equal(f.length, 5);
});

test('占位符：【重点】不被当成占位符；代码块里的占位符被跳过', () => {
  const r = E.analyze('【重点】必须用中文回答。\n```\n{{name}}\n```');
  assert.equal(byType(r, 'placeholder').length, 0);
  assert.equal(r.stats.fencedLines, 1);
});

test('占位符：同一空位出现多次只出一张卡并计数', () => {
  const r = E.analyze('【你的主题】很重要。\n请围绕【你的主题】展开。');
  const f = byType(r, 'placeholder');
  assert.equal(f.length, 1);
  assert.match(f[0].detail, /出现 2 次/);
});

test('示例：真实示例的完整统计与发现（8 对撞 / 1 重复 / 1 待填）', () => {
  const r = E.analyze(SAMPLE);
  assert.equal(r.ok, true);
  assert.equal(r.counts.conflict, 8);
  assert.equal(r.counts.duplicate, 1);
  assert.equal(r.counts.placeholder, 1);
  assert.equal(r.findings.length, 10);
  assert.equal(r.stats.rules, 17);
  const cats = r.findings.map(f => f.category);
  assert.equal(cats.filter(c => c === 'format').length, 3);
  for (const cat of ['length', 'address', 'emoji', 'clarify', 'citation']) {
    assert.ok(cats.includes(cat), '缺少 ' + cat);
  }
  const ids = r.findings.map(f => f.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const f of r.findings) {
    assert.equal(typeof f.title, 'string');
    assert.ok(f.title.length > 0);
    assert.ok(f.detail.length > 0);
    assert.ok(f.suggestion.length > 0);
    assert.ok(f.evidence.length >= 1);
    assert.ok(f.evidence[0].line >= 1);
    assert.ok(f.categoryLabel.length > 0);
  }
  assert.deepEqual(r.findings[0], Object.assign({}, r.findings[0]));
});

test('发现按行号排序，id 连续', () => {
  const r = E.analyze(SAMPLE);
  let last = 0;
  r.findings.forEach((f, i) => {
    assert.equal(f.id, 'f' + (i + 1));
    const firstLine = Math.min(...f.evidence.map(e => e.line));
    assert.ok(firstLine >= last, '行号应不下降');
    last = firstLine;
  });
});

test('回执：包含声明、统计、逐条证据与改法', () => {
  const r = E.analyze(SAMPLE);
  const rep = E.formatReport(r);
  assert.match(rep, /提示词对撞台/);
  assert.match(rep, /不评判提示词好坏/);
  assert.match(rep, /对撞 8 处 · 重复 1 组 · 待填 1 处/);
  assert.match(rep, /第 1 行：/);
  assert.match(rep, /怎么改：/);
  assert.match(rep, /只核对字面/);
  assert.match(E.formatReport({ ok: false, error: '空' }), /没有检查/);
});

test('回执：无发现时也明确说明「没对撞不等于提示词好」', () => {
  const rep = E.formatReport(E.analyze('用中文回答。'));
  assert.match(rep, /这次没发现字面对撞、重复或待填项/);
  assert.match(rep, /没有对撞不等于提示词一定好/);
});

test('输入不被修改：引擎不返回改写后的提示词', () => {
  const r = E.analyze('只输出 JSON。\n用表格回答。');
  assert.equal('text' in r, false);
  assert.equal('fixed' in r, false);
});

test('不联网、不调用模型：源码里没有网络/模型调用', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, 'engine.js'), 'utf8');
  assert.equal(/\bfetch\s*\(|XMLHttpRequest|WebSocket|require\(['"](?:http|https|net)/.test(src), false);
  assert.equal(/\bapi[_-]?key\b|Authorization\s*:/i.test(src), false);
});

test('内部工具：normalizeRule 与 jaccard 基本性质', () => {
  const n = E._internal.normalizeRule('请务必用中文回答！！');
  assert.equal(n, '用中文回答');
  assert.equal(E._internal.jaccard('abcd', 'abcd'), 1);
  assert.equal(E._internal.jaccard('abcd', 'wxyz'), 0);
  assert.equal(E._internal.isPlaceholderInner('重点'), false);
  assert.equal(E._internal.isPlaceholderInner('你的学科'), true);
});

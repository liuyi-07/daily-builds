const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('./engine.js');

const TRANSCRIPT = [
  '[00:00:08] 林岚：周三产品评审前，我们把发布清单和用户访谈两件事对齐。',
  '[00:00:24] 周屿：我周三下班前把发布清单发到群里，这个我来负责。',
  '[00:00:41] 林岚：好。访谈记录谁整理？周四下午评审要用。',
  '[00:00:55] 陈默：我这周事情有点多，访谈记录还没定谁来做。',
  '[00:01:10] 林岚：那先记一笔，访谈记录要整理成两页纸，周四下午评审前发我。',
  '[00:01:27] 陈默：我下周一上午可以把问卷草稿先发出来，大家看看要不要发。',
  '[00:01:44] 周屿：好。周五下班前我会把最终版放到共享盘。',
  '[00:02:01] 林岚：会议室我来订，明天发日历邀请。',
  '[00:02:17] 周屿：如果没有别的，今天就到这里。'
].join('\n');

const HEADER = '| 待办 | 负责人 | 截止 | 类型 | 时间戳 | 原话证据 |';
const SEP = '| --- | --- | --- | --- | --- | --- |';

function md(...rows) {
  return [HEADER, SEP, ...rows].join('\n');
}

function row({
  todo = '把发布清单发到项目群',
  owner = '周屿',
  deadline = '周三下班前',
  type = '承诺',
  timestamp = '00:00:24',
  quote = '我周三下班前把发布清单发到群里，这个我来负责。'
} = {}) {
  return `| ${todo} | ${owner} | ${deadline} | ${type} | ${timestamp} | ${quote} |`;
}

function one(rowText, transcript = TRANSCRIPT) {
  const result = E.verifyTable(md(rowText), transcript);
  assert.equal(result.ok, true, 'table should parse');
  assert.equal(result.items.length, 1);
  return result.items[0];
}

function checkText(item, field) {
  return item.checks.filter(c => c.field === field).map(c => c.text).join(' ');
}

test('parseTable: reads a fenced Markdown table with the six columns', () => {
  const parsed = E.parseTable('这是 AI 的回复：\n\n```markdown\n' + md(row()) + '\n```\n');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].todo, '把发布清单发到项目群');
  assert.equal(parsed.rows[0].owner, '周屿');
  assert.equal(parsed.rows[0].deadline, '周三下班前');
  assert.equal(parsed.rows[0].type, '承诺');
  assert.equal(parsed.rows[0].timestamp, '00:00:24');
  assert.equal(parsed.rows[0].quote, '我周三下班前把发布清单发到群里，这个我来负责。');
  assert.equal(parsed.rows[0].lineNo, 6);
});

test('parseTable: accepts reordered aliases and missing optional columns', () => {
  const text = [
    '| 原话 | 任务 | 责任人 | 期限 | 类别 | 时间 |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
    '| 我来订会议室。 | 订会议室 | 林岚 | 明天 | 承诺 | 00:02:01 |'
  ].join('\n');
  const parsed = E.parseTable(text);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows.length, 1);
  assert.deepEqual(
    { todo: parsed.rows[0].todo, owner: parsed.rows[0].owner, deadline: parsed.rows[0].deadline, type: parsed.rows[0].type, timestamp: parsed.rows[0].timestamp, quote: parsed.rows[0].quote },
    { todo: '订会议室', owner: '林岚', deadline: '明天', type: '承诺', timestamp: '00:02:01', quote: '我来订会议室。' }
  );

  const minimal = E.parseTable('| 待办 | 原话 |\n|---|---|\n| 回电客户 | 我下午回电客户。 |');
  assert.equal(minimal.rows.length, 1);
  assert.equal(minimal.rows[0].owner, '');
  assert.equal(minimal.rows[0].type, '');
});

test('parseTable: strips cell wrappers and keeps pipes inside the quote', () => {
  const text = [
    HEADER, SEP,
    '| **发布清单** | `周屿` | 周三前 | **承诺** | 00:00:24 | “我周三下班前把发布清单发到群里，这个我来负责。” |',
    '| 对齐口径 | 周屿 | 周三前 | 承诺 | 00:00:24 | 他说下午先对齐\\|再发清单 |',
    '| 发最终版 | 周屿 | 周五前 | 承诺 | 00:01:44 | 最终版放共享盘 | 抄送全员 |'
  ].join('\n');
  const parsed = E.parseTable(text);
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[0].todo, '发布清单');
  assert.equal(parsed.rows[0].owner, '周屿');
  assert.equal(parsed.rows[0].type, '承诺');
  assert.equal(parsed.rows[0].quote, '我周三下班前把发布清单发到群里，这个我来负责。');
  assert.equal(parsed.rows[1].quote, '他说下午先对齐|再发清单');
  assert.equal(parsed.rows[2].quote, '最终版放共享盘 | 抄送全员');
});

test('parseTable: ignores other tables, understands bold timestamp formatting and skips blank rows', () => {
  const text = [
    '| 议题 | 结论 |', '|---|---|', '| 发布 | 已对齐 |', '',
    '**待办表**', HEADER, SEP,
    '|   |   |   |   |   |   |',
    row()
  ].join('\n');
  const parsed = E.parseTable(text);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows.length, 1);
  assert.equal(E.cleanQuoteCell('**「原话」**'), '原话');
});

test('parseTable: explains what is missing when there is no usable table', () => {
  const parsed = E.parseTable('1. 周屿周三发发布清单\n2. 林岚订会议室');
  assert.equal(parsed.rows.length, 0);
  assert.equal(parsed.errors.length, 1);
  assert.match(parsed.errors[0], /表头.*「待办」.*「原话证据」/);
});

test('verifyTable: refuses empty transcript or empty table clearly', () => {
  const noTranscript = E.verifyTable(md(row()), '   ');
  assert.equal(noTranscript.ok, false);
  assert.match(noTranscript.errors[0], /还没有粘贴会议转写稿/);
  const noTable = E.verifyTable('', TRANSCRIPT);
  assert.equal(noTable.ok, false);
  assert.match(noTable.errors[0], /没找到能读的待办表/);
});

test('verify: a fully anchored commitment with all fields is ready — never a truth verdict', () => {
  const result = E.verifyTable(md(row()), TRANSCRIPT);
  assert.equal(result.ok, true);
  assert.deepEqual(result.counts, { total: 1, ready: 1, review: 0, blocked: 0 });
  const item = result.items[0];
  assert.equal(item.status, 'ready');
  assert.equal(E.STATUS.ready.label, '可进入确认');
  assert.ok(item.checks.every(c => c.level === 'ok'));
  assert.match(checkText(item, 'evidence'), /找到 1 处/);
  assert.match(checkText(item, 'time'), /一致（00:00:24）/);
  assert.match(checkText(item, 'type'), /仍要由本人确认/);
  assert.equal(E.STATUS.ready.label.includes('已确认'), false);
});

test('verify: missing evidence or an altered / fabricated quote is blocked', () => {
  const missing = one(row({ quote: '' }));
  assert.equal(missing.status, 'blocked');
  assert.match(checkText(missing, 'evidence'), /没给原话证据/);

  const altered = one(row({ quote: '林岚负责预订下周的会议室。' }));
  assert.equal(altered.status, 'blocked');
  assert.match(checkText(altered, 'evidence'), /找不到/);
});

test('verify: whitespace, newlines and a missing trailing full stop do not block a real substring', () => {
  const transcript = '[00:00:10] 甲：我明天把报告\n  发给大家。';
  const a = one(row({ owner: '甲', deadline: '明天', timestamp: '00:00:10', quote: '我明天把报告发给大家' }), transcript);
  assert.equal(a.status, 'ready');
  const b = one(row({ owner: '甲', deadline: '明天', timestamp: '00:00:10', quote: '我明天把报告 发给大家。' }), transcript);
  assert.equal(b.status, 'ready');
});

test('verify: changed characters are not repaired into a match', () => {
  const transcript = '[00:00:10] 甲：我来负责把报告发出去。';
  const item = one(row({ owner: '甲', deadline: '明天', timestamp: '00:00:10', quote: '我负责把报告发出去。' }), transcript);
  assert.equal(item.status, 'blocked');
  assert.match(checkText(item, 'evidence'), /找不到/);
});

test('verify: ellipsis in a quote that does not match gets a specific repair message', () => {
  const item = one(row({ quote: '我周三下班前把发布清单……这个我来负责。' }));
  assert.equal(item.status, 'blocked');
  assert.match(checkText(item, 'evidence'), /省略号/);
});

test('verify: a very short quote is review, not a confident match', () => {
  const transcript = '[00:00:10] 甲：好，我来做。\n[00:00:20] 乙：好，我来做。';
  const item = one(row({ owner: '甲', deadline: '明天', timestamp: '00:00:10', quote: '我来做' }), transcript);
  assert.equal(item.status, 'review');
  assert.match(checkText(item, 'evidence'), /太短/);
});

test('verify: missing or vague owners and deadlines become review gaps', () => {
  const noOwner = one(row({ owner: '未提及' }));
  assert.equal(noOwner.status, 'review');
  assert.match(checkText(noOwner, 'owner'), /未提及/);

  const vagueOwner = one(row({ owner: '大家' }));
  assert.equal(vagueOwner.status, 'review');
  assert.match(checkText(vagueOwner, 'owner'), /不是具体一个人/);

  const noDeadline = one(row({ deadline: '未提及' }));
  assert.equal(noDeadline.status, 'review');
  assert.match(checkText(noDeadline, 'deadline'), /截止未提及/);

  const vagueDeadline = one(row({ deadline: '尽快' }));
  assert.equal(vagueDeadline.status, 'review');
  assert.match(checkText(vagueDeadline, 'deadline'), /还不是能落到日历上的时间/);
});

test('verify: proposal, question and uncertain type are gaps', () => {
  for (const type of ['提议', '询问', '待定']) {
    const item = one(row({ type }));
    assert.equal(item.status, 'review');
    assert.match(checkText(item, 'type'), /还不能当成已确认的待办/);
  }
  const missing = one(row({ type: '未提及' }));
  assert.equal(missing.status, 'review');
  assert.match(checkText(missing, 'type'), /没标类型/);
  const weird = one(row({ type: '一般事项' }));
  assert.equal(weird.status, 'review');
  assert.match(checkText(weird, 'type'), /不在 承诺/);
});

test('verify: a timestamp that is absent from the transcript is blocked', () => {
  const item = one(row({ timestamp: '00:03:19' }));
  assert.equal(item.status, 'blocked');
  assert.match(checkText(item, 'time'), /没有时间戳 00:03:19/);
});

test('verify: a timestamp pointing to a different line is blocked and names the real line', () => {
  const item = one(row({ timestamp: '00:00:24' }), TRANSCRIPT);
  assert.equal(item.status, 'ready');

  const movedQuote = '我下周一上午可以把问卷草稿先发出来，大家看看要不要发。';
  const wrong = one(row({ todo: '发问卷草稿', owner: '陈默', deadline: '下周一上午', type: '提议', timestamp: '00:01:44', quote: movedQuote }));
  assert.equal(wrong.status, 'blocked');
  assert.match(checkText(wrong, 'time'), /待办标的是 00:01:44/);
  assert.match(checkText(wrong, 'time'), /原话实际出现在 00:01:27/);
});

test('verify: a clear quote on a timestamped transcript still needs its timestamp', () => {
  const item = one(row({ todo: '发送日历邀请', owner: '林岚', deadline: '明天', timestamp: '未提及', quote: '明天发日历邀请。' }));
  assert.equal(item.status, 'review');
  assert.match(checkText(item, 'time'), /原稿有时间戳，但这条没标/);
  assert.match(checkText(item, 'time'), /原话在 00:02:01/);
  assert.match(checkText(item, 'evidence'), /找到 1 处/);
});

test('verify: on a plain transcript a unique quote needs no timestamp', () => {
  const plain = '林岚：周屿，你负责把发布清单在周三前发到群里。\n周屿：好，我周三前发。';
  const item = one(row({ timestamp: '未提及', quote: '你负责把发布清单在周三前发到群里。' }), plain);
  assert.equal(item.status, 'ready');
  assert.match(checkText(item, 'time'), /没有行首时间戳.*只出现 1 处/);
});

test('verify: repeated quotes need a timestamp, and a right one disambiguates', () => {
  const repeated = [
    '[00:00:10] 甲：我来订会议室。',
    '[00:00:20] 乙：我来订会议室。',
    '[00:00:30] 甲：别的先不定。'
  ].join('\n');
  const noTs = one(row({ timestamp: '未提及', quote: '我来订会议室。' }), repeated);
  assert.equal(noTs.status, 'review');
  assert.match(checkText(noTs, 'time'), /出现 2 次.*00:00:10、00:00:20/);

  const right = one(row({ timestamp: '00:00:20', quote: '我来订会议室。' }), repeated);
  assert.equal(right.status, 'ready');
  const wrong = one(row({ timestamp: '00:00:30', quote: '我来订会议室。' }), repeated);
  assert.equal(wrong.status, 'blocked');
  assert.match(checkText(wrong, 'time'), /实际出现在 00:00:10、00:00:20/);
});

test('verify: bracket, m:ss, decimal and bold line-start timestamps are understood', () => {
  const short = '[01:05] 甲：我周三前把报告发你。';
  assert.equal(one(row({ owner: '甲', deadline: '周三前', timestamp: '01:05', quote: '我周三前把报告发你。' }), short).status, 'ready');

  const millis = '00:00:10.500 甲：我会在周五前回电。';
  assert.equal(one(row({ owner: '甲', deadline: '周五前', timestamp: '00:00:10', quote: '我会在周五前回电。' }), millis).status, 'ready');

  const bold = '**00:00:10** 甲：我会在周五前回电。';
  assert.equal(one(row({ owner: '甲', deadline: '周五前', timestamp: '[00:00:10]', quote: '我会在周五前回电。' }), bold).status, 'ready');
});

test('verify: an unreadable timestamp string is blocked rather than ignored', () => {
  const item = one(row({ timestamp: '第 3 段' }));
  assert.equal(item.status, 'blocked');
  assert.match(checkText(item, 'time'), /读不懂/);
});

test('verifyRows: identical rows are marked as likely duplicates and become review', () => {
  const result = E.verifyTable(md(row(), row()), TRANSCRIPT);
  assert.equal(result.items.length, 2);
  assert.equal(result.counts.review, 2);
  for (const item of result.items) {
    assert.match(item.checks.map(c => c.text).join(' '), /疑似重复/);
  }
});

test('verifyTable: counts all three states and reports timestamp presence', () => {
  const text = md(
    row(),
    row({ todo: '把访谈记录整理成两页纸', owner: '未提及', deadline: '周四下午评审前', type: '待定', timestamp: '00:01:10', quote: '访谈记录要整理成两页纸，周四下午评审前发我。' }),
    row({ todo: '预订下周会议室', owner: '林岚', deadline: '明天', quote: '林岚负责预订下周的会议室。' })
  );
  const result = E.verifyTable(text, TRANSCRIPT);
  assert.equal(result.ok, true);
  assert.equal(result.hasTimestamps, true);
  assert.deepEqual(result.counts, { total: 3, ready: 1, review: 1, blocked: 1 });
  assert.deepEqual(result.items.map(i => i.status), ['ready', 'review', 'blocked']);
});

test('verifyTable: header-only table is valid but empty', () => {
  const result = E.verifyTable(HEADER + '\n' + SEP, TRANSCRIPT);
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 0);
  assert.deepEqual(result.counts, { total: 0, ready: 0, review: 0, blocked: 0 });
});

test('buildExtractionPrompt: includes the six columns, anti-inference rules and the whole transcript', () => {
  const prompt = E.buildExtractionPrompt(TRANSCRIPT);
  assert.match(prompt, /\| 待办 \| 负责人 \| 截止 \| 类型 \| 时间戳 \| 原话证据 \|/);
  assert.match(prompt, /负责人.*未提及.*不能猜/);
  assert.match(prompt, /不能按今天补日期/);
  assert.match(prompt, /不要把提议写成承诺/);
  assert.match(prompt, /不要用省略号/);
  assert.match(prompt, /不要额外造待办/);
  assert.match(prompt, /<<<转写稿开始>>>\n\[00:00:08\][\s\S]*\n\[00:02:17\]/);
  assert.ok(prompt.endsWith('<<<转写稿结束>>>'));
  assert.match(E.buildExtractionPrompt(''), /在这里粘贴会议转写稿/);
});

test('buildReceiptMarkdown: keeps the caveat and groups every status', () => {
  const result = E.verifyTable(md(
    row(),
    row({ todo: '发问卷草稿', owner: '陈默', deadline: '下周一上午', type: '提议', timestamp: '00:01:27', quote: '我下周一上午可以把问卷草稿先发出来，大家看看要不要发。' }),
    row({ todo: '订会议室', owner: '林岚', deadline: '明天', quote: '林岚负责预订下周的会议室。' })
  ), TRANSCRIPT);
  const receipt = E.buildReceiptMarkdown(result);
  assert.match(receipt, /^# 会议待办核验单/);
  assert.match(receipt, /> 只核对了字面证据和字段完整度/);
  assert.match(receipt, /## 可进入确认（1）/);
  assert.match(receipt, /## 还差信息（1）/);
  assert.match(receipt, /## 证据未对上（1）/);
  assert.match(receipt, /- \[ \] \*\*把发布清单发到项目群\*\*/);
  assert.match(receipt, /原话（00:00:24）：“我周三下班前把发布清单发到群里/);
  assert.match(receipt, /类型是「提议」/);
  assert.match(receipt, /不到|找不到/);
  assert.ok(receipt.endsWith('\n'));
});

test('buildReceiptMarkdown: an empty result does not pretend there were no actions', () => {
  const receipt = E.buildReceiptMarkdown(E.verifyTable(HEADER + '\n' + SEP, TRANSCRIPT));
  assert.match(receipt, /没有读到待办行/);
  assert.match(receipt, /仍建议回听/);
});

'use strict';
/*
 * engine.test.cjs — 表格预检台核心逻辑的单元测试（零依赖，node --test engine.test.cjs）
 * 覆盖：分隔符识别、引号/换行解析、类型推断、缺失/占位/空格/常量/混合/编码/前导零/日期混用、
 *       行宽不齐、重复表头、空表头/重名、截断上限、确认单的生成与转义、示例表回归。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('./engine.js');

function profile(text, opts) { return E.profileTable(text, opts || {}); }
function col(p, name) { return p.columns.find((c) => c.name === name); }
function codes(c) { return c.flags.map((f) => f.code); }

test('parseDelimited：引号、转义引号、引号内换行与 CRLF', () => {
  const rows = E.parseDelimited('name,note\r\n"张三, 销售","他说 ""你好"""\r\n"多\n行",x\r\n', ',');
  assert.deepEqual(rows, [
    ['name', 'note'],
    ['张三, 销售', '他说 "你好"'],
    ['多\n行', 'x']
  ]);
});

test('parseDelimited：行尾空字段与空输入', () => {
  assert.deepEqual(E.parseDelimited('a,b,\n', ','), [['a', 'b', '']]);
  assert.deepEqual(E.parseDelimited('a,b,', ','), [['a', 'b', '']]);
  assert.deepEqual(E.parseDelimited('', ','), []);
  assert.deepEqual(E.parseDelimited('a\tb\n1\t2', '\t'), [['a', 'b'], ['1', '2']]);
});

test('detectDelimiter：四种分隔符，值里的逗号不抢戏', () => {
  assert.equal(E.detectDelimiter('a\tb\n1, 2\t3\n4\t5\n'), '\t');
  assert.equal(E.detectDelimiter('a,b,c\n1,2,3\n4,5,6\n'), ',');
  assert.equal(E.detectDelimiter('a;b;c\n1;2;3\n4;5;6\n'), ';');
  assert.equal(E.detectDelimiter('a|b|c\n1|2|3\n4|5|6\n'), '|');
  assert.equal(E.detectDelimiter('only one column\nvalue\nvalue 2\n'), '\t');
});

test('classifyValue：数字、日期、时间、布尔、文本', () => {
  assert.equal(E.classifyValue('12'), 'int');
  assert.equal(E.classifyValue('-3'), 'int');
  assert.equal(E.classifyValue('12.50'), 'dec');
  assert.equal(E.classifyValue('.5'), 'dec');
  assert.equal(E.classifyValue('2026-03-02'), 'date');
  assert.equal(E.classifyValue('2026/3/2'), 'date');
  assert.equal(E.classifyValue('2026.3.2'), 'date');
  assert.equal(E.classifyValue('2026年3月2日'), 'date');
  assert.equal(E.classifyValue('2026-03-02 09:30'), 'datetime');
  assert.equal(E.classifyValue('2026-03-02T09:30:15'), 'datetime');
  assert.equal(E.classifyValue('是'), 'bool');
  assert.equal(E.classifyValue('FALSE'), 'bool');
  assert.equal(E.classifyValue('2026-02-30'), 'text');
  assert.equal(E.classifyValue('2026-13-01'), 'text');
  assert.equal(E.classifyValue('0012'), 'int');
  assert.equal(E.classifyValue('12kg'), 'text');
});

test('类型推断：整数、小数（整数+小数）、日期（日期+时间）、布尔、文本', () => {
  const p = profile('name,amount,when,active\n张三,12.5,2026-01-02,是\n李四,7,2026/1/3 8:05,否\n');
  assert.equal(p.ok, true);
  assert.equal(col(p, 'name').type, 'text');
  assert.equal(col(p, 'amount').type, 'dec');
  assert.equal(col(p, 'amount').min, 7);
  assert.equal(col(p, 'amount').max, 12.5);
  assert.equal(col(p, 'amount').mean, 9.75);
  assert.equal(col(p, 'when').type, 'date');
  assert.equal(col(p, 'when').dateMin, '2026-01-02');
  assert.equal(col(p, 'when').datePatterns.length, 2);
  assert.ok(col(p, 'when').datePatterns.some((x) => x.pattern === 'YYYY/M/D HH:mm'));
  assert.equal(col(p, 'active').type, 'bool');
  assert.deepEqual(codes(col(p, 'active')), ['binary']);
});

test('数值统计按出现次数加权（不是按去重后的取值平均）', () => {
  const p = profile(E.SAMPLES.table, { header: true });
  const qty = col(p, '数量');
  assert.equal(qty.mean, 1.67); // 20 / 12
  const amount = col(p, '金额');
  assert.equal(amount.min, 0);
  assert.equal(amount.max, 356);
  assert.equal(amount.mean, 116.61);
});

test('前导零编号：按文本处理并标记，不参与数值统计', () => {
  const p = profile('code,amount\n001,5\n002,6\n');
  const code = col(p, 'code');
  assert.equal(code.type, 'text');
  assert.equal(code.leadingZero, true);
  assert.equal(code.leadingZeroCount, 2);
  assert.deepEqual(code.leadingZeroExamples, ['001', '002']);
  assert.equal(code.mean, null);
  assert.equal(code.min, null);
  assert.ok(codes(code).includes('leading-zero'));
  assert.equal(col(p, 'amount').type, 'int');
});

test('空白、占位值、前后空格：各算各的', () => {
  const p = profile('a,b\n 1 ,x\n ,N/A\n,y\n');
  const a = col(p, 'a');
  assert.equal(a.type, 'int');
  assert.equal(a.missing, 2);
  assert.equal(a.missingPct, 66.7);
  assert.equal(a.whitespaceCount, 1);
  assert.equal(a.mean, 1);
  assert.deepEqual(a.top, [{ value: '1', count: 1 }]);
  assert.ok(codes(a).includes('missing'));
  assert.ok(codes(a).includes('space'));

  const b = col(p, 'b');
  assert.equal(b.missing, 0);
  assert.equal(b.type, 'mixed'); // x / N/A 是文本，y 是布尔
  assert.deepEqual(b.placeholderTokens, [{ value: 'N/A', count: 1 }]);
  assert.ok(codes(b).includes('placeholder'));
  assert.ok(codes(b).includes('mixed'));
  assert.ok(!codes(b).includes('missing'));
});

test('占位值大小写合并统计，缺失只算空白', () => {
  const p = profile('x,y\nN/A,1\nn/a,2\n ,3\nNULL,4\n');
  const c = col(p, 'x');
  assert.equal(c.missing, 1);
  assert.equal(c.type, 'text');
  assert.deepEqual(c.placeholderTokens, [{ value: 'N/A', count: 2 }, { value: 'NULL', count: 1 }]);
});

test('全空列与只有表头', () => {
  const p = profile('a,b\n1,\n2,\n');
  const b = col(p, 'b');
  assert.equal(b.type, 'empty');
  assert.equal(b.typeLabel, '空列');
  assert.equal(b.missing, 2);
  assert.equal(b.missingPct, 100);
  assert.equal(b.distinct, 0);
  assert.deepEqual(codes(b), ['all-empty']);

  const onlyHeader = profile('a,b\n');
  assert.equal(onlyHeader.ok, true);
  assert.equal(onlyHeader.meta.rows, 0);
  assert.equal(onlyHeader.meta.columns, 2);
  assert.ok(onlyHeader.meta.warnings.some((w) => w.includes('只有表头')));
  const sheet = E.buildSheet(onlyHeader, { meanings: ['', ''] });
  assert.ok(sheet.includes('0 行数据 × 2 列'));
  assert.ok(!/NaN|undefined|Infinity/.test(sheet));
});

test('常量列与 binary 编码标记', () => {
  const p = profile('code,status\nA,1\nA,1\nA,0\n');
  const code = col(p, 'code');
  assert.equal(code.distinct, 1);
  assert.ok(codes(code).includes('constant'));
  const status = col(p, 'status');
  assert.equal(status.type, 'int');
  assert.deepEqual(status.top, [{ value: '1', count: 2 }, { value: '0', count: 1 }]);
  assert.ok(codes(status).includes('binary'));
  const qs = E.buildQuestions(p);
  assert.ok(qs.some((q) => q.includes('各自代表什么')));
  assert.ok(qs.some((q) => q.includes('同一个值')));
});

test('混合列：给出类型计数与异类示例', () => {
  const p = profile('v\n1\n2\n未知\n未知\n');
  const v = col(p, 'v');
  assert.equal(v.type, 'mixed');
  assert.deepEqual(v.kindCounts.map((k) => [k.kind, k.count]), [['int', 2], ['text', 2]]);
  const flag = v.flags.find((f) => f.code === 'mixed');
  assert.ok(flag.text.includes('整数×2'));
  assert.ok(flag.text.includes('文本×2'));
  assert.ok(flag.text.includes('未知'));
});

test('日期写法混用与合法日期校验', () => {
  const p = profile('d\n2026-03-02\n2026/3/2\n2026-03-04\n\nstill-not-a-date\n');
  const d = col(p, 'd');
  assert.equal(d.type, 'mixed'); // 有非日期文本
  assert.equal(d.datePatterns.length, 2);
  const p2 = profile('d\n2026-03-02\n2026/3/2\n2026-03-04\n');
  const d2 = col(p2, 'd');
  assert.equal(d2.datePatterns.length, 2);
  assert.ok(codes(d2).includes('date-mixed'));
  assert.equal(d2.dateMin, '2026-03-02');
  assert.equal(d2.dateMax, '2026-03-04');
  assert.equal(d2.missing, 0);
});

test('只有 1 列时提示核对分隔符', () => {
  const p = profile('单列\nA\nB\n');
  assert.equal(p.meta.columns, 1);
  assert.ok(p.meta.warnings.some((w) => w.includes('只解析出 1 列')));
  assert.equal(p.columns[0].name, '单列');
});

test('空表头命名与重名后缀', () => {
  const p = profile('a,,a\n1,2,3\n');
  assert.deepEqual(p.columns.map((c) => c.name), ['a', '列2', 'a_2']);
  assert.ok(p.meta.warnings.some((w) => w.includes('空的')));
  assert.ok(p.meta.warnings.some((w) => w.includes('重名') && w.includes('a')));
});

test('header:false 时用列N命名，第一行也算数据', () => {
  const p = profile('1,2\n3,4\n', { header: false });
  assert.equal(p.meta.header, false);
  assert.equal(p.meta.rows, 2);
  assert.deepEqual(p.columns.map((c) => c.name), ['列1', '列2']);
  assert.equal(p.columns[0].type, 'int');
  assert.equal(p.columns[0].mean, 2);
  const p2 = profile('x,y\n1,2\n', { header: false });
  assert.equal(p2.columns[0].type, 'mixed');
});

test('换表头写法时列数对齐：表头短于常见数据宽度', () => {
  const p = profile('a,b\n1,2,3\n4,5,6\n');
  assert.equal(p.meta.columns, 3);
  assert.deepEqual(p.columns.map((c) => c.name), ['a', 'b', '列3']);
  assert.ok(p.meta.warnings.some((w) => w.includes('表头只有 2 格')));
  assert.equal(p.meta.rows, 2);
});

test('行宽不齐：告警并给出缺失/多的列处理', () => {
  const p = profile('a,b,c\n1,2,3\n4,5\n6,7,8,9\n');
  assert.equal(p.meta.columns, 3);
  assert.ok(p.meta.warnings.some((w) => w.includes('有 2 行') && w.includes('3 格')));
  assert.equal(col(p, 'c').missing, 1); // 4,5 那一行补空白
});

test('重复贴入的表头行：给出告警', () => {
  const p = profile('a,b\n1,2\na,b\n3,4\n');
  assert.equal(p.meta.rows, 3);
  assert.ok(p.meta.warnings.some((w) => w.includes('有 1 行和表头文字一模一样')));
});

test('空行跳过、BOM 去掉', () => {
  const p = profile('\uFEFFa,b\n\n1,2\n\n\n3,4\n');
  assert.deepEqual(p.columns.map((c) => c.name), ['a', 'b']);
  assert.equal(p.meta.rows, 2);
  assert.ok(p.meta.warnings.some((w) => w.includes('跳过 3 个空行')));
});

test('空输入/纯空白/非字符串：返回可读错误', () => {
  assert.equal(profile('').ok, false);
  assert.equal(profile('   \n\t\n').ok, false);
  assert.equal(profile(null).ok, false);
  assert.equal(profile(123).ok, false);
  assert.ok(profile('').error.includes('先贴入表格文字'));
});

test('CSV 引号字段走完整流程（值内的换行折叠成一行）', () => {
  const p = profile('name,note\n"张三, 销售","第一行\n第二行"\n');
  assert.equal(p.meta.columns, 2);
  assert.equal(p.meta.rows, 1);
  assert.deepEqual(col(p, 'name').top, [{ value: '张三, 销售', count: 1 }]);
  const sheet = E.buildSheet(p, { meanings: ['姓名', '备注'] });
  assert.ok(sheet.includes('张三, 销售'));
  assert.ok(!sheet.split('\n').some((line) => line.startsWith('第二行')));
});

test('上限：最多体检 5000 行并告警', () => {
  const rows = ['a,b'];
  for (let i = 0; i < 5005; i++) rows.push(i + ',' + (i % 3));
  const p = profile(rows.join('\n'));
  assert.equal(p.meta.rows, 5000);
  assert.equal(p.meta.truncatedRows, true);
  assert.equal(p.meta.dataRowsRead, 5005);
  assert.ok(p.meta.warnings.some((w) => w.includes('5,000 行') && w.includes('5005 行')));
  assert.equal(col(p, 'a').mean, 2499.5);
});

test('上限：最多体检 80 列并告警', () => {
  const header = Array.from({ length: 85 }, (_, i) => 'c' + (i + 1));
  const data = Array.from({ length: 85 }, (_, i) => String(i + 1));
  const p = profile(header.join(',') + '\n' + data.join(','));
  assert.equal(p.meta.columns, 80);
  assert.equal(p.meta.truncatedCols, true);
  assert.equal(p.columns.length, 80);
  assert.ok(p.meta.warnings.some((w) => w.includes('前 80 列') && w.includes('85 列')));
});

test('上限：超过 20 万字符时截断并告警', () => {
  let text = 'a,b\n';
  while (text.length < 200050) text += '1,2\n';
  const p = profile(text);
  assert.equal(p.ok, true);
  assert.equal(p.meta.truncatedChars, true);
  assert.ok(p.meta.warnings.some((w) => w.includes('200,000')));
  assert.equal(p.meta.rows, 5000);
});

test('示例表：规模、类型、告警列与问题条数符合预期', () => {
  const p = profile(E.SAMPLES.table, { header: true });
  assert.equal(p.meta.delimiter, '\t');
  assert.equal(p.meta.rows, 12);
  assert.equal(p.meta.columns, 7);
  assert.equal(p.meta.blankCells, 6);
  assert.equal(p.meta.blankPct, 7.1);
  assert.equal(p.meta.warnings.length, 0);
  assert.deepEqual(p.columns.map((c) => c.name), ['订单号', '下单日期', '渠道', '状态', '数量', '金额', '备注']);
  assert.deepEqual(p.columns.map((c) => c.type), ['text', 'date', 'text', 'int', 'int', 'dec', 'text']);
  assert.deepEqual(p.columns.map((c) => c.flags.map((f) => f.code)), [
    ['leading-zero'], ['date-mixed'], ['placeholder'], ['binary'], [], [], ['placeholder', 'missing']
  ]);
  assert.equal(p.meta.typeCounts.map((t) => t.label + t.count).join(','), '文本3,整数2,小数1,日期1');
  const qs = E.buildQuestions(p);
  assert.equal(qs.length, 8);
  assert.ok(qs.some((q) => q.includes('日期有 2 种写法')));
  assert.ok(qs.some((q) => q.includes('前导零的编号')));
  const sheet = E.buildSheet(p, {});
  const section3 = sheet.slice(sheet.indexOf('三、'), sheet.indexOf('四、'));
  const numbered = section3.split('\n').filter((l) => /^\d+\. /.test(l));
  assert.equal(numbered.length, 8);
});

test('buildSheet：无含义/无目标时写清「未填、未写」，不编造', () => {
  const p = profile(E.SAMPLES.table, { header: true });
  const sheet = E.buildSheet(p, {});
  assert.ok(sheet.startsWith('【表格口径确认单 · 先对口径，再分析】'));
  assert.ok(sheet.includes('数据集：（未命名——请先问我这是什么表）'));
  assert.ok(sheet.includes('我的分析目标：（未写——请先问我要回答什么问题，不要自己假定）'));
  assert.equal((sheet.match(/（未填）/g) || []).length, 7);
  assert.ok(sheet.includes('12 行数据 × 7 列；分隔符：制表符（Tab）'));
  assert.ok(sheet.includes('空白格：6 个（占 7.1%）'));
  assert.ok(sheet.includes('| 1 | 订单号 | 文本（前导零） | 0 | 12 |'));
  assert.ok(!/NaN|undefined|\[object/.test(sheet));
});

test('buildSheet：含义/表名/目标原样写进去，管道符转义', () => {
  const p = profile(E.SAMPLES.table, { header: true });
  const meanings = ['订单编号，只做标识', '下单日期', '销售渠道', '1=有效，0=已退款', '件数', '金额\n单位：元 | 含税', ''];
  const sheet = E.buildSheet(p, { datasetName: '三月订单', goal: '各渠道有效金额？', meanings });
  assert.ok(sheet.includes('数据集：三月订单'));
  assert.ok(sheet.includes('我的分析目标：各渠道有效金额？'));
  assert.ok(sheet.includes('| 4 | 状态 | 整数 | 1（8.3%） | 2 | 范围 0–1；均值 0.73；取值：1×8、0×3 | 1=有效，0=已退款 |'));
  assert.ok(sheet.includes('| 6 | 金额 | 小数 | 0 | 12 | 范围 0–356；均值 116.61 | 金额 单位：元 \\| 含税 |'));
  assert.equal((sheet.match(/（未填）/g) || []).length, 1);
  assert.ok(sheet.includes('| 7 | 备注 | 文本 | 4（33.3%） | 4 | 常见：加急×3、已退款×2、待确认×2、… | （未填） |'));
});

test('buildSheet：口径规矩 5 条与「口径确认」闸门都在', () => {
  const sheet = E.buildSheet(profile('a\n1\n2\n'), { meanings: ['数量'] });
  assert.ok(sheet.includes('四、给 AI 的规矩（请逐条照做）'));
  assert.ok(sheet.includes('1. 不要按列名猜') || sheet.includes('不要按列名猜业务含义'));
  assert.ok(sheet.includes('不要当成 0'));
  assert.ok(sheet.includes('在我回复「口径确认」之前，只输出：① 字段口径复述 ② 待确认问题（带编号）。不要给分析结论'));
  assert.ok(sheet.includes('我回复「口径确认」后，你再开始分析。'));
  const rules = sheet.split('\n').filter((l) => /^[1-5]\. /.test(l) && sheet.indexOf('四、给 AI 的规矩') < sheet.indexOf(l));
  assert.equal(rules.length, 5);
});

test('buildSheet：问题最多 10 条，其余给汇总提示', () => {
  const header = Array.from({ length: 15 }, (_, i) => 'c' + (i + 1));
  const r1 = header.map(() => '01');
  const r2 = header.map(() => '');
  const r3 = header.map(() => 'N/A');
  const p = profile([header, r1, r2, r3].map((r) => r.join('\t')).join('\n'));
  assert.equal(p.meta.columns, 15);
  assert.ok(E.buildQuestions(p).length > 10);
  const sheet = E.buildSheet(p, { meanings: header.map(() => 'x') });
  const section3 = sheet.slice(sheet.indexOf('三、'), sheet.indexOf('四、'));
  const numbered = section3.split('\n').filter((l) => /^\d+\. /.test(l));
  assert.equal(numbered.length, E.MAX_QUESTIONS);
  assert.ok(section3.includes('还有 ' + (E.buildQuestions(p).length - E.MAX_QUESTIONS) + ' 个体检提示没展开'));
});

test('buildSheet：无问题时的说明与空 profile', () => {
  const sheet = E.buildSheet(profile('a\n红\n绿\n蓝\n'), { meanings: ['颜色'] });
  assert.ok(sheet.includes('三、体检里需要我先确认的点'));
  assert.ok(sheet.includes('字面上没发现明显的疑点'));
  assert.equal(E.buildSheet(null, {}), '');
  assert.equal(E.buildSheet({}, { meanings: [] }), '');
  assert.equal(E.buildSheet({ ok: false }, {}), '');
});

test('buildSheet：用户文本里的尖括号/脚本原样保留为文本', () => {
  const p = profile('<b>a</b>,b\n1,2\n');
  const xss = '<img src=x onerror="window.__x=1">';
  const sheet = E.buildSheet(p, { datasetName: xss, goal: '<script>alert(1)</script>', meanings: ['<i>含义</i>'] });
  assert.ok(sheet.includes(xss));
  assert.ok(sheet.includes('<script>alert(1)</script>'));
  assert.ok(sheet.includes('<i>含义</i>'));
  assert.ok(sheet.includes('| 1 | <b>a</b> |'));
});

test('相同输入 → 相同输出（纯函数，无时间戳）', () => {
  const p1 = profile(E.SAMPLES.table, { header: true });
  const p2 = profile(E.SAMPLES.table, { header: true });
  const s1 = E.buildSheet(p1, { datasetName: 'x', goal: 'y', meanings: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] });
  const s2 = E.buildSheet(p2, { datasetName: 'x', goal: 'y', meanings: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] });
  assert.equal(s1, s2);
  assert.ok(!/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(s1));
});

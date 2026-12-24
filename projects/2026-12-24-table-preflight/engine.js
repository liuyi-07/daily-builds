/*
 * engine.js — 表格预检台的核心：解析、体检、确认单。
 * 零依赖、纯函数、不联网：浏览器挂 window.TablePreflight，Node 里 require 使用。
 * 只描述字面事实（类型、空白、去重、常见值），不猜业务含义——含义由用户填，AI 必须先问。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TablePreflight = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_CHARS = 200000;
  var MAX_ROWS = 5000;
  var MAX_COLS = 80;
  var TOP_N = 5;
  var MAX_QUESTIONS = 10;

  // 顺序就是并列时的优先级：Excel 粘贴的 Tab 优先，其次逗号、分号、竖线。
  var DELIMITERS = ['\t', ',', ';', '|'];
  var DELIMITER_LABELS = { ',': '逗号', '\t': '制表符（Tab）', ';': '分号', '|': '竖线' };
  var TYPE_LABELS = { int: '整数', dec: '小数', date: '日期', bool: '布尔', text: '文本', mixed: '混合', empty: '空列' };
  var TYPE_ORDER = ['text', 'int', 'dec', 'date', 'bool', 'mixed', 'empty'];
  var KIND_LABELS = { int: '整数', dec: '小数', date: '日期', datetime: '时间', bool: '布尔', text: '文本' };
  var KIND_ORDER = ['int', 'dec', 'date', 'datetime', 'bool', 'text'];
  var PLACEHOLDER_KEYS = ['n/a', 'na', 'null', 'none', 'nan', '—', '-', '待填', '缺失'];

  function round1(x) { return Math.round(x * 10) / 10; }
  function round2(x) { return Math.round((x + Number.EPSILON) * 100) / 100; }

  function fmtNum(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '—';
    var r = Math.round(n * 1e6) / 1e6;
    return String(r);
  }
  function fmtPct(p) {
    var v = Math.round(p * 10) / 10;
    return v + '%';
  }
  function oneLine(v) {
    return String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function clip(v, n) {
    var s = oneLine(v);
    return s.length > n ? s.slice(0, n) + '…' : s;
  }
  // 放进 Markdown 表格单元格：折叠换行、转义竖线。
  function cell(v) {
    return clip(v, 200).replace(/\|/g, '\\|');
  }

  // ---------- 日期 ----------
  function validYmd(y, m, d) {
    if (y < 1000 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    var dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  function datePatternLabel(sep, withTime) {
    var base = sep === '-' ? 'YYYY-MM-DD' : sep === '/' ? 'YYYY/M/D' : 'YYYY.M.D';
    return withTime ? base + ' HH:mm' : base;
  }

  function dateInfo(v) {
    var m = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(v);
    if (m) {
      var y = +m[1], mo = +m[3], d = +m[4];
      if (validYmd(y, mo, d)) return { kind: 'date', pattern: datePatternLabel(m[2], false), ts: Date.UTC(y, mo - 1, d) };
    }
    m = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(v);
    if (m) {
      var y2 = +m[1], mo2 = +m[2], d2 = +m[3];
      if (validYmd(y2, mo2, d2)) return { kind: 'date', pattern: 'YYYY年M月D日', ts: Date.UTC(y2, mo2 - 1, d2) };
    }
    m = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(v);
    if (m) {
      var y3 = +m[1], mo3 = +m[3], d3 = +m[4], h = +m[5], mi = +m[6], s = m[7] ? +m[7] : 0;
      if (validYmd(y3, mo3, d3) && h <= 23 && mi <= 59 && s <= 59) {
        return { kind: 'datetime', pattern: datePatternLabel(m[2], true), ts: Date.UTC(y3, mo3 - 1, d3, h, mi, s) };
      }
    }
    return null;
  }

  // ---------- 单元格分类（输入已 trim 且非空） ----------
  function classifyValue(v) {
    if (/^[+-]?\d+$/.test(v)) return 'int';
    if (/^[+-]?(?:\d+\.\d*|\.\d+)$/.test(v)) return 'dec';
    var di = dateInfo(v);
    if (di) return di.kind;
    if (/^(?:true|false|yes|no|y|n|t|f|是|否)$/i.test(v)) return 'bool';
    return 'text';
  }

  // ---------- 解析 ----------
  // 简化版 RFC 4180：支持引号字段、"" 转义、引号内换行、CRLF/LF/CR。行尾不补字段，列对齐在后面做。
  function parseDelimited(text, delimiter) {
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var dLen = delimiter.length;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else if (ch === '\r') {
          if (text[i + 1] === '\n') i++;
          field += '\n';
        } else {
          field += ch;
        }
      } else if (ch === '"' && field === '') {
        inQuotes = true;
      } else if (text.substr(i, dLen) === delimiter) {
        row.push(field);
        field = '';
        i += dLen - 1;
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(field);
        field = '';
        rows.push(row);
        row = [];
      } else {
        field += ch;
      }
    }
    if (field !== '' || row.length > 0) {
      row.push(field);
      rows.push(row);
    }
    return rows;
  }

  function delimiterStats(text, delimiter) {
    var sample = text.slice(0, 30000);
    if (text.length > 30000) {
      var lastNl = sample.lastIndexOf('\n');
      if (lastNl > 0) sample = sample.slice(0, lastNl);
    }
    var rows = parseDelimited(sample, delimiter).filter(function (r) {
      return r.some(function (c) { return c.trim() !== ''; });
    }).slice(0, 30);
    if (!rows.length) return { mode: 1, consistency: 0 };
    var freq = new Map();
    rows.forEach(function (r) { freq.set(r.length, (freq.get(r.length) || 0) + 1); });
    var mode = 1, modeCount = 0;
    freq.forEach(function (count, len) {
      if (count > modeCount || (count === modeCount && len > mode)) { mode = len; modeCount = count; }
    });
    return { mode: mode, consistency: modeCount / rows.length };
  }

  function detectDelimiter(text) {
    var best = DELIMITERS[0];
    var bestScore = -1;
    DELIMITERS.forEach(function (d) {
      var st = delimiterStats(text, d);
      var score = (st.mode > 1 ? 1e6 : 0) + st.consistency * 1e4 + Math.min(st.mode, 100);
      if (score > bestScore) { bestScore = score; best = d; }
    });
    return best;
  }

  // ---------- 体检 ----------
  function profileTable(rawText, options) {
    options = options || {};
    var useHeader = options.header !== false;

    if (typeof rawText !== 'string' || rawText.trim() === '') {
      return { ok: false, error: '先贴入表格文字（或点一下「填入示例表格」）。' };
    }

    var text = rawText.replace(/^\uFEFF/, '');
    var warnings = [];
    var truncatedChars = false;
    if (text.length > MAX_CHARS) {
      text = text.slice(0, MAX_CHARS);
      truncatedChars = true;
    }
    var delimiter = detectDelimiter(text);
    var delimiterLabel = DELIMITER_LABELS[delimiter];

    var rows = parseDelimited(text, delimiter);
    var beforeBlank = rows.length;
    rows = rows.filter(function (r) { return r.some(function (c) { return c.trim() !== ''; }); });
    var blankRowsRemoved = beforeBlank - rows.length;
    if (blankRowsRemoved > 0) warnings.push('已跳过 ' + blankRowsRemoved + ' 个空行。');
    if (!rows.length) return { ok: false, error: '没读到有内容的表格行——检查一下是不是只贴了空白。' };
    if (truncatedChars) warnings.push('内容太长，只体检了前 ' + MAX_CHARS.toLocaleString('en-US') + ' 个字符；后面的没读，建议拆表分批。');

    var headerRow = useHeader ? rows[0] : null;
    var bodyAll = useHeader ? rows.slice(1) : rows;

    // 列数：表头优先，但若数据行常见宽度更大（例如 Excel 吃掉了末尾空表头），按常见宽度对齐。
    var widthRaw;
    if (useHeader) {
      var headerLen = headerRow.length;
      var freq = new Map();
      bodyAll.forEach(function (r) { freq.set(r.length, (freq.get(r.length) || 0) + 1); });
      // 并列时：先偏向表头的宽度，再偏向较小的宽度，避免被一行多贴的字段带偏。
      var modeLen = headerLen, modeCount = freq.get(headerLen) || 0;
      freq.forEach(function (count, len) {
        if (count > modeCount || (count === modeCount && len < modeLen)) { modeLen = len; modeCount = count; }
      });
      widthRaw = bodyAll.length ? Math.max(headerLen, modeLen) : headerLen;
      if (bodyAll.length && headerLen < modeLen) {
        warnings.push('表头只有 ' + headerLen + ' 格，数据行常见 ' + modeLen + ' 格，已按 ' + modeLen + ' 列对齐（空的表头会命名为「列N」）。');
      }
    } else {
      widthRaw = bodyAll.reduce(function (mx, r) { return Math.max(mx, r.length); }, 0);
    }
    if (widthRaw < 1) return { ok: false, error: '没读到列——贴入的内容里看不到可用的列。' };
    var width = Math.min(widthRaw, MAX_COLS);
    if (widthRaw > MAX_COLS) warnings.push('只体检了前 ' + MAX_COLS + ' 列（共 ' + widthRaw + ' 列）。');

    var normalizedAll = bodyAll.map(function (r) {
      var out = new Array(width);
      for (var i = 0; i < width; i++) out[i] = i < r.length ? r[i] : '';
      return out;
    });

    if (bodyAll.length) {
      var ragged = 0;
      bodyAll.forEach(function (r) { if (r.length !== widthRaw) ragged++; });
      if (ragged > 0) warnings.push('有 ' + ragged + ' 行的列数不是 ' + widthRaw + ' 格：少的格按空白算，多的格没纳入体检；先看看是不是有没加引号的分隔符。');
    }

    if (useHeader && headerRow && headerRow.some(function (c) { return c.trim() !== ''; })) {
      var normHeader = [];
      for (var hi = 0; hi < width; hi++) normHeader.push(hi < headerRow.length ? headerRow[hi].trim() : '');
      var repeated = 0;
      normalizedAll.forEach(function (r) {
        var same = true, nonEmpty = 0;
        for (var i = 0; i < width; i++) {
          var a = (r[i] || '').trim();
          if (a !== normHeader[i]) { same = false; break; }
          if (a) nonEmpty++;
        }
        if (same && nonEmpty >= 2) repeated++;
      });
      if (repeated > 0) warnings.push('有 ' + repeated + ' 行和表头文字一模一样，像重复贴入的表头，建议删掉这 ' + repeated + ' 行再体检。');
    }

    var truncatedRows = normalizedAll.length > MAX_ROWS;
    var profiled = normalizedAll;
    if (truncatedRows) {
      warnings.push('只体检了前 ' + MAX_ROWS + ' 行数据（当前读到 ' + normalizedAll.length + ' 行；上限 5,000 行），结论只代表前 ' + MAX_ROWS + ' 行。');
      profiled = normalizedAll.slice(0, MAX_ROWS);
    }
    if (profiled.length === 0) warnings.push('只有表头，没有数据行——现在只能看到列名，体检统计都是 0。');
    if (width === 1) warnings.push('只解析出 1 列。如果原表不止一列，看看分隔符（目前支持逗号、Tab、分号、竖线）。');

    // 列名：空表头用 列N，重名加 _2 / _3。
    var names = [];
    var emptyHeaderCount = 0;
    var dupNames = [];
    if (useHeader) {
      var used = new Set();
      for (var c0 = 0; c0 < width; c0++) {
        var base = (c0 < headerRow.length ? headerRow[c0] : '').replace(/\s+/g, ' ').trim();
        if (!base) { base = '列' + (c0 + 1); emptyHeaderCount++; }
        var candidate = base, n = 2;
        while (used.has(candidate)) { candidate = base + '_' + n; n++; }
        if (candidate !== base && dupNames.indexOf(base) === -1) dupNames.push(base);
        used.add(candidate);
        names.push(candidate);
      }
    } else {
      for (var c1 = 0; c1 < width; c1++) names.push('列' + (c1 + 1));
    }
    if (emptyHeaderCount > 0) warnings.push('表头有 ' + emptyHeaderCount + ' 格是空的，已临时命名为「列N」——如果知道列名，请补上或在含义里写清。');
    if (dupNames.length > 0) warnings.push('表头有重名：' + dupNames.map(function (n0) { return '「' + n0 + '」'; }).join('、') + '，已用 _2、_3 后缀区分；确认时请说清指哪一列。');

    // 逐列体检
    var columns = [];
    for (var c = 0; c < width; c++) {
      var rawCol = profiled.map(function (r) { return r[c]; });
      var missing = 0, nonEmpty = 0, whitespace = 0;
      var kinds = { int: 0, dec: 0, date: 0, datetime: 0, bool: 0, text: 0 };
      var freqMap = new Map();
      var samples = [];
      var leadingCount = 0;
      var leadingZeros = [];
      var patternMap = new Map();
      var placeholderMap = new Map();
      for (var ri = 0; ri < rawCol.length; ri++) {
        var raw = rawCol[ri];
        var v = raw.trim();
        if (v === '') { missing++; continue; }
        nonEmpty++;
        if (v !== raw) whitespace++;
        var f = freqMap.get(v);
        if (f) f.count++; else { freqMap.set(v, { value: v, count: 1 }); if (samples.length < 3) samples.push(v); }
        var low = v.toLowerCase();
        if (PLACEHOLDER_KEYS.indexOf(low) !== -1) {
          var ph = placeholderMap.get(low);
          if (ph) ph.count++; else placeholderMap.set(low, { value: v, count: 1 });
        }
        var kind = classifyValue(v);
        kinds[kind]++;
        if (kind === 'date' || kind === 'datetime') {
          var info = dateInfo(v);
          if (info) {
            var pc = patternMap.get(info.pattern);
            if (pc) pc.count++; else patternMap.set(info.pattern, { pattern: info.pattern, count: 1 });
          }
        }
        if (kind === 'int' && /^[+-]?0\d/.test(v)) {
          leadingCount++;
          if (leadingZeros.length < 2) leadingZeros.push(v);
        }
      }

      var present = Object.keys(kinds).filter(function (k) { return kinds[k] > 0; });
      var type;
      if (nonEmpty === 0) type = 'empty';
      else if (present.length === 1) type = present[0] === 'datetime' ? 'date' : present[0];
      else if (present.every(function (k) { return k === 'date' || k === 'datetime'; })) type = 'date';
      else if (present.every(function (k) { return k === 'int' || k === 'dec'; })) type = 'dec';
      else type = 'mixed';

      var leadingZero = type === 'int' && leadingCount > 0;
      if (leadingZero) type = 'text';

      var kindCounts = present.map(function (k) { return { kind: k, label: KIND_LABELS[k], count: kinds[k] }; })
        .sort(function (a, b) { return b.count - a.count || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind); });

      var distinct = freqMap.size;
      var top = Array.from(freqMap.values())
        .sort(function (a, b) { return b.count - a.count || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0); })
        .slice(0, TOP_N);
      var datePatterns = Array.from(patternMap.values())
        .sort(function (a, b) { return b.count - a.count || (a.pattern < b.pattern ? -1 : a.pattern > b.pattern ? 1 : 0); });
      var placeholderTokens = Array.from(placeholderMap.values())
        .sort(function (a, b) { return b.count - a.count || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0); });

      var min = null, max = null, mean = null;
      if (type === 'int' || type === 'dec') {
        var sum = 0, cnt = 0;
        freqMap.forEach(function (item) {
          var x = Number(item.value);
          if (!isFinite(x)) return;
          if (min === null || x < min) min = x;
          if (max === null || x > max) max = x;
          sum += x * item.count; cnt += item.count;
        });
        if (cnt > 0) mean = round2(sum / cnt);
      }

      var dateMin = null, dateMax = null, dateMinTs = Infinity, dateMaxTs = -Infinity;
      if (type === 'date') {
        freqMap.forEach(function (_cnt, val) {
          var inf = dateInfo(val);
          if (!inf) return;
          if (inf.ts < dateMinTs) { dateMinTs = inf.ts; dateMin = val; }
          if (inf.ts > dateMaxTs) { dateMaxTs = inf.ts; dateMax = val; }
        });
      }

      var missingPct = profiled.length ? round1(missing / profiled.length * 100) : 0;
      var flags = [];
      var flagByCode = {};
      function addFlag(code, text) {
        if (flagByCode[code]) return;
        flagByCode[code] = true;
        flags.push({ code: code, text: text });
      }

      if (nonEmpty === 0) {
        addFlag('all-empty', '整列都是空的——先确认这个字段是没采到，还是本来就不存在。');
      }
      if (type === 'mixed') {
        var dominant = kindCounts[0] ? kindCounts[0].kind : 'text';
        var odd = [];
        freqMap.forEach(function (_c, val) {
          if (odd.length >= 2) return;
          if (classifyValue(val) !== dominant) odd.push(val);
        });
        addFlag('mixed', '类型混杂：' + kindCounts.map(function (k) { return k.label + '×' + k.count; }).join('、') +
          (odd.length ? '；异类值例：' + odd.map(function (o) { return '「' + clip(o, 12) + '」'; }).join('、') : '') +
          '——先确认这些值算不算同一列。');
      }
      if (leadingZero) {
        addFlag('leading-zero', '有 ' + leadingCount + ' 个带前导零的编号（例：' + leadingZeros.map(function (z) { return clip(z, 12); }).join('、') +
          '），已按文本处理，别拿去求和。');
      }
      if (datePatterns.length > 1) {
        addFlag('date-mixed', '日期写法不止一种：' + datePatterns.map(function (p) { return p.pattern + '×' + p.count; }).join('、') + '——先确认是不是同一种口径。');
      }
      if ((type === 'int' || type === 'bool') && distinct === 2 && top.length === 2) {
        addFlag('binary', '只有「' + clip(top[0].value, 16) + '」和「' + clip(top[1].value, 16) + '」两个值（' +
          top[0].value + '×' + top[0].count + '、' + top[1].value + '×' + top[1].count + '）——像编码或开关，请说明各自代表什么' +
          (missing > 0 ? '；另有 ' + missing + ' 格空白' : '') + '。');
      }
      if (placeholderTokens.length > 0) {
        addFlag('placeholder', '疑似缺失占位：' + placeholderTokens.map(function (t0) { return clip(t0.value, 12) + '×' + t0.count; }).join('、') +
          '（没有算进缺失）——先确认它们代表什么。');
      }
      if (type !== 'empty' && missing > 0 && missingPct >= 20) {
        addFlag('missing', '缺失 ' + missing + ' 格（' + fmtPct(missingPct) + '）——先确认空白是没填、没发生，还是 0。');
      }
      if (distinct === 1 && nonEmpty >= 2) {
        addFlag('constant', '整列只有「' + clip(top[0].value, 18) + '」一个值（×' + top[0].count + '）——是有效常量，还是被默认值填满了？');
      }
      if (whitespace > 0) {
        addFlag('space', '有 ' + whitespace + ' 格前后带空格，体检已按去掉空格后的值统计。');
      }

      columns.push({
        index: c + 1,
        name: names[c],
        type: type,
        typeLabel: TYPE_LABELS[type],
        missing: missing,
        missingPct: missingPct,
        distinct: distinct,
        top: top,
        samples: samples,
        min: min,
        max: max,
        mean: mean,
        dateMin: dateMin,
        dateMax: dateMax,
        datePatterns: datePatterns,
        kindCounts: kindCounts,
        placeholderTokens: placeholderTokens,
        leadingZero: leadingZero,
        leadingZeroCount: leadingCount,
        leadingZeroExamples: leadingZeros,
        whitespaceCount: whitespace,
        flags: flags
      });
    }

    var totalCells = profiled.length * width;
    var blankCells = columns.reduce(function (s, col) { return s + col.missing; }, 0);
    var typeFreq = {};
    columns.forEach(function (col) { typeFreq[col.type] = (typeFreq[col.type] || 0) + 1; });
    var typeCounts = TYPE_ORDER.filter(function (t) { return typeFreq[t]; }).map(function (t) {
      return { type: t, label: TYPE_LABELS[t], count: typeFreq[t] };
    });

    return {
      ok: true,
      meta: {
        delimiter: delimiter,
        delimiterLabel: delimiterLabel,
        rows: profiled.length,
        columns: width,
        header: useHeader,
        blankCells: blankCells,
        blankPct: totalCells > 0 ? round1(blankCells / totalCells * 100) : 0,
        typeCounts: typeCounts,
        warnings: warnings,
        truncatedChars: truncatedChars,
        truncatedRows: truncatedRows,
        truncatedCols: widthRaw > MAX_COLS,
        dataRowsRead: normalizedAll.length
      },
      columns: columns
    };
  }

  // ---------- 确认单 ----------
  function topList(col, maxItems) {
    var shown = col.top.slice(0, maxItems);
    var parts = shown.map(function (t) { return cell(clip(t.value, 18)) + '×' + t.count; });
    if (col.distinct > shown.length) parts.push('…');
    return parts.join('、');
  }

  function summaryFor(col) {
    if (col.type === 'empty') return '（整列为空）';
    if (col.distinct === 1 && col.top.length === 1) {
      return '只有「' + cell(clip(col.top[0].value, 20)) + '」一个值（×' + col.top[0].count + '）';
    }
    if (col.type === 'int' || col.type === 'dec') {
      var parts = ['范围 ' + fmtNum(col.min) + '–' + fmtNum(col.max), '均值 ' + fmtNum(col.mean)];
      if (col.distinct <= 5) parts.push('取值：' + topList(col, 5));
      return parts.join('；');
    }
    if (col.type === 'date') {
      var dp = [];
      if (col.dateMin !== null) dp.push('最早 ' + cell(clip(col.dateMin, 16)) + '，最晚 ' + cell(clip(col.dateMax, 16)));
      if (col.datePatterns.length) dp.push('写法：' + col.datePatterns.map(function (p) { return p.pattern + '×' + p.count; }).join('、'));
      return dp.join('；') || '—';
    }
    return '常见：' + topList(col, 3);
  }

  function buildQuestions(profile) {
    var qs = [];
    var cols = profile.columns || [];
    for (var i = 0; i < cols.length; i++) {
      var col = cols[i];
      var label = '第 ' + col.index + ' 列「' + clip(col.name, 24) + '」';
      if (col.missing > 0 && col.type !== 'empty') {
        qs.push(label + '有 ' + col.missing + ' 格空白（' + fmtPct(col.missingPct) + '）：是没填、没有发生，还是应该按 0 算？');
      }
      if (col.placeholderTokens.length > 0) {
        qs.push(label + '里出现疑似缺失占位 ' + col.placeholderTokens.map(function (t) { return cell(clip(t.value, 12)) + '×' + t.count; }).join('、') +
          '：它们是缺失、0，还是某个真实类别？');
      }
      if (col.leadingZero) {
        qs.push(label + '有带前导零的编号（例：' + col.leadingZeroExamples.map(function (z) { return cell(clip(z, 12)); }).join('、') +
          '）：这列只是编号、不参与数值计算吗？');
      }
      if (col.datePatterns.length > 1) {
        qs.push(label + '的日期有 ' + col.datePatterns.length + ' 种写法（' + col.datePatterns.map(function (p) { return p.pattern + '×' + p.count; }).join('、') +
          '）：是同一个日期字段、同一种口径吗？');
      }
      if (col.type === 'mixed') {
        qs.push(label + '的类型混杂（' + col.kindCounts.map(function (k) { return k.label + '×' + k.count; }).join('、') +
          '）：那些异类值是什么意思，还属于这一列吗？');
      }
      if ((col.type === 'int' || col.type === 'bool') && col.distinct === 2 && col.top.length === 2 && col.flags.some(function (f) { return f.code === 'binary'; })) {
        qs.push(label + '只有「' + cell(clip(col.top[0].value, 16)) + '」和「' + cell(clip(col.top[1].value, 16)) + '」两个值：各自代表什么？' +
          (col.missing ? '空白又算什么？' : ''));
      }
      if (col.flags.some(function (f) { return f.code === 'constant'; })) {
        qs.push(label + '整列都是同一个值（' + cell(clip(col.top[0].value, 16)) + '）：是有效的常量，还是导出时被默认值填满了？');
      }
      if (col.type === 'empty') {
        qs.push(label + '整列为空：是没有采到数据，还是本来就没有这个字段？');
      }
      if (col.whitespaceCount > 0) {
        qs.push(label + '有 ' + col.whitespaceCount + ' 格前后带空格：是录入误差吗？（体检已按去空格后的值统计）');
      }
    }
    return qs;
  }

  function buildSheet(profile, options) {
    if (!profile || !profile.ok || !Array.isArray(profile.columns)) return '';
    options = options || {};
    var m = profile.meta;
    var meanings = Array.isArray(options.meanings) ? options.meanings : [];
    var datasetName = oneLine(options.datasetName);
    var goal = oneLine(options.goal);

    var lines = [];
    lines.push('【表格口径确认单 · 先对口径，再分析】', '');
    lines.push('数据集：' + (datasetName || '（未命名——请先问我这是什么表）'));
    lines.push('我的分析目标：' + (goal || '（未写——请先问我要回答什么问题，不要自己假定）'), '');

    lines.push('一、表格体检（按字面算出，只描述数据，不代表业务口径）');
    lines.push('- 规模：' + m.rows + ' 行数据 × ' + m.columns + ' 列；分隔符：' + m.delimiterLabel + '。');
    lines.push('- 空白格：' + m.blankCells + ' 个' + (m.rows * m.columns > 0 ? '（占 ' + fmtPct(m.blankPct) + '）' : '') + '。');
    var tc = {};
    profile.columns.forEach(function (col) { tc[col.type] = (tc[col.type] || 0) + 1; });
    var dist = TYPE_ORDER.filter(function (t) { return tc[t]; }).map(function (t) { return TYPE_LABELS[t] + ' ' + tc[t]; });
    lines.push('- 列类型：' + dist.join(' · ') + '。');
    if (m.warnings && m.warnings.length) {
      lines.push('- 体检提醒：');
      m.warnings.forEach(function (w) { lines.push('  - ' + w); });
    }
    lines.push('');

    lines.push('二、字段清单（最后一列留空的，请先问我，不要按列名猜）');
    lines.push('| # | 列名 | 类型 | 缺失 | 去重 | 常见值 / 范围（按字面统计） | 我填的含义 |');
    lines.push('| --- | --- | --- | ---: | ---: | --- | --- |');
    profile.columns.forEach(function (col) {
      var meaning = oneLine(meanings[col.index - 1]) || '（未填）';
      var miss = col.missing > 0 ? col.missing + '（' + fmtPct(col.missingPct) + '）' : '0';
      var typeLabel = col.leadingZero ? '文本（前导零）' : col.typeLabel;
      lines.push('| ' + col.index + ' | ' + cell(col.name) + ' | ' + typeLabel + ' | ' + miss + ' | ' + col.distinct + ' | ' + summaryFor(col) + ' | ' + cell(meaning) + ' |');
    });
    lines.push('');

    var qs = buildQuestions(profile);
    lines.push('三、体检里需要我先确认的点');
    if (qs.length === 0) {
      lines.push('字面上没发现明显的疑点。但上面「我填的含义」里留空的列，仍然要逐条问我，不要按列名猜。');
    } else {
      qs.slice(0, MAX_QUESTIONS).forEach(function (q, i) { lines.push((i + 1) + '. ' + q); });
      if (qs.length > MAX_QUESTIONS) {
        lines.push('（还有 ' + (qs.length - MAX_QUESTIONS) + ' 个体检提示没展开，请对照第二部分里「混合」「占位」「缺失」等字样一并向我确认。）');
      }
    }
    lines.push('');

    lines.push('四、给 AI 的规矩（请逐条照做）');
    lines.push('1. 先不要计算、不要下结论：先用你自己的话复述每个字段的含义、单位，以及空值怎么算。');
    lines.push('2. 「我填的含义」里没写的列、上一节列出的待确认点，逐条编号问我，并给出你倾向的默认口径和它会影响哪个结论；不要按列名猜业务含义。');
    lines.push('3. 空白格按缺失处理，不要当成 0；N/A、- 等占位值先问清它代表什么，再决定算不算缺失。');
    lines.push('4. 只用表里真实出现过的枚举值和范围，不要补造；引用关键数字时说清按哪些列、哪些行、怎么过滤。');
    lines.push('5. 在我回复「口径确认」之前，只输出：① 字段口径复述 ② 待确认问题（带编号）。不要给分析结论，也不要开始算。');
    lines.push('');
    lines.push('现在请只回复：① 字段口径复述 ② 待确认问题（编号）。');
    lines.push('我回复「口径确认」后，你再开始分析。');

    return lines.join('\n');
  }

  // 示例表：故意留了几种常见小毛病（前导零编号、两种日期写法、N/A 占位、0/1 编码、空白）。
  var SAMPLES = {
    datasetName: '3 月订单明细（示例）',
    goal: '各渠道的有效订单金额是多少？退款情况如何？',
    table: [
      ['订单号', '下单日期', '渠道', '状态', '数量', '金额', '备注'],
      ['0012', '2026-03-02', '天猫', '1', '2', '128.50', '加急'],
      ['0015', '2026/3/2', '京东', '1', '1', '89.00', ''],
      ['0018', '2026-03-03', '天猫', '0', '1', '59.90', '已退款'],
      ['0021', '2026-03-04', '小程序', '1', '3', '237.00', ''],
      ['0024', '2026-03-05', '未知', '1', '1', '0.00', '待确认'],
      ['0027', '2026-03-06', '京东', '0', '2', '118.00', '已退款'],
      ['0030', '', 'N/A', '1', '1', '79.00', 'N/A'],
      ['0033', '2026-03-08', '天猫', '1', '2', '158.00', '加急'],
      ['0036', '2026/3/9', '小程序', '1', '1', '45.00', ''],
      ['0039', '2026-03-10', '未知', '0', '1', '99.00', '待确认'],
      ['0042', '2026-03-11', '京东', '1', '4', '356.00', '加急'],
      ['0045', '2026-03-12', '天猫', '', '1', '29.90', '']
    ].map(function (r) { return r.join('\t'); }).join('\n')
  };

  return {
    MAX_CHARS: MAX_CHARS,
    MAX_ROWS: MAX_ROWS,
    MAX_COLS: MAX_COLS,
    MAX_QUESTIONS: MAX_QUESTIONS,
    SAMPLES: SAMPLES,
    parseDelimited: parseDelimited,
    detectDelimiter: detectDelimiter,
    classifyValue: classifyValue,
    profileTable: profileTable,
    buildQuestions: buildQuestions,
    buildSheet: buildSheet
  };
});

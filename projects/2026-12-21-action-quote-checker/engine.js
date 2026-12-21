(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.TodoQuoteEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STATUS = Object.freeze({
    ready: { label: '可进入确认', tone: 'green' },
    review: { label: '还差信息', tone: 'amber' },
    blocked: { label: '证据未对上', tone: 'red' }
  });

  const MIN_QUOTE_CHARS = 4;
  const MAX_OCCURRENCES = 200;

  const FIELD_ALIASES = {
    todo: ['待办', '待办事项', '行动项', '行动事项', '下一步', '任务', '事项', 'todo', 'actionitem', 'actionitems', 'action'],
    owner: ['负责人', '责任人', '谁负责', '认领人', 'owner', 'assignee'],
    deadline: ['截止', '截止时间', '截止日期', '期限', 'deadline', 'due', 'duedate'],
    type: ['类型', '承诺类型', '性质', '类别', 'type', 'kind'],
    timestamp: ['时间戳', '时间点', '原话时间', '时间', 'timestamp', 'time'],
    quote: ['原话证据', '原话', '原文证据', '证据', '引文', '原文', 'quote', 'evidence', 'verbatimquote']
  };

  const ALIAS_LOOKUP = new Map();
  Object.keys(FIELD_ALIASES).forEach(function (field) {
    FIELD_ALIASES[field].forEach(function (alias) {
      ALIAS_LOOKUP.set(normalizeHeader(alias), field);
    });
  });

  const PLACEHOLDER_RE = /^(?:未提及|未说明|未明确|未指定|不详|未知|未标|未标注|未提供|暂无|无|待确认|待定|—|–|-|－|\/|n\/a|na|none|not\s*stated|unknown|tbd|空)$/i;
  const PLACEHOLDER_PREFIX_RE = /^(?:未提及|未说明|未明确|未指定|不详|未知|未标注|未提供)/;
  const VAGUE_OWNER_RE = /^(?:全员|大家|所有人|团队|我们|all|everyone|team)$/i;
  const VAGUE_DEADLINE_RE = /^(?:尽快|尽早|尽快完成|尽早完成|越早越好|待定|未定|到时候|之后|以后|asap)$/i;

  function asText(value) {
    return value == null ? '' : String(value);
  }

  function normalizeHeader(value) {
    return asText(value).toLowerCase().replace(/[\s`*_（）()：:\-—]/g, '');
  }

  function cleanInline(value) {
    let s = asText(value).replace(/<br\s*\/?>/gi, ' ').trim();
    let previous;
    do {
      previous = s;
      const wrappers = [['**', '**'], ['__', '__'], ['`', '`']];
      for (const pair of wrappers) {
        const left = pair[0];
        const right = pair[1];
        if (s.length > left.length + right.length && s.startsWith(left) && s.endsWith(right)) {
          const closing = s.indexOf(right, left.length);
          if (closing === s.length - right.length) s = s.slice(left.length, -right.length).trim();
        }
      }
    } while (s !== previous);
    return s;
  }

  function cleanQuoteCell(value) {
    let s = cleanInline(value).replace(/^>\s*/, '').trim();
    const pairs = [['"', '"'], ["'", "'"], ['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』']];
    let changed = true;
    while (changed && s.length >= 2) {
      changed = false;
      for (const pair of pairs) {
        if (s.startsWith(pair[0]) && s.endsWith(pair[1])) {
          s = s.slice(pair[0].length, -pair[1].length).trim();
          changed = true;
          break;
        }
      }
    }
    return s;
  }

  function isMissingField(value) {
    const s = cleanInline(value).replace(/[。.!！]+$/, '').trim();
    return !s || PLACEHOLDER_RE.test(s) || PLACEHOLDER_PREFIX_RE.test(s);
  }

  function splitMarkdownRow(line) {
    if (!line || !line.includes('|')) return null;
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    const cells = [];
    let current = '';
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\' && s[i + 1] === '|') {
        current += '|';
        i++;
      } else if (s[i] === '|') {
        cells.push(current.trim());
        current = '';
      } else {
        current += s[i];
      }
    }
    cells.push(current.trim());
    return cells;
  }

  function isSeparatorRow(cells) {
    if (!cells || !cells.length) return false;
    return cells.every(function (cell) {
      return /^:?-+:?$/.test(cell.replace(/\s+/g, ''));
    });
  }

  function identifyColumns(cells) {
    const found = {};
    let count = 0;
    for (let i = 0; i < cells.length; i++) {
      const field = ALIAS_LOOKUP.get(normalizeHeader(cells[i]));
      if (field && found[field] === undefined) {
        found[field] = i;
        count++;
      }
    }
    return count ? found : null;
  }

  function isTodoHeader(columns) {
    return !!columns && columns.todo !== undefined && columns.quote !== undefined;
  }

  /**
   * Read every Markdown table that has a 待办 column and an 原话证据 column.
   * Other tables (e.g. a meeting summary above the action table) are ignored.
   */
  function parseTable(markdown) {
    const source = asText(markdown).replace(/\r\n?/g, '\n');
    const lines = source.split('\n');
    const rows = [];
    let foundHeader = false;

    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].includes('|')) continue;
      const headerCells = splitMarkdownRow(lines[i]);
      const columns = identifyColumns(headerCells || []);
      if (!isTodoHeader(columns)) continue;

      foundHeader = true;
      const headerWidth = headerCells.length;
      let j = i + 1;
      if (j < lines.length) {
        const possibleSeparator = splitMarkdownRow(lines[j]);
        if (isSeparatorRow(possibleSeparator)) j++;
      }

      for (; j < lines.length; j++) {
        if (!lines[j].trim() || !lines[j].includes('|')) break;
        let cells = splitMarkdownRow(lines[j]);
        if (!cells) break;
        if (isSeparatorRow(cells)) continue;
        const maybeHeader = identifyColumns(cells);
        if (isTodoHeader(maybeHeader)) break;

        // A raw pipe in the last (quote) cell is a common LLM mistake.
        // Keep it as part of the quote instead of silently dropping the tail.
        if (cells.length > headerWidth && columns.quote === headerWidth - 1) {
          const tail = cells.splice(headerWidth - 1).join(' | ');
          cells.push(tail);
        }

        const raw = {};
        Object.keys(FIELD_ALIASES).forEach(function (field) {
          const index = columns[field];
          raw[field] = index === undefined ? '' : asText(cells[index]);
        });
        raw.quote = cleanQuoteCell(raw.quote);
        raw.todo = cleanInline(raw.todo);
        raw.owner = cleanInline(raw.owner);
        raw.deadline = cleanInline(raw.deadline);
        raw.type = cleanInline(raw.type);
        raw.timestamp = cleanInline(raw.timestamp);

        if ([raw.todo, raw.owner, raw.deadline, raw.type, raw.timestamp, raw.quote].every(function (v) { return !v; })) continue;
        raw.lineNo = j + 1;
        rows.push(raw);
      }
      i = j - 1;
    }

    if (!foundHeader) {
      return {
        rows: [],
        errors: ['没找到能读的待办表：表头要同时有「待办」和「原话证据」两列（也认“行动项 / 任务”“原话 / 引文”）。请复制上面的抽取提示词，让聊天 AI 只回一张 Markdown 表。']
      };
    }
    return { rows: rows, errors: [] };
  }

  function normalizeWithMap(text) {
    const source = asText(text);
    const out = [];
    const map = [];
    const ignored = { '\u200B': true, '\u200C': true, '\u200D': true, '\u2060': true, '\uFEFF': true, '\u00AD': true };
    for (let i = 0; i < source.length; i++) {
      const ch = source[i];
      if (/\s/.test(ch) || ignored[ch]) continue;
      out.push(ch);
      map.push(i);
    }
    return { text: out.join(''), map: map };
  }

  function lowerBound(array, value) {
    let low = 0;
    let high = array.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (array[mid] < value) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  function clockFromMatch(match) {
    const a = Number(match[1]);
    const b = Number(match[2]);
    const c = match[3] === undefined ? null : Number(match[3]);
    let seconds;
    let label;
    if (c !== null) {
      if (b > 59 || c > 59) return null;
      seconds = a * 3600 + b * 60 + c;
      label = [a, b, c].map(function (n, idx) { return idx === 0 ? String(n).padStart(2, '0') : String(n).padStart(2, '0'); }).join(':');
    } else {
      if (b > 59) return null;
      seconds = a * 60 + b;
      label = String(a).padStart(2, '0') + ':' + String(b).padStart(2, '0');
    }
    return { seconds: seconds, label: label };
  }

  const LINE_TIMESTAMP_RE = /^\s*(?:[-*+]\s+)?(?:>\s*)*(?:\*\*)?(?:[\[(（【]\s*)?(\d{1,2}):(\d{2})(?::(\d{2}))?(?:[.,]\d{1,3})?(?:\s*[\])）】])?(?:\*\*)?(?=\s|$|[-–—:：])/;

  /**
   * Timestamps are recognised only at the beginning of a line, with or without
   * brackets: [00:01:05], (00:01:05), 00:01:05, or 01:05. This avoids treating
   * every clock-like number inside a sentence as a segment boundary.
   */
  function collectTimeline(source) {
    const src = asText(source).replace(/\r\n?/g, '\n');
    const norm = normalizeWithMap(src);
    const events = [];
    const lines = src.split('\n');
    let offset = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const m = line.match(LINE_TIMESTAMP_RE);
      if (m) {
        const clock = clockFromMatch(m);
        if (clock) {
          const digitsIndexInMatch = m[0].indexOf(m[1]);
          const originalIndex = offset + m.index + digitsIndexInMatch;
          events.push({
            seconds: clock.seconds,
            label: clock.label,
            normIndex: lowerBound(norm.map, originalIndex)
          });
        }
      }
      offset += line.length + 1;
    }
    events.sort(function (a, b) { return a.normIndex - b.normIndex; });
    return { events: events, norm: norm };
  }

  function segmentAt(normIndex, events) {
    let left = 0;
    let right = events.length - 1;
    let found = null;
    while (left <= right) {
      const mid = (left + right) >> 1;
      if (events[mid].normIndex <= normIndex) {
        found = events[mid];
        left = mid + 1;
      } else {
        right = mid - 1;
      }
    }
    return found;
  }

  function findOccurrences(haystack, needle) {
    const hits = [];
    if (!needle) return { hits: hits, truncated: false };
    let start = 0;
    while (hits.length < MAX_OCCURRENCES) {
      const at = haystack.indexOf(needle, start);
      if (at < 0) break;
      hits.push(at);
      start = at + Math.max(1, needle.length);
    }
    return { hits: hits, truncated: haystack.indexOf(needle, start) >= 0 };
  }

  function parseTimestampValue(value) {
    const raw = cleanInline(value);
    const match = raw.match(/\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?/);
    if (!match) return null;
    const pieces = match[0].replace(',', '.').split(':');
    const clock = clockFromMatch(['', pieces[0], pieces[1], pieces[2]]);
    if (!clock) return null;
    clock.raw = raw;
    return clock;
  }

  function formatLabels(labels) {
    return labels.map(function (x) { return x; }).join('、');
  }

  function checkRow(row, timeline) {
    const checks = [];
    const source = timeline.norm.text;
    const events = timeline.events;
    const quoteNorm = normalizeWithMap(row.quote).text;
    const quoteHasEllipsis = /…|\.{3,}|⋯/.test(row.quote);

    function add(field, level, text) {
      checks.push({ field: field, level: level, text: text });
    }

    if (!row.todo) {
      add('todo', 'warn', '待办内容是空的：这一行还不知道要做什么');
    }

    let occurrences = [];
    if (!row.quote || !quoteNorm) {
      add('evidence', 'fail', '没给原话证据：无法回到原稿核对');
    } else {
      const found = findOccurrences(source, quoteNorm);
      occurrences = found.hits;
      if (!occurrences.length) {
        if (quoteHasEllipsis) {
          add('evidence', 'fail', '证据含省略号或截断，不算逐字原话；请回原稿把要引用的整句补齐');
        } else {
          add('evidence', 'fail', '原话在转写稿里找不到（去掉空白和换行后逐字比对）；可能被改字、拼接或凭空补出');
        }
      } else {
        const times = [];
        const segments = [];
        for (const at of occurrences) {
          const ev = segmentAt(at, events);
          segments.push(ev);
          if (ev && !times.some(function (t) { return t.seconds === ev.seconds; })) times.push(ev);
        }
        const where = times.length ? formatLabels(times.map(function (t) { return t.label; })) : '';
        let evidenceText = occurrences.length === 1
          ? '原话能对上：去掉空白和换行后，在转写稿中找到 1 处'
          : '原话能对上：找到 ' + occurrences.length + ' 处' + (found.truncated ? '以上' : '') + (where ? '（' + where + '）' : '');
        if (quoteNorm.length < MIN_QUOTE_CHARS) {
          add('evidence', 'warn', '原话只有 ' + quoteNorm.length + ' 个字，太短，容易撞句；请补成能独立表意的完整一句');
        } else if (occurrences.length === 1 && found.truncated) {
          evidenceText += '，但出现次数过多，无法唯一定位';
          add('evidence', 'warn', evidenceText);
        } else {
          add('evidence', 'ok', evidenceText);
        }

        // Only claim a timestamp check when there is an actual quote occurrence.
        const tsIsMissing = isMissingField(row.timestamp);
        const parsedTs = tsIsMissing ? null : parseTimestampValue(row.timestamp);
        const actualAt = function () {
          const labels = [];
          segments.forEach(function (ev) {
            const label = ev ? ev.label : '无时间戳行';
            if (!labels.includes(label)) labels.push(label);
          });
          return labels;
        };

        if (!tsIsMissing && parsedTs === null) {
          add('time', 'fail', '时间戳「' + row.timestamp + '」读不懂：请复制原稿行首的 分:秒 或 时:分:秒');
        } else if (!events.length) {
          if (!tsIsMissing) {
            add('time', 'fail', '原稿里没有找到行首时间戳，无法核对这条标出的「' + row.timestamp + '」');
          } else if (occurrences.length > 1) {
            add('time', 'warn', '原话出现 ' + occurrences.length + ' 次，而且这条没标时间戳；无法判断指的是哪一处');
          } else {
            add('time', 'ok', '原稿没有行首时间戳；原话只出现 1 处，按文字定位');
          }
        } else if (tsIsMissing) {
          if (occurrences.length > 1) {
            add('time', 'warn', '原话出现 ' + occurrences.length + ' 次，但这条没标时间戳；原话分别在 ' + formatLabels(actualAt()) + '，请核对是哪一处');
          } else if (!segments[0]) {
            add('time', 'warn', '原话没有落在带时间戳的行里，无法确认它对应哪段发言');
          } else {
            add('time', 'warn', '原稿有时间戳，但这条没标；原话在 ' + segments[0].label + '，请补上再核对');
          }
        } else {
          const citedExists = events.some(function (e) { return e.seconds === parsedTs.seconds; });
          if (!citedExists) {
            add('time', 'fail', '转写稿里没有时间戳 ' + parsedTs.label + '：这个时间点对不上原稿');
          } else {
            const hitsAtCited = occurrences.some(function (at) {
              const ev = segmentAt(at, events);
              return ev !== null && ev.seconds === parsedTs.seconds;
            });
            if (hitsAtCited) {
              add('time', 'ok', '时间戳与原话所在行一致（' + parsedTs.label + '）');
            } else {
              add('time', 'fail', '时间戳对不上：待办标的是 ' + parsedTs.label + '，原话实际出现在 ' + formatLabels(actualAt()));
            }
          }
        }
      }
    }

    if (isMissingField(row.owner)) {
      add('owner', 'warn', '负责人未提及——先问清谁来认领，别把“大家”默认成负责人');
    } else if (VAGUE_OWNER_RE.test(cleanInline(row.owner).replace(/[。.]$/, ''))) {
      add('owner', 'warn', '负责人写的是「' + row.owner + '」，不是具体一个人——仍要落到某个人身上');
    } else {
      add('owner', 'ok', '写明了负责人：' + row.owner);
    }

    if (isMissingField(row.deadline)) {
      add('deadline', 'warn', '截止未提及——去问清时间，不要替会议补一个日期');
    } else if (VAGUE_DEADLINE_RE.test(cleanInline(row.deadline).replace(/[。.!！]$/, ''))) {
      add('deadline', 'warn', '截止写的是「' + row.deadline + '」，还不是能落到日历上的时间——先问清');
    } else {
      add('deadline', 'ok', '写明了截止：' + row.deadline);
    }

    const typeText = cleanInline(row.type).replace(/[。.]$/, '');
    if (typeText === '承诺') {
      add('type', 'ok', '类型是「承诺」——仍要由本人确认这句话是不是这个意思');
    } else if (typeText === '提议' || typeText === '询问' || typeText === '待定') {
      add('type', 'warn', '类型是「' + typeText + '」：还不能当成已确认的待办；先问清楚是否执行');
    } else if (isMissingField(typeText)) {
      add('type', 'warn', '没标类型：先分清这是承诺、提议还是询问');
    } else {
      add('type', 'warn', '类型「' + typeText + '」不在 承诺 / 提议 / 询问 / 待定 里，无法判断它是否已定');
    }

    return checks;
  }

  function statusFromChecks(checks) {
    if (checks.some(function (c) { return c.level === 'fail'; })) return 'blocked';
    if (checks.some(function (c) { return c.level === 'warn'; })) return 'review';
    return 'ready';
  }

  /**
   * Verify parsed rows against a transcript. Each item keeps every check,
   * including passed ones, so the user can see what the result is based on.
   */
  function verifyRows(rows, transcript) {
    const timeline = collectTimeline(transcript);
    const items = rows.map(function (row, index) {
      const checks = checkRow(row, timeline);
      return {
        index: index + 1,
        lineNo: row.lineNo,
        row: {
          todo: row.todo, owner: row.owner, deadline: row.deadline,
          type: row.type, timestamp: row.timestamp, quote: row.quote
        },
        checks: checks,
        status: statusFromChecks(checks)
      };
    });

    // Identical rows usually come from an LLM repeating itself. Mark every
    // member of the group, since keeping either copy still needs a decision.
    const groups = new Map();
    items.forEach(function (item) {
      const key = ['todo', 'owner', 'deadline', 'type', 'timestamp', 'quote'].map(function (field) {
        return normalizeWithMap(item.row[field]).text;
      }).join('\u0001');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    });
    groups.forEach(function (group) {
      if (group.length < 2) return;
      group.forEach(function (item) {
        const others = group.filter(function (other) { return other !== item; }).map(function (other) { return '第 ' + other.index + ' 条'; }).join('、');
        item.checks.push({ field: 'duplicate', level: 'warn', text: '与' + others + '内容相同，疑似重复：保留一条即可' });
        item.status = statusFromChecks(item.checks);
      });
    });
    return items;
  }

  function emptyCounts() {
    return { total: 0, ready: 0, review: 0, blocked: 0 };
  }

  function verifyTable(markdown, transcript) {
    if (!asText(transcript).trim()) {
      return { ok: false, errors: ['还没有粘贴会议转写稿：原话需要回到原稿里核对。'], items: [], counts: emptyCounts(), hasTimestamps: false };
    }
    const parsed = parseTable(markdown);
    if (parsed.errors.length) {
      return { ok: false, errors: parsed.errors, items: [], counts: emptyCounts(), hasTimestamps: collectTimeline(transcript).events.length > 0 };
    }
    const items = verifyRows(parsed.rows, transcript);
    const counts = emptyCounts();
    counts.total = items.length;
    items.forEach(function (item) { counts[item.status]++; });
    return {
      ok: true,
      errors: [],
      items: items,
      counts: counts,
      hasTimestamps: collectTimeline(transcript).events.length > 0
    };
  }

  function buildExtractionPrompt(transcript) {
    const text = asText(transcript).trim();
    return [
      '你是会议记录核对员，不是待办生成器。只从下面的转写稿里找「行动待办候选」，并把原话留作证据。',
      '',
      '请只输出一张 Markdown 表格，不要前言、不要总结、不要代码块。表头必须是这 6 列：',
      '| 待办 | 负责人 | 截止 | 类型 | 时间戳 | 原话证据 |',
      '| --- | --- | --- | --- | --- | --- |',
      '',
      '逐条规则：',
      '1. 每行只写一件具体行动。待办用一句话说清，不添加原文没有的动作、对象或期限。',
      '2. 负责人：只写原稿明确认领或指派的人；没有就写「未提及」，不能猜。',
      '3. 截止：只写原稿明确说出的期限，例如“周三下班前”；没有就写「未提及」，不能按今天补日期。',
      '4. 类型：只能是 承诺 / 提议 / 询问 / 待定 之一。说话人明确说“我做 / 我来 / 我负责 / 我承诺”等，记「承诺」；只是有人建议、还没人确认执行，记「提议」；只是在问谁做或能不能做，记「询问」；无法判断记「待定」。不要把提议写成承诺。',
      '5. 时间戳：从原稿这一行复制行首时间戳，例如 00:12:30；没有就写「未提及」。',
      '6. 原话证据：从转写稿同一行逐字复制一小段能支持这条待办的原话。不要改字，不要用省略号，不要拼接不同人的话，不要自己加引号；请包含完整的动作。',
      '7. 同一件事只说一次。不要把已完成的汇报、背景介绍或未确认的设想列成待办。',
      '8. 如果没有任何行动待办，只输出表头和分隔行，不要额外造待办。',
      '',
      '转写稿：',
      '<<<转写稿开始>>>',
      text || '（在这里粘贴会议转写稿）',
      '<<<转写稿结束>>>'
    ].join('\n');
  }

  function oneLine(value) {
    return asText(value).replace(/\s+/g, ' ').trim();
  }

  function markdownQuote(value) {
    return oneLine(value).replace(/([\\`*_{}\[\]()#+\-.!|>])/g, '\\$1');
  }

  /**
   * A plain Markdown checklist the user can send to themselves or the meeting
   * owner. It carries the caveat with the list so the badges are not mistaken
   * for truth.
   */
  function buildReceiptMarkdown(result) {
    const items = (result && result.items) || [];
    const counts = (result && result.counts) || emptyCounts();
    const out = [];
    out.push('# 会议待办核验单');
    out.push('');
    out.push('> ' + counts.ready + ' 条字面齐全，' + counts.review + ' 条还有缺口，' + counts.blocked + ' 条证据未对上。');
    out.push('> 只核对了字面证据和字段完整度，不判断承诺是否成立、负责人是否同意、期限是否合理；发出前请本人确认。');
    out.push('');
    if (!items.length) {
      out.push('（没有读到待办行。若 AI 只回了表头，仍建议回听会议中真正有行动的关键段落。）');
      return out.join('\n');
    }
    const order = ['ready', 'review', 'blocked'];
    order.forEach(function (status) {
      const group = items.filter(function (item) { return item.status === status; });
      out.push('## ' + STATUS[status].label + '（' + group.length + '）');
      out.push('');
      if (!group.length) {
        out.push('（无）');
        out.push('');
        return;
      }
      group.forEach(function (item) {
        const r = item.row;
        const owner = r.owner || '未填写';
        const deadline = r.deadline || '未填写';
        const type = r.type || '未填写';
        const stamp = r.timestamp || '未填写';
        out.push('- [ ] **' + markdownQuote(r.todo || '（待办为空）') + '**');
        out.push('  - 负责人：' + markdownQuote(owner) + ' ｜ 截止：' + markdownQuote(deadline) + ' ｜ 类型：' + markdownQuote(type));
        out.push('  - 原话（' + markdownQuote(stamp) + '）：“' + oneLine(r.quote || '（没有给出原话）') + '”');
        const noteworthy = item.checks.filter(function (c) { return c.level !== 'ok'; });
        if (noteworthy.length) {
          out.push('  - ' + (status === 'blocked' ? '对不上 / 缺口' : '缺口') + '：' + noteworthy.map(function (c) { return oneLine(c.text); }).join('；'));
        } else {
          out.push('  - 字面核对：原话能对上，时间戳一致，负责人、截止、类型都写明了。仍需本人确认。');
        }
        out.push('');
      });
    });
    return out.join('\n').trimEnd() + '\n';
  }

  return {
    STATUS: STATUS,
    FIELD_ALIASES: FIELD_ALIASES,
    MIN_QUOTE_CHARS: MIN_QUOTE_CHARS,
    cleanInline: cleanInline,
    cleanQuoteCell: cleanQuoteCell,
    isMissingField: isMissingField,
    parseTable: parseTable,
    normalizeWithMap: normalizeWithMap,
    collectTimeline: collectTimeline,
    verifyRows: verifyRows,
    verifyTable: verifyTable,
    buildExtractionPrompt: buildExtractionPrompt,
    buildReceiptMarkdown: buildReceiptMarkdown
  };
});

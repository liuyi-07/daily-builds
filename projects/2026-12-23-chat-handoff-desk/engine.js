/*!
 * engine.js — 对话交接台 · 纯函数引擎
 * 零依赖；浏览器挂 window.ChatHandoff，Node 可 require。
 * 只按字面线索挑「候选」：不做语义理解、不调用模型、不联网。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ChatHandoff = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var KIND_ORDER = ['goal', 'decided', 'constraint', 'open', 'next'];

  var KIND_META = {
    goal: { label: '这次要完成什么', short: '目标', mark: '◎', hint: '一句话写清要交出的结果，最好带上期限。' },
    decided: { label: '已经定下的事', short: '已定', mark: '✓', hint: '已经拍板的做法和选择，每行一条。' },
    constraint: { label: '必须守住的约束', short: '约束', mark: '!', hint: '不能做什么、一定要用什么、范围到哪。' },
    open: { label: '还没定的问题', short: '未决', mark: '?', hint: '待定、等谁回复、还没比完，每行一条。' },
    next: { label: '下一步', short: '下一步', mark: '→', hint: '接手后第一件具体的事，每行一条。' }
  };

  var EMPTY_NOTES = {
    goal: '还没写目标：新对话不知道要做成什么。',
    decided: '还没写已经定下的事（确实还没定可以空着）。',
    constraint: '还没写约束：对方可能按自己的习惯来。',
    open: '还没写未决问题（如果确实没有，可以空着）。',
    next: '还没写下一步：对方不知道从哪里开始。'
  };

  var MAX_CHARS = 120000;
  var MAX_PER_KIND = 8;
  var MIN_LEN = 5;

  var RE = {
    fence: /^(```+|~~~+)/,
    table: /^\|.*\|\s*$/,
    hr: /^[-*_]{3,}$/,
    speakerPrefix: /^(?:>\s*)*(?:\*\*|__)?(用户|我|提问者|提问|Human|User|You|Q|AI|助手|ChatGPT|GPT|Claude|模型|Assistant|答|A)(?:\*\*|__)?\s*[:：]\s*/i,
    heading: /^#{1,6}\s*(.+?)\s*#*$/,
    listMarker: /^(?:[-*•·]\s+(?:\[[ xX]\]\s+)?|\d{1,3}[.、)）]\s*|[（(]\d{1,3}[)）]\s*|[①②③④⑤⑥⑦⑧⑨⑩]\s*)/,
    openCue: /还没定下?|还没决定|还没确定|还没想好|还没问|待定|待确认|待讨论|待回复|未定|存疑|再议|回头再|之后再说|等.{0,12}(?:回复|确认|通知|消息|回话|答复|问完|再议|再定)|要不要|是否|该不该|哪个好|哪种好|怎么选|选哪|不确定/,
    openQ: /(?:要不要|是否|该不该|哪个|哪种|怎么选|选哪|能不能|可不可以|行不行|好不好|还是|定了(?:吗|没|没有)|确认了吗|有没有定)/,
    goalCue: /目标是|目的是|任务(?:是|：|:)|需求(?:是|：|:)|我要做|我想做|我想给|我要给|我需要做|我打算|我准备|计划(?:做|给|在)|帮我(?:做|写|整理)|要做一|做一个/,
    decidedCue: /决定|定了|敲定|拍板|就(?:用|选|做|按)|确定(?:用|选|采用|按)|采用|选用|改用|改为|换成|放弃|否决|最终(?:选|用|定)|定为|统一用|一律用/,
    nextCue: /下一步|接下来|紧接着|然后(?:再|就)|之后(?:要|再|先)|明天|后天|今晚|先做|先(?:写|发|做|改|看|查|整理|准)|第一步|你先|先帮|(?:周[一二三四五六日天]|下周一)(?:上午|下午|晚上)?(?:要|先|再|就)?(?:做|写|发|交|改|查|准备|完成|提交|给|把|整理|看)/,
    constraintCue: /必须|只能|只许|不许|禁止|不得|不能|不可以|不要|先别|别再|别忘|务必|一定要|一律|只(?:限|给|接受)|至少|最多|不能超过/,
    questionEnd: /[?？]\s*$|[吗么呢][。.!！]?\s*$/,
    closeQuote: /[”"’'）)\]】」』]/,
    ackLead: /^(?:好的?|好|明白了?|没问题|当然|可以|收到|了解|嗯)[，,。.!！]\s*/,
    metaSkip: /^(?:希望(?:这|以上)|如果需要|还有(?:什么|别的)|需要我(?:帮你)?)/,
    placeholder: /TODO|TBD|待补|待填|请填写|请补充|填这里|待替换|\[(?:请|待|填|这里|your|YOUR)[^\]]{0,16}\]|【[^】]{0,16}】/
  };

  var BASE_SCORE = { goal: 3, decided: 3, constraint: 2, open: 2, next: 2 };

  /* ---------- 小工具 ---------- */

  function speakerOf(raw) {
    var s = String(raw == null ? '' : raw).replace(/[*_`#>\s]/g, '');
    if (/^(?:用户|我|提问者|提问|Human|User|You|Q)(?:[（(][^）)]*[）)])?$/i.test(s)) return 'user';
    if (/^(?:AI|助手|ChatGPT|GPT|Claude|模型|Assistant|答|A)(?:[（(][^）)]*[）)])?$/i.test(s)) return 'ai';
    return null;
  }

  function splitSentences(text) {
    var out = [];
    var buf = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      buf += ch;
      var split = false;
      if (ch === '。' || ch === '！' || ch === '？' || ch === '!' || ch === '?' || ch === '；' || ch === ';') split = true;
      else if (ch === '.') {
        var next = text[i + 1];
        var prev = text[i - 1] || '';
        if ((next === undefined || /\s/.test(next)) && !/\d/.test(prev)) split = true;
      }
      if (split) {
        while (i + 1 < text.length && RE.closeQuote.test(text[i + 1])) { buf += text[++i]; }
        out.push(buf);
        buf = '';
      }
    }
    if (buf.trim()) out.push(buf);
    return out;
  }

  function cleanSentence(s) {
    var t = String(s == null ? '' : s).trim();
    t = t.replace(/^>\s*/, '');
    t = t.replace(RE.listMarker, '');
    t = t.replace(/\*\*|__|~~|`/g, '');
    t = t.replace(/\s+/g, ' ').trim();
    t = t.replace(RE.ackLead, '');
    return t.trim();
  }

  function textKey(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/[\s\u3000\p{P}\p{S}]/gu, '');
  }

  function classify(text) {
    var m;
    var isQuestion = RE.questionEnd.test(text);
    if ((m = RE.openCue.exec(text)) || (isQuestion && (m = RE.openQ.exec(text)))) {
      return { kind: 'open', cue: m[0] };
    }
    if (isQuestion) return null;
    if ((m = RE.goalCue.exec(text))) return { kind: 'goal', cue: m[0] };
    if ((m = RE.decidedCue.exec(text))) return { kind: 'decided', cue: m[0] };
    if ((m = RE.nextCue.exec(text))) return { kind: 'next', cue: m[0] };
    if ((m = RE.constraintCue.exec(text))) return { kind: 'constraint', cue: m[0] };
    return null;
  }

  /* ---------- 摘候选 ---------- */

  function extractCandidates(raw) {
    var warnings = [];
    var text = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
    var truncated = false;
    if (text.length > MAX_CHARS) {
      text = text.slice(0, MAX_CHARS);
      truncated = true;
      warnings.push('内容超过 ' + MAX_CHARS + ' 字，只扫描了前 ' + MAX_CHARS + ' 字。');
    }

    var lines = text.split('\n');
    var perKindAll = { goal: [], decided: [], constraint: [], open: [], next: [] };
    var seen = new Set();
    var fence = null;
    var speaker = null;
    var scanned = 0;
    var skippedCode = 0;
    var skippedTable = 0;
    var totalBeforeCap = 0;

    for (var li = 0; li < lines.length; li++) {
      var trimmed = lines[li].trim();
      if (!trimmed) continue;

      var fm = RE.fence.exec(trimmed);
      if (fm) {
        if (!fence) fence = fm[1].charAt(0);
        else if (trimmed.indexOf(fence + fence + fence) === 0) fence = null;
        continue;
      }
      if (fence) { skippedCode++; continue; }

      var hm = RE.heading.exec(trimmed);
      if (hm) {
        var hs = speakerOf(hm[1]);
        if (hs) speaker = hs;
        continue;
      }
      if (RE.table.test(trimmed)) { skippedTable++; continue; }
      if (RE.hr.test(trimmed)) continue;

      var content = trimmed;
      var sm = RE.speakerPrefix.exec(content);
      if (sm) {
        var sname = speakerOf(sm[1]);
        if (sname) speaker = sname;
        content = content.slice(sm[0].length);
      }
      content = content.replace(/^>\s*/, '');
      if (!content) continue;

      var sentences = splitSentences(content);
      for (var si = 0; si < sentences.length; si++) {
        var sent = cleanSentence(sentences[si]);
        if (sent.length < MIN_LEN) continue;
        if (RE.metaSkip.test(sent)) continue;
        scanned++;

        var isQuestion = RE.questionEnd.test(sent);
        if (speaker === 'ai' && isQuestion) continue; // AI 的反问/澄清句不算待办

        var cls = classify(sent);
        if (!cls) continue;

        var key = textKey(sent);
        if (!key || key.length < 4 || seen.has(key)) continue;
        seen.add(key);

        var score = BASE_SCORE[cls.kind];
        if (speaker === 'user') score += 2;
        else if (speaker === 'ai') score -= 1;
        if (sent.length >= 12 && sent.length <= 120) score += 1;
        if (sent.length > 200) score -= 1;

        perKindAll[cls.kind].push({
          kind: cls.kind,
          text: sent,
          line: li + 1,
          speaker: speaker,
          cue: cls.cue,
          score: score,
          key: key
        });
        totalBeforeCap++;
      }
    }

    var candidates = [];
    var perKind = {};
    var dropped = {};
    for (var k = 0; k < KIND_ORDER.length; k++) {
      var kind = KIND_ORDER[k];
      var arr = perKindAll[kind].slice().sort(function (a, b) {
        return b.score - a.score || a.line - b.line;
      });
      var kept = arr.slice(0, MAX_PER_KIND).sort(function (a, b) { return a.line - b.line; });
      perKind[kind] = kept.length;
      dropped[kind] = arr.length - kept.length;
      for (var j = 0; j < kept.length; j++) candidates.push(kept[j]);
    }
    candidates.sort(function (a, b) { return a.line - b.line; });
    for (var ci = 0; ci < candidates.length; ci++) {
      candidates[ci].id = 'c' + (ci + 1);
      delete candidates[ci].key;
      delete candidates[ci].score;
    }

    return {
      candidates: candidates,
      stats: {
        lines: lines.length,
        sentences: scanned,
        perKind: perKind,
        dropped: dropped,
        totalBeforeCap: totalBeforeCap,
        truncated: truncated,
        skippedCode: skippedCode,
        skippedTable: skippedTable
      },
      warnings: warnings
    };
  }

  /* ---------- 交接单 ---------- */

  function emptyFields() {
    return { goal: '', decided: '', constraint: '', open: '', next: '' };
  }

  function normalizeFields(fields) {
    var src = fields && typeof fields === 'object' ? fields : {};
    var out = {};
    for (var i = 0; i < KIND_ORDER.length; i++) {
      var k = KIND_ORDER[i];
      out[k] = typeof src[k] === 'string' ? src[k] : '';
    }
    return out;
  }

  function toLines(value) {
    var parts = String(value == null ? '' : value).replace(/\r\n?/g, '\n').split('\n');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var s = parts[i].replace(/^\s*(?:[-*•·]|\d{1,3}[.、)）])\s+/, '').trim();
      if (s) out.push(s);
    }
    return out;
  }

  function fillFields(candidates, selectedIds) {
    var sel = new Set(selectedIds || []);
    var out = emptyFields();
    var seen = {};
    var arr = Array.isArray(candidates) ? candidates : [];
    for (var i = 0; i < arr.length; i++) {
      var c = arr[i];
      if (!c || !sel.has(c.id) || !Object.prototype.hasOwnProperty.call(out, c.kind)) continue;
      if (seen[c.id]) continue;
      seen[c.id] = true;
      out[c.kind] = out[c.kind] ? out[c.kind] + '\n' + c.text : c.text;
    }
    return out;
  }

  var BRIEF_RULES = [
    '【对话交接单】',
    '你接手一件还在进行的工作。先读完这张单，再开始。',
    '',
    '交接规则：',
    '- 以这张单为准；单里没写的事，不要自行假设，先问我。',
    '- 「还没定的问题」不是决定，别替我拍板。',
    '- 单里说「已定」的，不要再问一遍；要改先告诉我代价。',
    '- 我没说「已完成」的，就当作还没完成。',
    ''
  ];

  var BRIEF_SECTIONS = [
    { key: 'goal', title: '一、这次要完成什么', bullet: false, empty: '（本单未写：先问我要做成什么。）' },
    { key: 'decided', title: '二、已经定下的事（不要再问，不要擅自改）', bullet: true, empty: '（本单未写：不要假设已有定论。）' },
    { key: 'constraint', title: '三、必须守住的约束', bullet: true, empty: '（本单未写：先问我有什么限制。）' },
    { key: 'open', title: '四、还没定的问题（先问我，别替我拍板）', bullet: true, empty: '（本单未写：有拿不准的先问我。）' },
    { key: 'next', title: '五、下一步（从这里开始）', bullet: true, empty: '（本单未写：先问我要从哪里开始。）' }
  ];

  function composeBrief(fields) {
    var f = normalizeFields(fields);
    var out = BRIEF_RULES.slice();
    for (var i = 0; i < BRIEF_SECTIONS.length; i++) {
      var sec = BRIEF_SECTIONS[i];
      var items = toLines(f[sec.key]);
      out.push('## ' + sec.title);
      if (!items.length) {
        out.push(sec.empty);
      } else {
        for (var j = 0; j < items.length; j++) out.push((sec.bullet ? '- ' : '') + items[j]);
      }
      out.push('');
    }
    out.push('读完请先用一句话复述：这次要完成什么、已经定了什么、下一步做什么。等我确认后再开始。');
    return out.join('\n');
  }

  function auditFields(fields) {
    var f = normalizeFields(fields);
    var items = [];
    var missing = [];
    var placeholders = [];
    for (var i = 0; i < KIND_ORDER.length; i++) {
      var k = KIND_ORDER[i];
      var lines = toLines(f[k]);
      var ok = lines.length > 0;
      items.push({ key: k, label: KIND_META[k].label, ok: ok, note: ok ? '' : EMPTY_NOTES[k] });
      if (!ok) missing.push(KIND_META[k].short);
      for (var j = 0; j < lines.length; j++) {
        var m = RE.placeholder.exec(lines[j]);
        if (m) placeholders.push(m[0]);
      }
    }
    var unique = [];
    for (var p = 0; p < placeholders.length; p++) {
      if (unique.indexOf(placeholders[p]) < 0) unique.push(placeholders[p]);
    }
    var placeholderNote = unique.length
      ? '还有像「' + unique.slice(0, 3).join('」「') + '」这样的待填字样，发出去前换掉。'
      : '';
    items.push({ key: 'placeholder', label: '占位符', ok: unique.length === 0, note: placeholderNote });
    return {
      items: items,
      filled: KIND_ORDER.length - missing.length,
      total: KIND_ORDER.length,
      missing: missing,
      placeholders: unique,
      placeholderNote: placeholderNote
    };
  }

  /* ---------- 示例对话 ---------- */

  var SAMPLE = [
    '我：我想给实验室的新同学做一次 30 分钟的入门分享，主题是「怎么用 AI 读论文」。周六晚上前要定下全部内容。',
    'ChatGPT：这个目标很具体。先定主线，再排时间，会比较好推进。你希望主线怎么走？',
    '我：决定用「三步读论文法」做主线：先看摘要和图表，再拆方法，最后列 3 个没看懂的问题。',
    'ChatGPT：好，三步很清楚。要不要在第 2 步加一个现场用 AI 示范的环节？',
    '我：不要讲模型原理，也不要现场演示写代码，听众多是刚进组的新同学。',
    'ChatGPT：明白，那第 2 步就只展示提问的例子。时间定了吗？',
    '我：时间还没定，是周五下午还是周六上午，等老师回复。',
    'ChatGPT：好的。那幻灯片准备得怎么样了？',
    '我：下一步先做 6 页幻灯片，周三晚上发给自己检查一遍。',
    'ChatGPT：6 页的话，每页大概讲什么？',
    '我：第 1 页是标题和自我介绍，第 2 页讲为什么要用 AI 读论文，第 3 到第 5 页讲三步法，第 6 页放一句总结。',
    'ChatGPT：可以。示例论文选哪篇？',
    '我：示例论文就用实验室 2024 年那篇短论文，不另外找。',
    'ChatGPT：那标题呢？',
    '我：我决定标题叫「让 AI 当你的读论文搭子」。',
    'ChatGPT：还有别的要求吗？',
    '我：PPT 必须用实验室的老模板，不能用花哨的模板。',
    '我：哦对，要不要留 5 分钟提问，等问完老师再定。',
    'ChatGPT：没问题。需要我帮你写幻灯片内容吗？',
    '我：不用，你先帮我把这三步法的每一步写一句给新同学看的解释。',
    'ChatGPT：好的，下面是三步法的解释……'
  ].join('\n');

  return {
    KIND_ORDER: KIND_ORDER,
    KIND_META: KIND_META,
    MAX_CHARS: MAX_CHARS,
    MAX_PER_KIND: MAX_PER_KIND,
    SAMPLE: SAMPLE,
    extractCandidates: extractCandidates,
    emptyFields: emptyFields,
    normalizeFields: normalizeFields,
    fillFields: fillFields,
    composeBrief: composeBrief,
    auditFields: auditFields,
    toLines: toLines
  };
});

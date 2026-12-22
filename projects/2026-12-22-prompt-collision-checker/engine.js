/*
 * 提示词对撞台 · 检查引擎
 * 纯函数、零依赖：浏览器里挂到 window.PromptCollision，Node 里 module.exports。
 * 只做字面规则检查：找出可能互相打架的规矩、重复的规矩、还没填的占位符。
 * 不调用模型、不联网、不评判提示词好坏，也不改动用户原文。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PromptCollision = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_RULES = 400;

  var CATS = {
    format: { label: '输出格式', order: 10 },
    length: { label: '详简要求', order: 20 },
    bounds: { label: '字数上下限', order: 30 },
    language: { label: '回答语言', order: 40 },
    address: { label: '称呼用户', order: 50 },
    emoji: { label: '表情符号', order: 60 },
    clarify: { label: '先问还是直接答', order: 70 },
    citation: { label: '是否给出来源', order: 80 },
    duplicate: { label: '重复的规矩', order: 90 },
    placeholder: { label: '还没填的占位符', order: 100 }
  };

  var FORMAT_LABELS = { json: 'JSON', table: '表格', list: '列表', plain: '纯文本', xml: 'XML' };

  var FORMAT_TOKEN = {
    json: 'JSON(?:\\s*(?:格式|对象|结构|输出|回复|回答))?',
    table: '(?:Markdown\\s*|md\\s*)?表格(?:形式|格式)?|表格式',
    list: '(?:Markdown\\s*)?(?:列表|分点(?:列|作答|回答|输出)?|要点式|编号列表|项目符号)',
    plain: '纯文本|纯文字|无格式|plain\\s*text',
    xml: 'XML(?:\\s*标签)?'
  };

  var NEG_PREFIX = '(?:不要|不得|禁止|不能|千万|(?<!别)别|勿|避免|无需|不用|不必|不许|不准|切勿|切忌|拒绝)';

  var FORMAT_REGEX_CACHE = {};
  function formatRegexes(fmt) {
    if (FORMAT_REGEX_CACHE[fmt]) return FORMAT_REGEX_CACHE[fmt];
    var token = FORMAT_TOKEN[fmt];
    var rx = {
      pos: new RegExp('(?:用|使用|以|输出|返回|回复|回答|作答|采用|做成|整理成|整理为|呈现为|呈现成|给出|转成|转换为|写成|改成|统一为|统一成|统一用|一律用|只用|仅用|只输出|只返回|只给|必须用|必须|务必|请用|需要|要用|格式为|格式是)[^。；;，,\\n]{0,8}(?:' + token + ')', 'i'),
      posTail: new RegExp('(?:' + token + ')\\s*(?:格式)?\\s*(?:输出|返回|呈现|作答)', 'i'),
      neg: new RegExp(NEG_PREFIX + '[^。；;，,\\n]{0,24}?(?:' + token + ')', 'i')
    };
    FORMAT_REGEX_CACHE[fmt] = rx;
    return rx;
  }

  function mask(text, regexes) {
    var out = text;
    for (var i = 0; i < regexes.length; i++) {
      out = out.replace(regexes[i], function (m) { return '□'.repeat(m.length); });
    }
    return out;
  }

  function clip(s, max) {
    max = max || 140;
    if (s.length <= max) return s;
    return s.slice(0, max - 1) + '…';
  }

  /* ---------------- 解析：把提示词切成一条条「规矩句」 ---------------- */
  function parseRules(input) {
    var text = String(input == null ? '' : input).replace(/\r\n?/g, '\n');
    var lines = text.split('\n');
    var rules = [];
    var inFence = false;
    var fencedLines = 0;
    var truncated = false;

    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i];
      var t = raw.trim();

      if (/^(```|~~~)/.test(t)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) {
        fencedLines++;
        continue;
      }
      if (!t) continue;
      if (/^#{1,6}\s/.test(t)) continue;
      if (/^(?:示例|例子|例如|比如|反例|比方说|例)\s*[：:]/.test(t)) continue;
      if (/^[|\s:\-—–]+$/.test(t)) continue;

      var cleaned = t.replace(/^(?:[-*+•·]\s+|\d+[.、)）]\s*|（\d+）\s*|\(\d+\)\s*)/, '');
      if (!cleaned) continue;

      var parts = cleaned.split(/([。；;！!？?]+)/);
      for (var j = 0; j < parts.length; j += 2) {
        var seg = (parts[j] || '').trim();
        var sep = parts[j + 1] || '';
        if (!seg) continue;
        if (/[？?]/.test(sep)) continue; // 问句不是规矩
        if (seg.replace(/\s+/g, '').length < 3) continue;
        if (rules.length >= MAX_RULES) {
          truncated = true;
          break;
        }
        rules.push({ id: 'r' + (rules.length + 1), line: i + 1, text: seg });
      }
      if (truncated) break;
    }

    return { rules: rules, fencedLines: fencedLines, truncated: truncated };
  }

  /* ---------------- 每条规矩句里各特征的有无 ---------------- */
  function extractFeatures(rule) {
    var text = rule.text;
    var f = {
      formats: {}, bannedFormats: {},
      brief: false, detailed: false,
      bounds: [],
      zh: false, en: false,
      polite: false, informal: false,
      emojiPos: false, emojiNeg: false,
      ask: false, direct: false,
      cite: false, citeNeg: false
    };

    // —— 输出格式 ——
    var negMasks = [];
    Object.keys(FORMAT_TOKEN).forEach(function (fmt) {
      var rx = formatRegexes(fmt);
      if (rx.neg.test(text)) {
        f.bannedFormats[fmt] = true;
        negMasks.push(new RegExp(rx.neg.source, 'gi'));
      }
    });
    var maskedFormat = mask(text, negMasks);
    Object.keys(FORMAT_TOKEN).forEach(function (fmt) {
      var rx = formatRegexes(fmt);
      if (rx.pos.test(maskedFormat) || rx.posTail.test(maskedFormat)) f.formats[fmt] = true;
    });

    // —— 详简 ——
    var lenNeg = /(?:不要|不必|无需|不用|(?<!别)别|勿|禁止|避免)[^。；;，,\n]{0,4}(?:详细|展开|解释|说明)(?:地)?(?:展开|解释|说明|讲|写|阐述|回答)?/g;
    var maskedLen = mask(text, [lenNeg]);
    f.brief = /(?:简洁|简短|简明|精炼|扼要|言简意赅|只给结论|只给答案|只输出结论|直接给结论|不要解释|无需解释|不必解释|不要展开|不必展开|不展开|不要详细|不用详细|一句话(?:回答|概括|总结)?|力求简短|尽量简短|尽量简洁|尽可能简短|越短越好|控制篇幅)/.test(text);
    f.detailed = /(?:详细|详尽|展开(?:说明|解释|阐述|写|讲)?|完整(?:说明|解释|阐述|呈现)|逐步(?:说明|解释|推导|分析)|一步步|深入(?:分析|解释|说明)|透彻|全面(?:阐述|分析|说明)|尽量详细|越详细越好|长篇|尽可能长|多写一点|多写些)/.test(maskedLen);

    // —— 字数上下限 ——
    f.bounds = parseBounds(text);

    // —— 回答语言 ——
    var langNeg = [/(?:不要|不得|禁止|不能|不用|无需|不必|避免|(?<!别)别|勿)[^。；;，,\n]{0,8}(?:出现|使用|用|夹杂|说|写)?\s*(?:英文|英语|中文)/g];
    var maskedLang = mask(text, langNeg);
    f.zh = /(?:(?:只用|仅用|必须用|统一用|一律用|用|使用|以|说)\s*(?:简体|繁体)?中文|中文(?:回答|输出|回复|作答|交流|呈现)|简体中文|繁体中文|中文为主|全中文|中文优先)/.test(maskedLang);
    f.en = /(?:(?:只用|仅用|必须用|统一用|一律用|用|使用|以|说)\s*(?:纯)?(?:英文|英语)|(?:英文|英语)(?:回答|输出|回复|作答)|英文为主|全英文|纯英文|English\s+only|in\s+English)/i.test(maskedLang);

    // —— 称呼用户 ——
    f.polite = /[“"'「『]您[”"'」』]|(?:称呼|称|敬称)用户?为?[“"'「『]?您|(?:用|使用)[“"'「『]?您[”"'」』]?\s*(?:来)?(?:称呼|相称)|以[“"'「『]?您[”"'」』]?(?:称呼|相称)|对用户(?:称|用)[“"'「『]?您/.test(text);
    f.informal = /[“"'「『]你[”"'」』]|(?:称呼|称|敬称)用户?为?[“"'「『]?你(?![们])|(?:用|使用)[“"'「『]?你[”"'」』]?\s*(?:来)?(?:称呼|相称)|以[“"'「『]?你[”"'」』]?(?:称呼|相称)|对用户(?:称|用)[“"'「『]?你/.test(text);

    // —— 表情符号 ——
    var emojiNegRe = /(?:不要|不得|禁止|不能|千万|(?<!别)别|勿|避免|无需|不用|不必|不许|不准|切勿|切忌)[^。；;，,\n]{0,10}(?:emoji|表情符号|表情|颜文字)/i;
    f.emojiNeg = emojiNegRe.test(text);
    var maskedEmoji = text.replace(new RegExp(emojiNegRe.source, 'gi'), function (m) { return '□'.repeat(m.length); });
    f.emojiPos = /(?:用|使用|加上|配上|带|加|多使用|多用|适当(?:使用|用|加)?|可以(?:用|加)?|允许(?:用|加)?)[^。；;，,\n]{0,8}(?:emoji|表情符号|表情|颜文字)/i.test(maskedEmoji);

    // —— 先问还是直接答 ——
    f.direct = /(?:直接(?:回答|给答案|给出答案|给结论|输出|作答|回复|说)|(?:不要|不用|无需|不必|(?<!别)别)[^。；;，,\n]{0,6}(?:反问|提问|追问|询问|问我|向用户提问|问用户))/.test(text);
    var askNeg = [/(?:不要|不用|无需|不必|不能|禁止|避免|(?<!别)别)[^。；;，,\n]{0,8}(?:反问|提问|追问|询问|问我|向用户提问|确认|澄清)/g];
    var maskedAsk = mask(text, askNeg);
    f.ask = /(?:(?:先|务必先|必须先|要先|请先|优先|主动)[^。；;，,\n]{0,8}(?:提问|问我|询问|确认|澄清|反问)|(?:遇到|如果|若|当|凡是)?[^。；;，,\n]{0,8}(?:不确定|不清楚|信息不足|信息不够|需求不明确|有歧义|拿不准)[^。；;，,\n]{0,14}(?:先|要|请|主动|务必)?[^。；;，,\n]{0,6}(?:问|提问|问我|询问|确认|澄清)|(?:有疑问|拿不准)[^。；;，,\n]{0,6}(?:先)?(?:问|提问|确认|澄清))/.test(maskedAsk);

    // —— 要不要给出处 / 引用 ——
    var citeNegList = [
      /(?:不要|不得|禁止|不能|(?<!别)别|勿|避免|切勿)[^。；;，,\n]{0,6}(?:编造|虚构|伪造|臆造|杜撰|胡编|猜测)[^。；;，,\n]{0,6}(?:出处|来源|链接|引用|文献|资料)/g,
      /(?:不要|不得|禁止|不能|不许|(?<!别)别|勿|避免|无需|不用|不必)[^。；;，,\n]{0,10}(?:标注|标明|注明|给出|给|附上|附加|带上|加上|加|列|写)?\s*(?:出处|来源|引用|链接|参考文献|参考资料)/g
    ];
    // 先把「不要编造来源」整段遮掉，再把「不要给出处」算否定引用；两者不是一回事
    var maskedCiteNeg = mask(text, [citeNegList[0]]);
    f.citeNeg = new RegExp(citeNegList[1].source).test(maskedCiteNeg);
    var maskedCite = mask(text, citeNegList);
    f.cite = /(?:(?:必须|务必|一定要|要|需要|请|一律|都|应|应当|应该|记得)[^。；;，,\n]{0,10}(?:标注|标明|注明|给出|附上|带上|加上|列出|提供|引用|附|加|写)[^。；;，,\n]{0,6}(?:出处|来源|引用|链接|参考资料|文献|依据)|(?:标注|标明|注明|引用|附上|给出)[^。；;，,\n]{0,6}(?:出处|来源|引用|链接|参考资料|文献|依据))/.test(maskedCite);

    return f;
  }

  function parseBounds(text) {
    var list = [];
    var seen = {};
    function add(kind, numStr, unit) {
      var n = parseInt(numStr, 10);
      if (!isFinite(n) || n <= 0) return;
      var u = unit.toLowerCase();
      if (u === 'token') u = 'token';
      var key = kind + '|' + n + '|' + u;
      if (seen[key]) return;
      seen[key] = true;
      list.push({ kind: kind, value: n, unit: u });
    }
    var re, m;
    re = /(?:不超过|最多|不多于|至多|少于|控制在|限制在|限制为|字数在|字数不超过|字数控制在)\s*(\d+)\s*(?:个)?(字|词|token)/gi;
    while ((m = re.exec(text))) add('max', m[1], m[2]);
    re = /(\d+)\s*(?:个)?(字|词|token)\s*(?:以内|以下|封顶|上限)/gi;
    while ((m = re.exec(text))) add('max', m[1], m[2]);
    re = /(\d+)\s*[-~—–至到]\s*(\d+)\s*(?:个)?(字|词|token)/gi;
    while ((m = re.exec(text))) { add('min', m[1], m[3]); add('max', m[2], m[3]); }
    re = /(?:不少于|至少|不低于|多于|超过|最少|字数不少于|字数至少)\s*(\d+)\s*(?:个)?(字|词|token)/gi;
    while ((m = re.exec(text))) add('min', m[1], m[2]);
    re = /(\d+)\s*(?:个)?(字|词|token)\s*(?:以上|起步|打底)/gi;
    while ((m = re.exec(text))) add('min', m[1], m[2]);
    return list;
  }

  /* ---------------- 找对撞 ---------------- */
  function makeConflict(category, title, detail, suggestion, a, b) {
    var evidence = [ev(a)];
    if (b && b !== a) evidence.push(ev(b));
    return {
      type: 'conflict',
      category: category,
      title: title,
      detail: detail,
      suggestion: suggestion,
      evidence: evidence
    };
  }

  function ev(rule) {
    return { line: rule.line, text: clip(rule.text, 180) };
  }

  function detectConflicts(rules, feats) {
    var out = [];
    var seen = {};
    function push(category, title, detail, suggestion, a, b) {
      var key = category + '|' + [a.id, b.id].sort().join('|');
      if (seen[key]) return;
      seen[key] = true;
      out.push(makeConflict(category, title, detail, suggestion, a, b));
    }

    var fmtList = Object.keys(FORMAT_LABELS);

    // 1) 两个人各要一种不一样的输出格式
    for (var i = 0; i < fmtList.length; i++) {
      for (var j = i + 1; j < fmtList.length; j++) {
        var fa = fmtList[i], fb = fmtList[j];
        var ra = null, rb = null;
        for (var k = 0; k < rules.length; k++) {
          if (!ra && feats[k].formats[fa]) ra = rules[k];
          if (!rb && feats[k].formats[fb]) rb = rules[k];
        }
        if (ra && rb) {
          push('format', '输出格式对撞：' + FORMAT_LABELS[fa] + ' ↔ ' + FORMAT_LABELS[fb],
            '一条要求用 ' + FORMAT_LABELS[fa] + ' 回答，另一条要求用 ' + FORMAT_LABELS[fb] + ' 回答；同一个回答没法同时只按这两种格式来。',
            '二选一，或写清什么时候用哪种（例如「默认 JSON；只有用户明确要表格时才用表格」）。', ra, rb);
        }
      }
    }

    // 2) 一边要求某格式，另一边明确不要它
    fmtList.forEach(function (fmt) {
      var want = null, ban = null;
      for (var k = 0; k < rules.length; k++) {
        if (!want && feats[k].formats[fmt]) want = rules[k];
        if (!ban && feats[k].bannedFormats[fmt]) ban = rules[k];
      }
      if (want && ban) {
        var same = want === ban ? '（就在同一句里）' : '';
        push('format', '输出格式对撞：要 ' + FORMAT_LABELS[fmt] + '，又不要 ' + FORMAT_LABELS[fmt] + same,
          '一条要求用 ' + FORMAT_LABELS[fmt] + '，另一条却明确不要 ' + FORMAT_LABELS[fmt] + '；模型只能猜听哪一条。',
          '留一个说法；如果只是不想要其中某个部分，就把「不要」写具体（比如「不要用表格，改用分点」）。', want, ban);
      }
    });

    // 3) 详简要求打架（不同规矩句之间）
    var briefRule = null, detailRule = null;
    for (var b = 0; b < rules.length; b++) {
      if (!briefRule && feats[b].brief) briefRule = rules[b];
      if (!detailRule && feats[b].detailed) detailRule = rules[b];
    }
    if (briefRule && detailRule && briefRule.id !== detailRule.id) {
      push('length', '详简要求对撞：要详细 ↔ 要简洁',
        '一条要把内容讲详细、展开，另一条要简洁、少解释；模型只能猜听哪一条。',
        '定一个默认：例如「先给一句话结论，再按需展开」；或写清哪类问题用哪种长度。', briefRule, detailRule);
    }
    // 同一句既「不要详细」又「详细」的情况由 mask 排除；这里补一句内的显式打架（「既要详细又要简洁」）
    for (var s = 0; s < rules.length; s++) {
      if (feats[s].brief && feats[s].detailed && /既要|同时要|既要.*又|又.*又/.test(rules[s].text)) {
        push('length', '详简要求对撞：同一句里既要详细又要简洁',
          '同一句里同时要求展开和精简，模型只能顾一头。',
          '拆成先后两步：先一句结论，再按需展开；或者把其中一条删掉。', rules[s], rules[s]);
        break;
      }
    }

    // 4) 字数上下限打架（同一单位，下限 > 上限）
    for (var x = 0; x < rules.length; x++) {
      for (var y = 0; y < rules.length; y++) {
        feats[x].bounds.forEach(function (lo) {
          if (lo.kind !== 'min') return;
          feats[y].bounds.forEach(function (hi) {
            if (hi.kind !== 'max' || hi.unit !== lo.unit) return;
            if (lo.value > hi.value) {
              push('bounds', '字数上下限打架：至少 ' + lo.value + ' ' + lo.unit + '，却不超过 ' + hi.value + ' ' + hi.unit,
                '一条要求不少于 ' + lo.value + ' ' + lo.unit + '，另一条要求不超过 ' + hi.value + ' ' + hi.unit + '；两个数对不上。',
                '把上限调到不低于下限，或删掉其中一个数字。', rules[x], rules[y]);
            }
          });
        });
      }
    }

    // 5) 回答语言
    var zhRule = null, enRule = null;
    for (var l = 0; l < rules.length; l++) {
      if (!zhRule && feats[l].zh) zhRule = rules[l];
      if (!enRule && feats[l].en) enRule = rules[l];
    }
    if (zhRule && enRule) {
      push('language', '回答语言对撞：中文 ↔ 英文',
        '一条要求用中文回答，另一条要求用英文回答。',
        '二选一；如果要双语，写清什么时候用哪种。', zhRule, enRule);
    }

    // 6) 称呼用户
    var youRule = null, ninRule = null;
    for (var a2 = 0; a2 < rules.length; a2++) {
      if (!youRule && feats[a2].polite) youRule = rules[a2];
      if (!ninRule && feats[a2].informal) ninRule = rules[a2];
    }
    if (youRule && ninRule) {
      push('address', '称呼对撞：用「您」↔ 用「你」',
        '一条要求称呼用户为「您」，另一条要求用「你」。',
        '统一用一种称呼；若分场景，写明按用户来信的称呼来定。', youRule, ninRule);
    }

    // 7) emoji
    var emoYes = null, emoNo = null;
    for (var e = 0; e < rules.length; e++) {
      if (!emoYes && feats[e].emojiPos) emoYes = rules[e];
      if (!emoNo && feats[e].emojiNeg) emoNo = rules[e];
    }
    if (emoYes && emoNo) {
      push('emoji', '表情符号对撞：要用 ↔ 不要用',
        '一条让用 emoji / 表情符号，另一条不让用。',
        '留一个默认；比如「默认不用，用户明确要求时可以加」。', emoYes, emoNo);
    }

    // 8) 先问还是直接答
    var askRule = null, directRule = null;
    for (var q = 0; q < rules.length; q++) {
      if (!askRule && feats[q].ask) askRule = rules[q];
      if (!directRule && feats[q].direct) directRule = rules[q];
    }
    if (askRule && directRule && askRule.id !== directRule.id) {
      push('clarify', '先问还是直接答对撞',
        '一条要求遇到不确定先问用户，另一条要求直接回答、不要反问。',
        '写明先后顺序：信息不足时先问；信息够了就直接答，不要反复确认。', askRule, directRule);
    }

    // 9) 要不要给出来源
    var citeYes = null, citeNo = null;
    for (var c = 0; c < rules.length; c++) {
      if (!citeYes && feats[c].cite) citeYes = rules[c];
      if (!citeNo && feats[c].citeNeg) citeNo = rules[c];
    }
    if (citeYes && citeNo) {
      push('citation', '来源对撞：要标出处 ↔ 不要给出处',
        '一条要求标注出处 / 来源，另一条不让给出处或引用。',
        '想清楚是「不要编造来源」还是「不要给来源」；前者应写成「有依据才标，没有就直说」。', citeYes, citeNo);
    }

    return out;
  }

  /* ---------------- 重复的规矩 ---------------- */
  function normalizeRule(text) {
    var s = String(text).toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
    var prev = null;
    while (prev !== s) {
      prev = s;
      s = s.replace(/^(?:请|必须|务必|一定要|要|一律|始终|总是|尽量|尽可能|应该|应当|需要|一定|千万|切记|麻烦|烦请)+/u, '');
    }
    return s;
  }

  function bigrams(s) {
    var set = {};
    for (var i = 0; i < s.length - 1; i++) set[s.slice(i, i + 2)] = true;
    return set;
  }

  function jaccard(a, b) {
    var A = bigrams(a), B = bigrams(b);
    var inter = 0, uni = 0;
    Object.keys(A).forEach(function (k) { if (B[k]) inter++; });
    Object.keys(A).forEach(function () { uni++; });
    Object.keys(B).forEach(function (k) { if (!A[k]) uni++; });
    return uni === 0 ? 0 : inter / uni;
  }

  function detectDuplicates(rules) {
    var out = [];
    var groups = {};
    var groupOrder = [];
    rules.forEach(function (r) {
      var n = normalizeRule(r.text);
      if (n.length < 4) return;
      if (!groups[n]) { groups[n] = []; groupOrder.push(n); }
      groups[n].push(r);
    });
    var used = {};
    groupOrder.forEach(function (n) {
      var g = groups[n];
      if (g.length < 2) return;
      g.forEach(function (r) { used[r.id] = true; });
      out.push({
        type: 'duplicate',
        category: 'duplicate',
        title: '重复的规矩（' + g.length + ' 句几乎一样）',
        detail: '把同一条规矩写了两遍：' + g.map(function (r) { return '第 ' + r.line + ' 行'; }).join('、') + '。除了占字数，多写不会让它更算数。',
        suggestion: '留一句就够；想强调可以只加粗那一句，不必重复写。',
        evidence: g.slice(0, 5).map(ev)
      });
    });

    // 近似重复：字面相似度 ≥ 0.82（长度至少 10 个有效字符）
    var nearUsed = {};
    for (var i = 0; i < rules.length; i++) {
      if (used[rules[i].id] || nearUsed[rules[i].id]) continue;
      var ni = normalizeRule(rules[i].text);
      if (ni.length < 10) continue;
      for (var j = i + 1; j < rules.length; j++) {
        if (used[rules[j].id] || nearUsed[rules[j].id]) continue;
        var nj = normalizeRule(rules[j].text);
        if (nj.length < 10 || ni === nj) continue;
        if (Math.abs(ni.length - nj.length) > Math.max(4, Math.floor(ni.length * 0.25))) continue;
        if (jaccard(ni, nj) >= 0.82) {
          nearUsed[rules[i].id] = true;
          nearUsed[rules[j].id] = true;
          out.push({
            type: 'duplicate',
            category: 'duplicate',
            title: '重复的规矩（换了说法，意思几乎一样）',
            detail: '两句字面非常接近，可能是在重复同一条要求。',
            suggestion: '留一句就够，把篇幅省给真正需要的规矩。',
            evidence: [ev(rules[i]), ev(rules[j])]
          });
          break;
        }
      }
    }
    return out;
  }

  /* ---------------- 还没填的占位符 ---------------- */
  function isPlaceholderInner(inner) {
    if (/^[XxＸ]+$/.test(inner)) return true;
    return /(?:填|输入|你的|您的|XX|xx|待|请|姓名|名称|公司|产品|行业|目标|受众|角色|主题|日期|时间|地点|人名|标题|关键词|字数|风格|语气|数量|链接|城市|国家|版本|客户|项目|作者|岗位|学校|专业|学科)/.test(inner);
  }

  function detectPlaceholders(rules) {
    var map = {};
    var order = [];
    function hit(label, rule) {
      if (!map[label]) { map[label] = { count: 0, first: rule }; order.push(label); }
      map[label].count++;
    }
    rules.forEach(function (r) {
      var m;
      var re1 = /\{\{\s*([^{}\n]{1,40}?)\s*\}\}/g;
      while ((m = re1.exec(r.text))) hit('{{' + m[1] + '}}', r);
      var re2 = /【([^】\n]{1,24})】/g;
      while ((m = re2.exec(r.text))) {
        if (isPlaceholderInner(m[1])) hit('【' + m[1] + '】', r);
      }
      var re3 = /\[(?:请?填写|请?输入|待填|填入)[^\]\n]{0,20}\]/g;
      while ((m = re3.exec(r.text))) hit(m[0], r);
      var re4 = /\b(?:TODO|TBD|FIXME)\b/g;
      while ((m = re4.exec(r.text))) hit(m[0], r);
      var re5 = /[XxＸ]{3,}/g;
      while ((m = re5.exec(r.text))) hit('XXX', r);
    });
    return order.map(function (label) {
      var info = map[label];
      return {
        type: 'placeholder',
        category: 'placeholder',
        title: '还没填的占位符：' + label,
        detail: '这里留着可替换的空位（出现 ' + info.count + ' 次）。直接发出去，模型会把它当字面内容。',
        suggestion: '换成你的实际内容；用不上的话就把这个空位连同提示语一起删掉。',
        evidence: [ev(info.first)]
      };
    });
  }

  /* ---------------- 总入口 ---------------- */
  function emptyStats(text) {
    var s = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    return { chars: s.replace(/\s+/g, '').length, lines: s.trim() ? s.split('\n').length : 0, rules: 0, fencedLines: 0, truncated: false };
  }

  function analyze(input) {
    var text = String(input == null ? '' : input).replace(/\r\n?/g, '\n');
    var stats = emptyStats(text);
    if (!text.trim()) {
      return { ok: false, error: '先贴一段提示词，再点「检查对撞」。', stats: stats, findings: [] };
    }
    var parsed = parseRules(text);
    stats.rules = parsed.rules.length;
    stats.fencedLines = parsed.fencedLines;
    stats.truncated = parsed.truncated;
    if (!parsed.rules.length) {
      return {
        ok: false,
        error: parsed.fencedLines
          ? '只找到代码块，没有找到可以检查的规矩句。把提示词正文贴出来（代码块里的内容会被当作示例跳过）。'
          : '没有找到可以检查的规矩句：把写给 AI 的要求贴出来，空行、标题、问句和示例行不会计入。',
        stats: stats,
        findings: []
      };
    }

    var rules = parsed.rules;
    var feats = rules.map(extractFeatures);
    var conflicts = detectConflicts(rules, feats);
    var duplicates = detectDuplicates(rules);
    var placeholders = detectPlaceholders(rules);

    var findings = conflicts.concat(duplicates, placeholders);
    findings.forEach(function (f) {
      f._line = f.evidence.length ? f.evidence[0].line : 0;
      f._order = CATS[f.category] ? CATS[f.category].order : 999;
    });
    findings.sort(function (a, b) { return a._line - b._line || a._order - b._order; });
    findings.forEach(function (f, idx) {
      f.id = 'f' + (idx + 1);
      delete f._line;
      delete f._order;
      f.categoryLabel = CATS[f.category] ? CATS[f.category].label : f.category;
    });

    var counts = { conflict: 0, duplicate: 0, placeholder: 0 };
    findings.forEach(function (f) { if (counts[f.type] !== undefined) counts[f.type]++; });

    return {
      ok: true,
      error: null,
      stats: stats,
      counts: counts,
      findings: findings
    };
  }

  /* ---------------- 纯文本回执（方便复制给同事或贴进笔记） ---------------- */
  function formatReport(result) {
    if (!result || !result.ok) {
      return '【提示词对撞台】没有检查：' + ((result && result.error) || '输入为空。');
    }
    var c = result.counts || { conflict: 0, duplicate: 0, placeholder: 0 };
    var s = result.stats || {};
    var lines = [];
    lines.push('【提示词对撞台】回执（只做字面检查，不评判提示词好坏，也不调用模型）');
    lines.push('非空白字符 ' + s.chars + ' · 规矩 ' + s.rules + ' 条 → 对撞 ' + c.conflict + ' 处 · 重复 ' + c.duplicate + ' 组 · 待填 ' + c.placeholder + ' 处');
    lines.push('--------');
    if (!result.findings.length) {
      lines.push('这次没发现字面对撞、重复或待填项。没有对撞不等于提示词一定好，只说明这几类字面问题没抓到。');
    }
    var currentType = null;
    var typeLabel = { conflict: '对撞', duplicate: '重复', placeholder: '待填' };
    var typeMark = { conflict: '✗', duplicate: '△', placeholder: '○' };
    result.findings.forEach(function (f, i) {
      if (f.type !== currentType) { currentType = f.type; lines.push(''); }
      lines.push(typeMark[f.type] + ' ' + typeLabel[f.type] + ' ' + (i + 1) + '｜' + f.title);
      f.evidence.forEach(function (e) {
        lines.push('  第 ' + e.line + ' 行：' + e.text);
      });
      lines.push('  说明：' + f.detail);
      lines.push('  怎么改：' + f.suggestion);
    });
    lines.push('');
    lines.push('--------');
    lines.push('提醒：只核对字面。同义改写、上下文里的例外、示例里的规矩可能漏检或误报；每条都请你自己判断。');
    return lines.join('\n');
  }

  return {
    analyze: analyze,
    parseRules: parseRules,
    formatReport: formatReport,
    // 暴露内部小工具给测试用
    _internal: {
      extractFeatures: extractFeatures,
      normalizeRule: normalizeRule,
      jaccard: jaccard,
      parseBounds: parseBounds,
      isPlaceholderInner: isPlaceholderInner,
      CATS: CATS,
      FORMAT_LABELS: FORMAT_LABELS,
      MAX_RULES: MAX_RULES
    }
  };
});

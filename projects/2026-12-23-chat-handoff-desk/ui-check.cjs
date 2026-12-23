'use strict';
/*
 * ui-check.cjs — 本机 Chrome headless 的真实交互验收（零第三方依赖）
 * 用法：node ui-check.cjs
 * 做的事：起一个只监听 127.0.0.1 的静态服务 → 启动本机 Chrome headless（原生 CDP）
 * → 点示例、勾选、填栏、改字、生成、自检、复制与回退、XSS、清空、Ctrl+Enter
 * → 320–1440 px 无横向溢出 → 存 preview-desktop.png / preview-mobile.png。
 * Chrome 路径可用 CHROME_PATH 环境变量覆盖。结束后删除临时 profile。
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');

const DIR = __dirname;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  const cands = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  throw new Error('找不到 Chrome/Edge，请设置 CHROME_PATH');
}

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/') { res.writeHead(302, { Location: '/index.html' }); res.end(); return; }
      const file = path.join(DIR, path.normalize(u.pathname).replace(/^([\\/])+/, ''));
      if (!file.startsWith(DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = new Map();
    this.requests = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (p) { this.pending.delete(msg.id); msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result); }
      } else if (msg.method) {
        const list = this.handlers.get(msg.method);
        if (list) for (const fn of list) fn(msg.params);
      }
    });
  }
  on(method, fn) { if (!this.handlers.has(method)) this.handlers.set(method, []); this.handlers.get(method).push(fn); }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); } }, 30000);
    });
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('page exception: ' + ((d.exception && d.exception.description) || d.text));
    }
    return r.result && r.result.value;
  }
  // 真实鼠标点击（CDP Input 域）：用于剪贴板这类需要「可信用户手势」的路径
  async realClick(selector) {
    const p = await this.evaluate(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) return null; n.scrollIntoView({ block: 'center', inline: 'center' }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!p) throw new Error('realClick: no element ' + selector);
    await sleep(120);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  }
}

const failures = [];
let passed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('  ok   ' + name); }
  else { failures.push(name + (detail ? ' — ' + detail : '')); console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')); }
}
function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), 'actual=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected));
}

(async () => {
  const server = await startServer();
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const profileDir = fs.mkdtempSync(path.join(DIR, '.chrome-profile-'));
  const chrome = spawn(findChrome(), [
    '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profileDir,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--disable-extensions', '--disable-background-networking', '--disable-sync',
    '--disable-component-update', '--disable-features=Translate,MediaRouter,OptimizationHints',
    '--window-size=1440,1000', 'about:blank'
  ], { stdio: 'ignore' });

  let cdp = null;
  try {
    // 1. 等 DevToolsActivePort 并连接页面目标
    let portFile = null;
    for (let i = 0; i < 150; i++) {
      const f = path.join(profileDir, 'DevToolsActivePort');
      if (fs.existsSync(f)) { const txt = fs.readFileSync(f, 'utf8').trim(); if (txt.split(/\r?\n/).length >= 2) { portFile = txt; break; } }
      await sleep(100);
    }
    if (!portFile) throw new Error('Chrome 没有写出 DevToolsActivePort');
    const [devPort] = portFile.split(/\r?\n/);
    let pageTarget = null;
    for (let i = 0; i < 50 && !pageTarget; i++) {
      const list = await (await fetch(`http://127.0.0.1:${devPort}/json/list`)).json();
      pageTarget = list.find((t) => t.type === 'page');
      if (!pageTarget) await sleep(100);
    }
    if (!pageTarget) throw new Error('找不到 page target');
    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('CDP WebSocket 连接失败'))); });
    cdp = new CDP(ws);

    const consoleErrors = [];
    const pageErrors = [];
    const allRequests = [];
    const badResponses = [];
    cdp.on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error' || p.type === 'assert') consoleErrors.push(p.args.map((a) => a.value || a.description).join(' ')); });
    cdp.on('Runtime.exceptionThrown', (p) => { const d = p.exceptionDetails; pageErrors.push((d.exception && d.exception.description) || d.text); });
    cdp.on('Log.entryAdded', (p) => { if (p.entry && p.entry.level === 'error') consoleErrors.push('log: ' + p.entry.text); });
    cdp.on('Network.requestWillBeSent', (p) => allRequests.push(p.request.url));
    cdp.on('Network.responseReceived', (p) => { if (p.response.status >= 400) badResponses.push(p.response.status + ' ' + p.response.url); });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    try { await cdp.send('Page.bringToFront'); } catch (e) { console.log('  (note) bringToFront: ' + e.message); }
    try { await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch (e) { console.log('  (note) setFocusEmulationEnabled: ' + e.message); }
    try { await cdp.send('Browser.grantPermissions', { origin: baseUrl, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }); } catch (e) { console.log('  (note) grantPermissions: ' + e.message); }
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: baseUrl + '/index.html' });

    let loaded = false;
    for (let i = 0; i < 120; i++) {
      try { loaded = await cdp.evaluate('document.readyState === "complete" && !!window.ChatHandoff && !!document.getElementById("btn-sample")'); } catch (e) { loaded = false; }
      if (loaded) break;
      await sleep(100);
    }
    if (!loaded) throw new Error('页面没有加载完成');
    await sleep(200);

    // 2. 注入测试小帮手（只在本次验证会话里存在）
    await cdp.evaluate(`(() => {
      const $ = (id) => document.getElementById(id);
      const origClip = navigator.clipboard ? navigator.clipboard.writeText : null;
      window.__origExec = document.execCommand;
      window.__t = {
        set(id, v) {
          const n = $(id);
          const proto = n.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(n, v);
          n.dispatchEvent(new Event('input', { bubbles: true }));
        },
        click(sel) { const n = document.querySelector(sel); if (!n) throw new Error('no element: ' + sel); n.click(); },
        state() {
          return {
            title: document.title,
            h1: document.querySelector('h1').textContent,
            candCount: document.querySelectorAll('input[data-cand]').length,
            checked: document.querySelectorAll('input[data-cand]:checked').length,
            groups: Array.from(document.querySelectorAll('.cand-group')).map((g) => ({ cls: g.className, n: g.querySelectorAll('input[data-cand]').length, title: g.querySelector('h3').textContent })),
            rowsOn: document.querySelectorAll('.cand.is-on').length,
            selCount: $('sel-count').textContent,
            barHidden: $('cand-bar').hidden,
            note: $('extract-note').textContent,
            fields: Object.fromEntries(['goal', 'decided', 'constraint', 'open', 'next'].map((k) => [k, $('f-' + k).value])),
            brief: $('brief-out').value,
            briefCount: $('brief-count').textContent,
            audit: Array.from(document.querySelectorAll('#audit-list li')).map((li) => ({ cls: li.className, text: li.textContent })),
            auditSum: $('audit-sum').textContent,
            staleHidden: $('stale-note').hidden,
            toast: $('toast').textContent,
            rawLen: $('raw-input').value.length,
            charCount: $('char-count').textContent,
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            dialogOpen: $('copy-dialog').open,
            dialogText: $('dialog-text').value,
            xss: window.XSS === 1 || window.__xss === 1,
            imgCount: document.querySelectorAll('#cand-groups img').length,
            emptyCand: document.querySelectorAll('.cand-empty').length,
            firstMeta: document.querySelector('.cand-meta') ? document.querySelector('.cand-meta').textContent : '',
            metas: Array.from(document.querySelectorAll('.cand-meta')).map((m) => m.textContent),
            aiMeta: document.querySelectorAll('.cand-meta.from-ai').length,
            firstCandText: document.querySelector('.cand-text') ? document.querySelector('.cand-text').textContent : '',
            headingsCount: (document.getElementById('brief-out').value.match(/^## /gm) || []).length
          };
        },
        breakClipboard() {
          navigator.clipboard.writeText = () => Promise.reject(new Error('blocked by test'));
          document.execCommand = () => false;
        },
        restoreClipboard() {
          if (origClip && navigator.clipboard) navigator.clipboard.writeText = origClip;
          document.execCommand = window.__origExec;
        }
      };
      return true;
    })()`);

    const state = () => cdp.evaluate('window.__t.state()');
    const click = async (sel) => { await cdp.evaluate(`window.__t.click(${JSON.stringify(sel)})`); await sleep(140); };
    const setField = async (k, v) => { await cdp.evaluate(`window.__t.set(${JSON.stringify('f-' + k)}, ${JSON.stringify(v)})`); await sleep(40); };

    console.log('▶ 初始状态');
    let s = await state();
    check('标题含「对话交接台」', s.title.includes('对话交接台') && s.h1 === '对话交接台');
    eq('初始没有候选', s.candCount, 0);
    eq('初始候选区是空提示', s.emptyCand, 1);
    check('初始候选栏隐藏', s.barHidden === true);
    check('初始五行输入框为空', Object.values(s.fields).every((v) => v === ''));
    check('初始无交接单', s.brief === '');
    eq('初始自检是空提示', s.audit.length, 1);
    check('初始审计行是 audit-empty', s.audit[0].cls === 'audit-empty');
    eq('初始字数 0 字', s.charCount, '0 字');
    eq('初始无横向溢出', s.overflow <= 0, true);
    check('地址栏 / 预期 origin', allRequests.length >= 2 && allRequests.every((u) => u.startsWith(baseUrl) || u.startsWith('data:')));

    console.log('▶ 空输入点「摘出候选」');
    await click('#btn-extract');
    s = await state();
    check('空输入时提示先贴对话', s.toast.includes('先贴一段旧对话'), s.toast);
    eq('空输入不产生候选', s.candCount, 0);

    console.log('▶ 点「填入示例对话」');
    await click('#btn-sample');
    s = await state();
    eq('示例：10 条候选', s.candCount, 10);
    eq('示例：5 个分组', s.groups.length, 5);
    eq('示例：分组计数', s.groups.map((g) => g.n), [1, 3, 2, 2, 2]);
    eq('示例：分组顺序', s.groups.map((g) => g.title), ['这次要完成什么', '已经定下的事', '必须守住的约束', '还没定的问题', '下一步']);
    check('示例：分组带 k- 类型类名', s.groups.every((g, i) => g.cls.includes('k-' + ['goal', 'decided', 'constraint', 'open', 'next'][i])));
    eq('示例：默认全部勾上', s.checked, 10);
    eq('示例：行数与勾选同步', s.rowsOn, 10);
    eq('示例：已选计数文字', s.selCount, '已选 10 / 10 条');
    eq('示例：候选栏出现', s.barHidden, false);
    check('示例：字数实时更新', s.rawLen > 400 && s.charCount.endsWith('字') && s.charCount !== '0 字', s.charCount);
    check('示例：摘要含 10 条候选', s.note.includes('摘出 10 条候选') && s.note.includes('扫过 21 行'), s.note);
    check('示例：第 1 条来自原文第 1 行且标明是用户说的', s.firstMeta.includes('第 1 行') && s.firstMeta.includes('你说的') && s.firstMeta.includes('线索「'), s.firstMeta);
    check('示例：10 条都有「第 N 行」线索', s.metas.length === 10 && s.metas.every((m) => /第 \d+ 行/.test(m) && m.includes('线索「')));
    eq('示例：没有 AI 说话人标记', s.aiMeta, 0);
    check('示例：第一条候选文本对得上', s.firstCandText.startsWith('我想给实验室的新同学做一次 30 分钟'));
    check('示例：toast 说明已全部勾上', s.toast.includes('摘出 10 条候选'), s.toast);

    console.log('▶ 勾选 / 全选 / 全不选');
    await cdp.evaluate('document.getElementById("pick-c6").click()'); await sleep(100);
    s = await state();
    eq('取消 c6 后剩 9 条勾选', s.checked, 9);
    eq('取消 c6 后行高亮同步', s.rowsOn, 9);
    eq('取消 c6 后计数文字', s.selCount, '已选 9 / 10 条');

    await click('#btn-none');
    s = await state();
    eq('全不选：勾选数 0', s.checked, 0);
    eq('全不选：计数文字', s.selCount, '已选 0 / 10 条');
    await click('#btn-fill');
    s = await state();
    check('一条没勾时点填入：五个栏仍是空的', Object.values(s.fields).every((v) => v === ''));
    check('一条没勾时 toast 提醒', s.toast.includes('一条都没勾'), s.toast);

    await click('#btn-all');
    s = await state();
    eq('全选：10 条都回来', s.checked, 10);
    await cdp.evaluate('document.getElementById("pick-c6").click()'); await sleep(100);
    await click('#btn-fill');
    s = await state();
    eq('填入：goal 1 条', s.fields.goal.split('\n').filter(Boolean).length, 1);
    eq('填入：decided 2 条（去掉了 c6）', s.fields.decided.split('\n').filter(Boolean).length, 2);
    eq('填入：constraint 2 条', s.fields.constraint.split('\n').filter(Boolean).length, 2);
    eq('填入：open 2 条', s.fields.open.split('\n').filter(Boolean).length, 2);
    eq('填入：next 2 条', s.fields.next.split('\n').filter(Boolean).length, 2);
    check('填入：没勾的 c6「示例论文就用…」没有进 decided', !s.fields.decided.includes('示例论文就用'));
    check('填入：goal 来自原文', s.fields.goal.includes('我想给实验室的新同学做一次 30 分钟'));
    check('填入：open 含「要不要留 5 分钟提问」', s.fields.open.includes('要不要留 5 分钟提问'));
    check('填入：toast 显示 9 条', s.toast.includes('已填入 9 条候选'), s.toast);
    eq('填入：候选状态没变（仍 9 勾选）', s.checked, 9);
    check('填入后五个栏的高度随内容长高（没有隐藏的滚动）', (await cdp.evaluate('Array.from(document.querySelectorAll(".field textarea")).filter(function (t) { return t.value && t.scrollHeight > t.clientHeight + 2; }).length')) === 0);

    console.log('▶ 生成交接单 / 自检');
    check('生成前无「已过期」提示', s.staleHidden === true);
    await click('#btn-build');
    s = await state();
    check('brief 以【对话交接单】开头', s.brief.startsWith('【对话交接单】'));
    eq('brief 5 个二级标题', s.headingsCount, 5);
    check('brief 含四条交接规则', s.brief.includes('以这张单为准；单里没写的事，不要自行假设，先问我。') && s.brief.includes('「还没定的问题」不是决定，别替我拍板。') && s.brief.includes('我没说「已完成」的，就当作还没完成。'));
    check('brief 含「下一步先做 6 页幻灯片」', s.brief.includes('- 下一步先做 6 页幻灯片'));
    check('brief 不含没勾的那条', !s.brief.includes('示例论文就用'));
    check('brief 含结束确认句', s.brief.trimEnd().endsWith('等我确认后再开始。'));
    check('brief 字数与文本框一致', s.briefCount === s.brief.length.toLocaleString('zh-CN') + ' 字', s.briefCount);
    eq('自检 6 项（5 栏 + 占位字样）', s.audit.length, 6);
    check('自检 6 项全部通过', s.audit.every((it) => it.cls === 'ok'), JSON.stringify(s.audit));
    check('自检汇总：五栏写了 5 / 5', s.auditSum.includes('五栏写了 5 / 5'), s.auditSum);
    check('生成后无过期提示', s.staleHidden === true);
    check('生成后 toast 提示自检', s.toast.includes('交接单已生成'), s.toast);
    const briefV1 = s.brief;

    console.log('▶ 改字 → 过期提示 → 重新生成');
    await setField('open', s.fields.open + '\n补充：地点也还没定。');
    s = await state();
    check('改字后出现「还是上一版」提示', s.staleHidden === false);
    eq('改字后未重新生成前 brief 不变', s.brief, briefV1);
    await click('#btn-build');
    s = await state();
    check('重新生成后包含新改的内容', s.brief.includes('补充：地点也还没定。'));
    check('重新生成后过期提示收起', s.staleHidden === true);

    console.log('▶ 空栏与占位字样自检');
    await setField('next', '');
    await click('#btn-build');
    s = await state();
    check('清空 next 后该项自检失败', s.audit[4].cls === 'miss' && s.audit[4].text.includes('还没写下一步'), s.audit[4] && s.audit[4].text);
    check('汇总写明还空着下一步', s.auditSum.includes('五栏写了 4 / 5') && s.auditSum.includes('还空着：下一步') && s.auditSum.includes('本单未写'), s.auditSum);
    check('brief 空栏显示「本单未写」', s.brief.includes('## 五、下一步（从这里开始）\n（本单未写：先问我要从哪里开始。）'), s.brief.slice(-260));
    eq('空一栏仍生成 5 段', s.headingsCount, 5);
    await setField('next', '先写目录');
    await setField('goal', '要交一份初稿 TODO');
    await click('#btn-build');
    s = await state();
    check('占位字样项被标出', s.audit[5].cls === 'miss' && s.audit[5].text.includes('TODO'), s.audit[5] && s.audit[5].text);
    check('汇总提醒换掉待填字样', s.auditSum.includes('待填字样'), s.auditSum);
    check('brief 原样保留 TODO 字样', s.brief.includes('- 要交一份初稿 TODO') || s.brief.includes('要交一份初稿 TODO'));

    console.log('▶ 清空重来 + Ctrl+Enter + XSS 文本化');
    await click('#btn-clear');
    s = await state();
    eq('清空：原文清空', s.rawLen, 0);
    eq('清空：候选清空', s.candCount, 0);
    eq('清空：候选区回到空提示', s.emptyCand, 1);
    check('清空：候选栏隐藏', s.barHidden === true);
    check('清空：五个栏清空', Object.values(s.fields).every((v) => v === ''));
    check('清空：brief 清空且字数清空', s.brief === '' && s.briefCount === '');
    eq('清空：自检回到空提示', s.audit.length, 1);
    check('清空：自检空提示是审计占位', s.audit[0].cls === 'audit-empty');
    check('清空：汇总清空', s.auditSum === '');
    check('清空：过期提示隐藏', s.staleHidden === true);
    await click('#btn-extract');
    s = await state();
    check('清空后直接摘：提示先贴对话', s.toast.includes('先贴一段旧对话'));

    const ctrlText = '我：目标是做一个能离线用的核对工具。\n我：必须用单文件实现。\n我：下一步先写页面骨架。';
    await cdp.evaluate(`(() => { window.__t.set('raw-input', ${JSON.stringify(ctrlText)}); document.getElementById('raw-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })); return true; })()`);
    await sleep(220);
    s = await state();
    eq('Ctrl+Enter：摘出 3 条候选', s.candCount, 3);
    eq('Ctrl+Enter：三类各 1 条', s.groups.map((g) => g.n), [1, 1, 1]);
    eq('Ctrl+Enter：默认全勾', s.checked, 3);

    const xssText = '我：必须保留 <img src=x onerror="window.XSS=1"> 并原样显示。\n我：下一步先写 <b>周报</b> 草稿。';
    await cdp.evaluate(`window.__t.set('raw-input', ${JSON.stringify(xssText)})`);
    await click('#btn-extract');
    s = await state();
    eq('XSS：仍然只摘出 2 条候选', s.candCount, 2);
    eq('XSS：候选区没有真的 img 元素', s.imgCount, 0);
    check('XSS：没有执行注入脚本', s.xss === false);
    check('XSS：候选文本原样包含尖括号标签', s.firstCandText.includes('<img src=x onerror="window.XSS=1">'), s.firstCandText);
    await click('#btn-fill');
    await click('#btn-build');
    s = await state();
    check('XSS：生成的 brief 原样保留标签且未执行', s.brief.includes('<img src=x onerror="window.XSS=1">') && s.xss === false);
    check('XSS：<b> 周报 也原样保留', s.brief.includes('先写 <b>周报</b> 草稿'));

    console.log('▶ 复制：成功路径、手动回退弹窗');
    // 先回到完整的示例状态
    await click('#btn-clear');
    await click('#btn-sample');
    await click('#btn-fill');
    await cdp.evaluate('window.__t.set("f-goal", document.getElementById("f-goal").value + "\\n补充：面向刚进组的新同学。")');
    await sleep(60);
    s = await state();
    check('最终示例状态：5 栏都有内容', Object.values(s.fields).every((v) => v.trim().length > 0));
    await click('#btn-build');
    s = await state();
    eq('最终示例：10 条候选全勾', s.checked, 10);
    const finalBrief = s.brief;
    check('最终示例：brief 含补充行', finalBrief.includes('补充：面向刚进组的新同学。'));
    check('最终示例：自检全部通过', s.audit.length === 6 && s.audit.every((it) => it.cls === 'ok'), JSON.stringify(s.audit));
    check('最终示例：brief 文本框停在顶部', (await cdp.evaluate('document.getElementById("brief-out").scrollTop')) === 0);

    const hasClip = await cdp.evaluate('!!(navigator.clipboard && navigator.clipboard.writeText)');
    check('浏览器提供 navigator.clipboard.writeText', hasClip === true);
    await cdp.realClick('#btn-copy');
    await sleep(500);
    s = await state();
    let clipText = null;
    try { clipText = await cdp.evaluate('navigator.clipboard.readText()'); } catch (e) { clipText = 'READ_ERR:' + e.message; }
    console.log('    toast=' + JSON.stringify(s.toast) + ' clipLen=' + (clipText && clipText.length));
    check('复制成功 toast（或已正确回退）', s.toast.includes('已复制') || s.dialogOpen === true, s.toast);
    // Windows 剪贴板会把换行统一成 CRLF，读回时只做换行归一化再逐字比较
    if (s.toast.includes('已复制') && !s.dialogOpen) check('剪贴板读回的内容 == 交接单全文（CRLF 归一后）', String(clipText).replace(/\r\n/g, '\n') === finalBrief, 'clipLen=' + String(clipText).length + ' briefLen=' + finalBrief.length);
    if (s.dialogOpen) { // 极端情况下无剪贴板权限：关掉弹窗继续
      await click('#dialog-close');
      check('回退弹窗可关闭', (await state()).dialogOpen === false);
    }

    await cdp.evaluate('window.__t.breakClipboard()');
    await click('#btn-copy');
    await sleep(400);
    s = await state();
    check('剪贴板被拦且 execCommand 失败：弹出手动复制弹窗', s.dialogOpen === true);
    eq('弹窗里的全文 == 交接单全文', s.dialogText, finalBrief);
    await click('#dialog-select');
    s = await state();
    check('弹窗「全选」toast 提示复制', s.toast.includes('已全选'), s.toast);
    await click('#dialog-close');
    s = await state();
    check('弹窗「关掉」后关闭', s.dialogOpen === false);
    await cdp.evaluate('window.__t.restoreClipboard()');

    console.log('▶ 320–1440 px 响应式检查');
    for (const w of [320, 390, 768, 1024, 1440]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
      await sleep(200);
      const m = await cdp.evaluate('({ over: document.documentElement.scrollWidth - window.innerWidth, sw: document.documentElement.scrollWidth, iw: window.innerWidth, smallBtn: Math.min(...Array.from(document.querySelectorAll(".btn")).filter(b => b.offsetParent !== null).map(b => b.getBoundingClientRect().height)), candWrap: document.querySelectorAll(".cand").length, clippedFields: Array.from(document.querySelectorAll(".field textarea")).filter(function (t) { return t.value && t.scrollHeight > t.clientHeight + 2; }).length })');
      check(`${w}px：无横向溢出（scrollWidth=${m.sw}）`, m.over <= 0, JSON.stringify(m));
      check(`${w}px：按钮高度不小于 30px`, m.smallBtn >= 30, 'minBtnH=' + m.smallBtn);
      check(`${w}px：五个栏的文字没有被框截住`, m.clippedFields === 0, 'clipped=' + m.clippedFields);
    }

    console.log('▶ 全页截图');
    // 桌面全页 1440 宽
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await sleep(200);
    await cdp.evaluate('document.getElementById("toast").classList.remove("show"); window.scrollTo(0, 0); true');
    await sleep(100);
    const metrics = await cdp.send('Page.getLayoutMetrics');
    const cs = metrics.cssContentSize || metrics.contentSize;
    const shotD = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, fromSurface: true, clip: { x: 0, y: 0, width: cs.width, height: cs.height, scale: 1 } });
    const bufD = Buffer.from(shotD.data, 'base64');
    fs.writeFileSync(path.join(DIR, 'preview-desktop.png'), bufD);
    const dw = bufD.readUInt32BE(16), dh = bufD.readUInt32BE(20);
    check('preview-desktop.png 已写出', dw === 1440 && dh > 1500, `${dw}x${dh} ${bufD.length} bytes`);

    // 手机全页 390 宽 @2x
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await sleep(300);
    await cdp.evaluate('window.scrollTo(0, 0); true');
    await sleep(150);
    const metrics2 = await cdp.send('Page.getLayoutMetrics');
    const cs2 = metrics2.cssContentSize || metrics2.contentSize;
    const shotM = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, fromSurface: true, clip: { x: 0, y: 0, width: cs2.width, height: cs2.height, scale: 1 } });
    const bufM = Buffer.from(shotM.data, 'base64');
    fs.writeFileSync(path.join(DIR, 'preview-mobile.png'), bufM);
    const mw = bufM.readUInt32BE(16), mh = bufM.readUInt32BE(20);
    check('preview-mobile.png 已写出（2x 宽 780）', mw === 780 && mh > 3000, `${mw}x${mh} ${bufM.length} bytes`);
    console.log('    desktop ' + dw + 'x' + dh + ', ' + bufD.length + ' bytes; mobile ' + mw + 'x' + mh + ', ' + bufM.length + ' bytes');

    console.log('▶ 网络 / 控制台');
    const external = allRequests.filter((u) => !u.startsWith(baseUrl) && !u.startsWith('data:'));
    console.log('    requests: ' + JSON.stringify(allRequests));
    check('零外部请求（只有本机页面与本地脚本）', external.length === 0, JSON.stringify(external));
    check('没有 4xx/5xx 响应', badResponses.length === 0, JSON.stringify(badResponses));
    check('无 console error', consoleErrors.length === 0, JSON.stringify(consoleErrors));
    check('无未捕获异常', pageErrors.length === 0, JSON.stringify(pageErrors));

    console.log('\n========== UI CHECK: ' + passed + ' passed, ' + failures.length + ' failed ==========');
    if (failures.length) { console.log(failures.join('\n')); process.exitCode = 1; }
  } catch (err) {
    console.error('UI CHECK CRASHED:', err && err.stack || err);
    process.exitCode = 1;
  } finally {
    try { if (cdp && cdp.ws) cdp.ws.close(); } catch (e) {}
    try { chrome.kill(); } catch (e) {}
    await sleep(300);
    try { server.close(); } catch (e) {}
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }); } catch (e) { console.log('cleanup warning: ' + e.message); }
  }
})();

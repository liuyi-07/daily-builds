'use strict';
/*
 * ui-check.cjs — 本机 Chrome headless 的真实交互验收（零第三方依赖，原生 CDP）
 * 用法：node ui-check.cjs
 * 起一个只监听 127.0.0.1 的静态服务 → 启动本机 Chrome headless → 用真实鼠标/键盘事件走一遍：
 * 示例表、改含义/数据集/目标、改文字后的过期提示、重新体检、取消表头、空输入、XSS 文本、
 * 引号 CSV、复制到剪贴板、复制失败的回退弹窗、清空、Ctrl+Enter、无外部请求、320–1440px 无横向溢出、
 * 最后存 preview-desktop.png / preview-mobile.png。结束后删除临时 Chrome profile。
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const DIR = __dirname;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml'
};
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
      const rel = path.normalize(decodeURIComponent(u.pathname)).replace(/^([\\/])+/, '');
      const file = path.join(DIR, rel);
      if (!file.startsWith(DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.nextId = 0; this.pending = new Map(); this.handlers = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
        }
      } else if (msg.method) {
        const list = this.handlers.get(msg.method);
        if (list) for (const fn of list) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); }
      }, 30000);
    });
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('page exception: ' + ((d.exception && d.exception.description) || d.text));
    }
    return r.result ? r.result.value : undefined;
  }
  // 真实鼠标点击（Input 域），走可信用户手势，剪贴板才认
  async click(selector) {
    const p = await this.evaluate(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) return null; n.scrollIntoView({ block: 'center', inline: 'center' }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!p) throw new Error('click: 找不到元素 ' + selector);
    await sleep(140);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  }
  async setValue(selector, value) {
    return this.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('找不到 ' + ${JSON.stringify(selector)}); const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return el.value; })()`);
  }
  async key(modifiers, key, code, vk) {
    await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  }
}

async function waitFor(cdp, expression, label, timeout = 8000) {
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < timeout) {
    try { if (await cdp.evaluate(expression)) return true; } catch (e) { lastErr = e; }
    await sleep(60);
  }
  throw new Error('等待超时：' + (label || expression) + (lastErr ? '（' + lastErr.message + '）' : ''));
}

let server, chrome, cdp, ws, profileDir;
const failures = [];
let passCount = 0;
function check(name, cond, detail) {
  if (cond) { passCount++; console.log('  PASS  ' + name); }
  else { failures.push(name + (detail ? ' — ' + detail : '')); console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}
function section(title) { console.log('\n' + title); }

async function main() {
  if (typeof WebSocket === 'undefined') throw new Error('需要 Node 22+（内置 WebSocket）；当前 ' + process.version);
  server = await startServer();
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  profileDir = fs.mkdtempSync(path.join(DIR, '.chrome-profile-'));
  chrome = spawn(findChrome(), [
    '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profileDir,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--disable-extensions', '--disable-background-networking', '--disable-sync', '--disable-component-update',
    '--disable-features=Translate,MediaRouter,OptimizationHints', '--window-size=1440,1000', 'about:blank'
  ], { stdio: 'ignore' });

  const portFile = path.join(profileDir, 'DevToolsActivePort');
  let devPort = null;
  for (let i = 0; i < 200 && !devPort; i++) {
    if (fs.existsSync(portFile)) {
      const lines = fs.readFileSync(portFile, 'utf8').split(/\r?\n/).filter(Boolean);
      if (lines[0]) devPort = lines[0].trim();
    }
    if (!devPort) await sleep(100);
  }
  if (!devPort) throw new Error('Chrome 没有写出 DevToolsActivePort');

  let pageTarget = null;
  for (let i = 0; i < 60 && !pageTarget; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + devPort + '/json/list')).json();
      pageTarget = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    } catch (e) { /* Chrome 还在起 */ }
    if (!pageTarget) await sleep(150);
  }
  if (!pageTarget) throw new Error('找不到 Chrome 页面 target');

  ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
  });
  cdp = new CDP(ws);

  const networkUrls = [];
  const pageErrors = [];
  cdp.on('Network.requestWillBeSent', (p) => networkUrls.push(p.request.url));
  cdp.on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error' || p.type === 'assert') pageErrors.push('console.' + p.type + ': ' + p.args.map((a) => a.value || a.description || '').join(' ')); });
  cdp.on('Runtime.exceptionThrown', (p) => pageErrors.push('exception: ' + ((p.exceptionDetails.exception && p.exceptionDetails.exception.description) || p.exceptionDetails.text)));
  cdp.on('Log.entryAdded', (p) => { if (p.entry.level === 'error') pageErrors.push('log: ' + p.entry.text + ' ' + (p.entry.url || '')); });

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');
  await cdp.send('Browser.grantPermissions', { origin: baseUrl, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: baseUrl + '/index.html' });
  await waitFor(cdp, `document.readyState === 'complete' && !!window.TablePreflight && document.querySelectorAll('.field').length === 0`, '首屏加载');
  await cdp.send('Page.bringToFront');

  const evalJson = async (expr) => JSON.parse(JSON.stringify(await cdp.evaluate(expr)));
  const chipTexts = () => cdp.evaluate(`Array.from(document.querySelectorAll('#profile-summary .chip')).map(c => c.textContent)`);
  const sheet = () => cdp.evaluate(`document.getElementById('sheet-out').textContent`);
  const reload = async () => {
    await cdp.send('Page.navigate', { url: baseUrl + '/index.html' });
    await waitFor(cdp, `document.readyState === 'complete' && !!window.TablePreflight && document.getElementById('run-btn')`, '重新加载');
    await sleep(150);
  };

  section('1. 首屏');
  check('标题正确', (await cdp.evaluate('document.title')) === '表格预检台 · 先体检字段，再交给 AI 分析');
  check('H1 是「表格预检台」', (await cdp.evaluate(`document.querySelector('h1').textContent.trim()`)) === '表格预检台');
  check('一开始不显示体检和确认单', await cdp.evaluate(`document.getElementById('step-profile').hidden && document.getElementById('step-sheet').hidden`));
  check('初始字数 0 字', (await cdp.evaluate(`document.getElementById('table-count').textContent`)) === '0 字');
  check('初始没有 localStorage/cookie 数据', await cdp.evaluate(`localStorage.length === 0 && document.cookie === ''`));

  section('2. 点「填入示例表格」：自动体检 + 自动出确认单');
  await cdp.click('#sample-btn');
  await waitFor(cdp, `!document.getElementById('step-profile').hidden && document.querySelectorAll('.field').length === 7`, '示例体检渲染');
  const chips0 = await chipTexts();
  check('汇总五个数字正确', JSON.stringify(chips0) === JSON.stringify(['数据行12', '列7', '分隔符制表符（Tab）', '有疑点列5', '已填含义0 / 7']), JSON.stringify(chips0));
  const names0 = await cdp.evaluate(`Array.from(document.querySelectorAll('.fname')).map(n => n.textContent)`);
  check('七列列名与示例一致', JSON.stringify(names0) === JSON.stringify(['订单号', '下单日期', '渠道', '状态', '数量', '金额', '备注']), JSON.stringify(names0));
  const flagCounts = await cdp.evaluate(`Array.from(document.querySelectorAll('.field')).map(f => f.querySelectorAll('.flag').length)`);
  check('每列疑点数量 1,1,1,1,0,0,2', JSON.stringify(flagCounts) === JSON.stringify([1, 1, 1, 1, 0, 0, 2]), JSON.stringify(flagCounts));
  const types0 = await cdp.evaluate(`Array.from(document.querySelectorAll('.ftype')).map(n => n.textContent)`);
  check('列类型徽标（含「文本 · 编号」）', JSON.stringify(types0) === JSON.stringify(['文本 · 编号', '日期', '文本', '整数', '整数', '小数', '文本']), JSON.stringify(types0));
  const s0 = await sheet();
  check('确认单已生成且含规模/分隔符', s0.includes('12 行数据 × 7 列') && s0.includes('分隔符：制表符（Tab）'), s0.slice(0, 100));
  check('未填含义 7 处都写「（未填）」', (s0.match(/（未填）/g) || []).length === 7);
  const section3 = s0.slice(s0.indexOf('三、'), s0.indexOf('四、'));
  check('有检出的疑点清单（三、）', section3.split('\n').filter((l) => /^\d+\. /.test(l)).length === 8);
  check('规则四条/五条与「口径确认」闸门都在', s0.includes('四、给 AI 的规矩') && s0.includes('口径确认') && s0.includes('不要当成 0'));
  check('确认单字数与显示一致', (await cdp.evaluate(`document.getElementById('sheet-count').textContent`)) === s0.length.toLocaleString('zh-CN') + ' 字');
  check('示例预填数据集/目标', (await cdp.evaluate(`document.getElementById('dataset-input').value`)) === '3 月订单明细（示例）' && (await cdp.evaluate(`document.getElementById('goal-input').value`)).includes('各渠道'));
  check('示例没有贴入告警', await cdp.evaluate(`document.getElementById('warning-list').hidden`));
  check('示例后没有「过期」提示', await cdp.evaluate(`document.getElementById('stale-note').hidden`));
  check('「数量」均值按 12 行加权为 1.67（不是 2.5）', (await cdp.evaluate(`document.querySelectorAll('.field')[4].querySelector('.fstats').textContent`)).includes('均值 1.67'));
  check('「状态」的疑点点名两个取值', (await cdp.evaluate(`document.querySelectorAll('.field')[3].querySelector('.flag').textContent`)).includes('「1」和「0」'));

  section('3. 改含义、数据集、目标：确认单即时更新');
  await cdp.setValue('#meaning-4', '1=有效，0=已退款');
  await cdp.setValue('#meaning-1', '订单编号（标识）');
  check('已填含义计数变为 2 / 7', (await chipTexts())[4] === '已填含义2 / 7', (await chipTexts())[4]);
  const s1 = await sheet();
  check('填的口径进了字段清单', s1.includes('| 1=有效，0=已退款 |') && s1.includes('| 订单编号（标识） |'));
  check('未填含义剩 5 处', (s1.match(/（未填）/g) || []).length === 5);
  check('改含义不会点亮「过期」提示', await cdp.evaluate(`document.getElementById('stale-note').hidden`));
  await cdp.setValue('#dataset-input', '2026 年 3 月订单');
  await cdp.setValue('#goal-input', '各渠道有效订单金额？');
  const s2 = await sheet();
  check('数据集名同步进确认单', s2.includes('数据集：2026 年 3 月订单'));
  check('分析目标同步进确认单', s2.includes('我的分析目标：各渠道有效订单金额？'));

  section('4. 改表格文字 → 过期提示 → 重新体检重置含义');
  const sampleTable = await cdp.evaluate(`document.getElementById('table-input').value`);
  await cdp.setValue('#table-input', sampleTable + '\n0048\t2026-03-13\t天猫\t1\t1\t66.00\t');
  check('改表格后出现「过期」提示', await cdp.evaluate(`!document.getElementById('stale-note').hidden && document.getElementById('stale-note').textContent.includes('上一版体检')`));
  await cdp.click('#run-btn');
  await waitFor(cdp, `document.querySelectorAll('.field').length === 7 && document.querySelector('#profile-summary .chip').textContent === '数据行13'`, '重新体检 13 行');
  check('重新体检后过期提示消失', await cdp.evaluate(`document.getElementById('stale-note').hidden`));
  check('新表 13 行；含义重置为 0 / 7', (await chipTexts())[0] === '数据行13' && (await chipTexts())[4] === '已填含义0 / 7', JSON.stringify(await chipTexts()));
  check('用户填的数据集名/目标没有被清掉', (await cdp.evaluate(`document.getElementById('dataset-input').value`)) === '2026 年 3 月订单' && (await cdp.evaluate(`document.getElementById('goal-input').value`)) === '各渠道有效订单金额？');
  check('新确认单是 13 行', (await sheet()).includes('13 行数据 × 7 列'));

  section('5. 取消「第一行是表头」');
  await cdp.click('#header-toggle');
  check('取消勾选后出现过期提示', await cdp.evaluate(`!document.getElementById('stale-note').hidden`));
  await cdp.click('#run-btn');
  await waitFor(cdp, `document.querySelector('#profile-summary .chip').textContent === '数据行14'`, '无表头 14 行');
  const namesNoHeader = await cdp.evaluate(`Array.from(document.querySelectorAll('.fname')).map(n => n.textContent)`);
  check('无表头时列名变成 列1…列7', JSON.stringify(namesNoHeader) === JSON.stringify(['列1', '列2', '列3', '列4', '列5', '列6', '列7']), JSON.stringify(namesNoHeader));
  await cdp.click('#header-toggle');
  await cdp.click('#run-btn');
  await waitFor(cdp, `document.querySelector('#profile-summary .chip').textContent === '数据行13' && document.querySelector('.fname').textContent === '订单号'`, '恢复表头');

  section('6. 空输入提示，再清空重来');
  await cdp.setValue('#table-input', '');
  await cdp.click('#run-btn');
  await waitFor(cdp, `!document.getElementById('input-error').hidden`, '空输入错误提示');
  check('空输入给出可读错误', (await cdp.evaluate(`document.getElementById('input-error').textContent`)).includes('先贴入表格文字'));
  await cdp.click('#clear-btn');
  await sleep(150);
  check('清空后输入框为空、字数 0', (await cdp.evaluate(`document.getElementById('table-input').value`)) === '' && (await cdp.evaluate(`document.getElementById('table-count').textContent`)) === '0 字');
  check('清空后体检/确认单都藏起来', await cdp.evaluate(`document.getElementById('step-profile').hidden && document.getElementById('step-sheet').hidden`));
  check('清空后数据集/目标/确认单也清掉', await cdp.evaluate(`document.getElementById('dataset-input').value === '' && document.getElementById('goal-input').value === '' && document.getElementById('sheet-out').textContent === ''`));
  check('清空后焦点回到输入框', await cdp.evaluate(`document.activeElement === document.getElementById('table-input')`));

  section('7. XSS 文本只当文本，不进 DOM');
  const xss = '<img src=x onerror="window.__xss=1">';
  await cdp.setValue('#table-input', xss + ',b\n1,2\n');
  await cdp.click('#run-btn');
  await waitFor(cdp, `!document.getElementById('step-profile').hidden && document.querySelectorAll('.field').length === 2`, 'XSS 表体检');
  await sleep(200);
  check('没有执行注入脚本', (await cdp.evaluate('window.__xss')) === undefined);
  check('#field-grid 内没有生成 img 元素', (await cdp.evaluate(`document.querySelectorAll('#field-grid img').length`)) === 0);
  check('列名按字面显示注入文本', (await cdp.evaluate(`document.querySelector('.fname').textContent`)) === xss);
  check('field-grid innerHTML 里是转义后的 &lt;img', (await cdp.evaluate(`document.getElementById('field-grid').innerHTML.includes('&lt;img')`)));
  check('确认单里保留注入文本的字面内容', (await sheet()).includes(xss));

  section('8. 逗号 CSV + 引号字段 + 值里的竖线');
  await cdp.setValue('#table-input', 'name,note\n"王, 五","a|b"\n"多\n行","他说 ""好"""\n');
  await cdp.click('#run-btn');
  await waitFor(cdp, `document.querySelectorAll('.field').length === 2 && document.querySelector('#profile-summary .chip').textContent === '数据行2'`, 'CSV 体检');
  const chipsCsv = await chipTexts();
  check('识别为逗号分隔、2 行 2 列', chipsCsv[0] === '数据行2' && chipsCsv[1] === '列2' && chipsCsv[2] === '分隔符逗号', JSON.stringify(chipsCsv));
  const sCsv = await sheet();
  check('引号内的逗号和换行解析正确（王, 五）', sCsv.includes('王, 五') && !sCsv.split('\n').some((l) => l.startsWith('行」')));
  check('值里的竖线在 Markdown 表中被转义（a\\|b）', sCsv.includes('a\\|b'));
  check('值里的双引号按字面保留', sCsv.includes('他说 ""好""') || sCsv.includes('他说 "好"'));

  section('9. 复制确认单到剪贴板（真实点击 + 浏览器剪贴板权限）');
  await cdp.click('#copy-btn');
  await waitFor(cdp, `document.getElementById('toast').classList.contains('show') && document.getElementById('toast').textContent.startsWith('已复制')`, '复制 toast');
  const toastText = await cdp.evaluate(`document.getElementById('toast').textContent`);
  const curSheet = await sheet();
  check('toast 显示已复制及字数', toastText.includes('已复制') && toastText.includes('先把确认单发给 AI'), toastText);
  let clip = null;
  try { clip = await cdp.evaluate(`navigator.clipboard.readText()`); } catch (e) { clip = '<<读取失败: ' + e.message + '>>'; }
  // Windows 剪贴板会把 \n 规范成 \r\n，比较前统一换行符
  check('剪贴板里的内容与确认单完全一致（统一换行符后）', typeof clip === 'string' && clip.replace(/\r\n/g, '\n') === curSheet, clip && clip.slice ? ('剪贴板长度 ' + clip.length + ' / 确认单 ' + curSheet.length) : 'no clipboard');

  section('10. 剪贴板 API 被拒时：走手动复制的回退弹窗');
  await reload();
  await cdp.click('#sample-btn');
  await waitFor(cdp, `document.querySelectorAll('.field').length === 7`, '回退测试前示例');
  await cdp.evaluate(`navigator.clipboard.writeText = () => Promise.reject(new Error('模拟被拒')); document.execCommand = () => false;`);
  await cdp.click('#copy-btn');
  await waitFor(cdp, `document.getElementById('copy-dialog').open === true`, '回退弹窗');
  check('回退弹窗打开', await cdp.evaluate(`document.getElementById('copy-dialog').open`));
  check('弹窗里的文本等于确认单', (await cdp.evaluate(`document.getElementById('dialog-text').value`)) === (await sheet()));
  await cdp.click('#dialog-close');
  await waitFor(cdp, `document.getElementById('copy-dialog').open === false`, '弹窗关闭');
  check('关闭按钮可关闭弹窗', await cdp.evaluate(`!document.getElementById('copy-dialog').open`));

  section('11. Ctrl+Enter 触发体检');
  await reload();
  await cdp.setValue('#table-input', 'a,b\n1,2\n3,4\n');
  await cdp.evaluate(`document.getElementById('table-input').focus()`);
  await cdp.key(2, 'Enter', 'Enter', 13);
  await waitFor(cdp, `!document.getElementById('step-profile').hidden && document.querySelectorAll('.field').length === 2`, 'Ctrl+Enter 体检');
  check('Ctrl+Enter 触发体检（2 列）', (await chipTexts())[1] === '列2');

  section('12. 零外部请求、无报错、无本地持久化');
  const external = networkUrls.filter((u) => !u.startsWith(baseUrl) && !u.startsWith('data:') && !u.startsWith('about:'));
  check('没有任何外部网络请求（只发本机静态文件）', external.length === 0, external.join(', '));
  check('没有 console error / 页面异常 / 错误日志', pageErrors.length === 0, pageErrors.join(' | '));
  check('全程没有写 localStorage / cookie', await cdp.evaluate(`localStorage.length === 0 && document.cookie === ''`));

  section('13. 320–1440px 无横向溢出');
  await reload();
  await cdp.click('#sample-btn');
  await waitFor(cdp, `document.querySelectorAll('.field').length === 7`, '溢出测试前示例');
  await cdp.setValue('#meaning-4', '1=有效，0=已退款');
  await cdp.setValue('#meaning-6', '人民币元，含税');
  await cdp.setValue('#meaning-1', '订单编号（标识）');
  for (const w of [320, 360, 390, 600, 768, 1024, 1280, 1440]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(180);
    const r = await cdp.evaluate(`(() => {
      const de = document.documentElement;
      const over = Array.from(document.querySelectorAll('body *')).filter(el => { const b = el.getBoundingClientRect(); return b.width > 0 && (b.right > window.innerWidth + 1 || b.left < -1); }).slice(0, 3).map(el => el.tagName + '.' + el.className);
      return { inner: window.innerWidth, scrollW: de.scrollWidth, bodyW: document.body.getBoundingClientRect().width, over };
    })()`);
    check(w + 'px 无横向溢出', r.scrollW <= r.inner + 1 && r.bodyW <= r.inner + 1, JSON.stringify(r));
  }

  section('14. 保存预览截图（等 toast 淡出后截整页）');
  await sleep(3900);
  await cdp.evaluate(`window.scrollTo(0, 0); if (document.activeElement) document.activeElement.blur();`);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const m = await cdp.send('Page.getLayoutMetrics');
  const css = m.cssContentSize || m.contentSize;
  const shotDesktop = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, fromSurface: true, clip: { x: 0, y: 0, width: Math.ceil(css.width), height: Math.ceil(css.height), scale: 1 } });
  const bufDesktop = Buffer.from(shotDesktop.data, 'base64');
  fs.writeFileSync(path.join(DIR, 'preview-desktop.png'), bufDesktop);
  check('preview-desktop.png 已生成', bufDesktop.length > 50000 && bufDesktop.readUInt32BE(16) === 1440, bufDesktop.readUInt32BE(16) + 'x' + bufDesktop.readUInt32BE(20));
  console.log('        desktop: ' + bufDesktop.readUInt32BE(16) + 'x' + bufDesktop.readUInt32BE(20) + '  ' + bufDesktop.length + ' bytes');

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(350);
  await cdp.evaluate(`window.scrollTo(0, 0); if (document.activeElement) document.activeElement.blur();`);
  await sleep(250);
  const mm = await cdp.send('Page.getLayoutMetrics');
  const cssM = mm.cssContentSize || mm.contentSize;
  const shotMobile = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, fromSurface: true, clip: { x: 0, y: 0, width: Math.ceil(cssM.width), height: Math.ceil(cssM.height), scale: 1 } });
  const bufMobile = Buffer.from(shotMobile.data, 'base64');
  fs.writeFileSync(path.join(DIR, 'preview-mobile.png'), bufMobile);
  check('preview-mobile.png 已生成（390 宽 @2x = 780px）', bufMobile.length > 50000 && bufMobile.readUInt32BE(16) === 780, bufMobile.readUInt32BE(16) + 'x' + bufMobile.readUInt32BE(20));
  console.log('        mobile:  ' + bufMobile.readUInt32BE(16) + 'x' + bufMobile.readUInt32BE(20) + '  ' + bufMobile.length + ' bytes');
  check('截图后仍然没有任何页面报错', pageErrors.length === 0, pageErrors.join(' | '));
}

main().catch((err) => {
  failures.push('致命错误：' + (err && err.stack ? err.stack : err));
  console.error('致命错误：', err);
}).finally(async () => {
  try { if (ws && ws.readyState === 1) ws.close(); } catch (e) {}
  try { if (chrome) chrome.kill(); } catch (e) {}
  await sleep(500);
  try { if (profileDir) fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch (e) { console.error('清理临时 profile 失败：' + e.message); failures.push('清理临时 profile 失败'); }
  try { if (server) server.close(); } catch (e) {}
  console.log('\n==============================');
  console.log('通过 ' + passCount + ' 项，失败 ' + failures.length + ' 项');
  if (failures.length) { console.log('失败清单：'); failures.forEach((f) => console.log(' - ' + f)); process.exitCode = 1; }
  else console.log('全部通过。');
});

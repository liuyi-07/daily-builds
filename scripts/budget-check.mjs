#!/usr/bin/env node
/**
 * budget-check.mjs — 定时作品任务的费用闸门
 *
 * 数据来源：dsh-cost-meter 的账本（~/.dsh/storages/cost-meter/ledger.json）
 * 口径：每次任务第一步用 --new 记录“全机累计费用”基线；之后
 *       spent = 当前累计 - 基线。这是保守口径：同一台机器上其它并发消耗
 *       也计入本轮，子代理/多模型同样覆盖。
 * 不传 --new 时，预算上限沿用本轮开始时写入的 cap，不能中途提高。
 *
 * 用法：
 *   node scripts/budget-check.mjs --new --cap 3     # 每次任务第一步：开新预算轮
 *   node scripts/budget-check.mjs --cap 3           # 之后随时检查（可加 --json）
 * 退出码：0 OK；2 LOW（剩余 ≤10%，该收尾了）；3 STOP（预算用尽）；64 参数/状态错误。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const statePath = process.env.BUDGET_STATE_PATH || path.join(repoRoot, '.budget.local.json');
const ledgerPath = process.env.DSH_COST_LEDGER
  || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'storages', 'cost-meter', 'ledger.json');

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const asJson = flag('--json');
const cap = Number(opt('--cap'));
if (!Number.isFinite(cap) || cap <= 0) {
  console.error('usage: node scripts/budget-check.mjs --cap <CNY> [--new] [--json]');
  process.exit(64);
}

function die(message) {
  if (asJson) console.log(JSON.stringify({ error: message }));
  else console.error('ERROR: ' + message);
  process.exit(64);
}

function readLedger() {
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    } catch (err) {
      lastErr = err;
    }
  }
  die('cannot read cost ledger at ' + ledgerPath + ' (' + (lastErr && lastErr.message) + ')');
}

const ledger = readLedger();
const cfg = ledger.config || {};
const fmt = (n) => Number(n).toFixed(4);
const bj = (ms) => new Date(ms + 8 * 3600 * 1000);
const fmtBj = (ms) => bj(ms).toISOString().slice(0, 16).replace('T', ' ') + ' +08';

function cumulativeCny() {
  let total = 0;
  for (const day of Object.values(ledger.days || {})) {
    total += Number(day.costCny ?? 0) || 0;
  }
  return Math.round(total * 1e6) / 1e6;
}

// 与 dsh-cost-meter 的 DeepSeek 日历一致：周末与节假日全天谷价，
// 其余日子按 UTC 峰时窗口（默认 1-4、6-10 即北京时间 09-12、14-18）。
function phaseAt(ms) {
  if (cfg.peakEnabled === false) return 'flat';
  const local = bj(ms);
  const dow = local.getUTCDay();
  const dateKey = local.toISOString().slice(0, 10);
  const holidays = Array.isArray(cfg.peakHolidays) ? cfg.peakHolidays : [];
  if (dow === 0 || dow === 6 || holidays.includes(dateKey)) return 'offPeak';
  const hour = (ms % 86400000) / 3600000;
  const windows = Array.isArray(cfg.peakWindows) ? cfg.peakWindows : [];
  const inPeak = windows.some((w) => (w.start < w.end
    ? hour >= w.start && hour < w.end
    : hour >= w.start || hour < w.end));
  return inPeak ? 'peak' : 'offPeak';
}

const now = Date.now();
const phase = phaseAt(now);
let nextSwitch = null;
for (let m = 1; m <= 7 * 24 * 60; m++) {
  const t = now + m * 60000;
  if (phaseAt(t) !== phase) {
    nextSwitch = { at: fmtBj(t), phase: phaseAt(t) };
    break;
  }
}

const nowCum = cumulativeCny();
const todayBj = bj(now).toISOString().slice(0, 10);
let state = null;
try {
  state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
} catch {
  state = null;
}

if (flag('--new') || !state || !Number.isFinite(state.cap) || !Number.isFinite(state.baselineCny)) {
  state = {
    cap,
    baselineCny: nowCum,
    startedAt: new Date(now).toISOString(),
    startedBj: fmtBj(now),
    date: todayBj,
  };
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
} else if (Math.abs(state.cap - cap) > 1e-9) {
  die(`this round was started with cap ${fmt(state.cap)} CNY (${state.startedBj}); refusing mid-round cap change to ${fmt(cap)}. Use --new only when starting a new task.`);
}

const spent = Math.max(0, Math.round((nowCum - state.baselineCny) * 1e6) / 1e6);
const remaining = Math.max(0, Math.round((state.cap - spent) * 1e6) / 1e6);
const pct = state.cap > 0 ? (spent / state.cap) * 100 : 100;
const status = remaining <= 0 ? 'STOP' : remaining <= state.cap * 0.1 ? 'LOW' : 'OK';
const exitCode = status === 'STOP' ? 3 : status === 'LOW' ? 2 : 0;
const windowsText = (cfg.peakWindows || []).map((w) => `${w.start}-${w.end}`).join(', ') || 'none';
const result = {
  time: fmtBj(now),
  pricingPhase: phase,
  nextSwitch,
  peakEnabled: cfg.peakEnabled !== false,
  peakWindowsUtc: windowsText,
  roundStarted: state.startedBj,
  capCny: state.cap,
  baselineCny: state.baselineCny,
  cumulativeCny: nowCum,
  spentCny: spent,
  remainingCny: remaining,
  percentUsed: Math.round(pct * 10) / 10,
  status,
  ledger: ledgerPath,
};

if (asJson) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log('=== daily-builds budget-check ===');
  console.log(`time: ${result.time}`);
  console.log(`pricing: ${phase}${phase === 'flat' ? ' (peak pricing disabled)' : ''} | UTC peak windows: ${windowsText} | weekends & holidays: offPeak`);
  if (nextSwitch) console.log(`next price switch: ${nextSwitch.phase} at ${nextSwitch.at}`);
  console.log(`round started: ${state.startedBj} | cap: ${fmt(state.cap)} CNY`);
  console.log(`ledger: baseline ${fmt(state.baselineCny)} -> now ${fmt(nowCum)} CNY (all sessions on this machine; conservative)`);
  console.log(`spent: ${fmt(spent)} / ${fmt(state.cap)} CNY (${pct.toFixed(1)}%)`);
  console.log(`remaining: ${fmt(remaining)} CNY`);
  console.log(`RESULT: STATUS=${status}  (OK=keep working, LOW=wrap up now, STOP=stop now)`);
}
process.exit(exitCode);

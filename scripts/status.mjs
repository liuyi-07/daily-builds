#!/usr/bin/env node
/**
 * status.mjs — 维护仓库根目录 status.json（首页实时进度板的数据源）
 *
 * 用法：
 *   node scripts/status.mjs set --state running --stage research --message "调研中：长文分块器" --cap 3
 *   node scripts/status.mjs show
 *
 * set 参数：
 *   --state   idle | running | shipped | skipped | aborted
 *   --stage   waiting | start | research | build | verify | publish | done
 *   --message <人话，给用户看的进度>
 *   --date    YYYY-MM-DD（默认北京时间今天）
 *   --kind    small | big（默认按星期：周六 big，其余 small）
 *   --theme   <本周主题>
 *   --project projects/<目录>/
 *   --cap     3 | 10：自动调用 budget-check.mjs --json 刷新已花 / 剩余 / 状态
 *   --spent   <数字>：手动指定已花（不读账本；测试或账本不可读时用）
 *   --json    输出写入后的完整 JSON
 *
 * 退出码：0 成功；64 参数 / 文件错误。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const statusPath = process.env.STATUS_PATH || path.join(repoRoot, 'status.json');
const STATES = ['idle', 'running', 'shipped', 'skipped', 'aborted'];
const STAGES = ['waiting', 'start', 'research', 'build', 'verify', 'publish', 'done'];
const ALLOWED = new Set(['state', 'stage', 'message', 'date', 'kind', 'theme', 'project', 'cap', 'spent', 'json']);

const args = process.argv.slice(2);
const command = args[0] || 'show';

function fail(msg) {
  console.error('ERROR: ' + msg);
  process.exit(64);
}

function nowBjIso(ms = Date.now()) {
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 19) + '+08:00';
}

function bjDate(ms = Date.now()) {
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function kindForDate(dateStr) {
  // 北京时间中午 = UTC 04:00（同一天），getUTCDay 即北京星期几
  const dow = new Date(dateStr + 'T12:00:00+08:00').getUTCDay();
  return dow === 6 ? 'big' : 'small';
}

function budgetStatus(spent, cap) {
  if (!(cap > 0)) return 'OK';
  const remaining = cap - spent;
  if (remaining <= 1e-9) return 'STOP';
  if (remaining <= cap * 0.1 + 1e-9) return 'LOW';
  return 'OK';
}

function readStatus() {
  try {
    return JSON.parse(fs.readFileSync(statusPath, 'utf8'));
  } catch {
    return null;
  }
}

if (command === 'show') {
  const current = readStatus();
  if (!current) fail('cannot read ' + statusPath);
  console.log(JSON.stringify(current, null, 2));
  process.exit(0);
}

if (command !== 'set') {
  fail('usage: node scripts/status.mjs set --state <state> --stage <stage> --message "<text>" [--cap 3] ... | show');
}

const opts = {};
for (let i = 1; i < args.length; i++) {
  const raw = args[i];
  if (raw === '--json') {
    opts.json = true;
    continue;
  }
  if (!raw.startsWith('--')) fail('unexpected argument: ' + raw);
  const key = raw.slice(2);
  if (!ALLOWED.has(key)) fail('unknown option --' + key);
  if (i + 1 >= args.length || args[i + 1].startsWith('--')) fail('missing value for ' + raw);
  opts[key] = args[++i];
}

const prev = readStatus();
const nowIso = nowBjIso();
const today = bjDate();
const date = opts.date || today;
if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail('--date must be YYYY-MM-DD');

const state = opts.state || (prev && prev.state) || 'idle';
if (!STATES.includes(state)) fail('--state must be one of: ' + STATES.join(', '));
const stage = opts.stage || (prev && prev.stage) || 'waiting';
if (!STAGES.includes(stage)) fail('--stage must be one of: ' + STAGES.join(', '));
if (state === 'running' && stage === 'waiting') fail('a running state needs a stage: start | research | build | verify | publish | done');

let kind;
if (opts.kind !== undefined) {
  if (!['small', 'big'].includes(opts.kind)) fail('--kind must be small or big');
  kind = opts.kind;
} else if (state === 'idle') {
  kind = null;
} else if (prev && prev.date === date && prev.kind) {
  kind = prev.kind;
} else {
  kind = kindForDate(date);
}

let project;
if (opts.project !== undefined) project = opts.project || null;
else project = prev && prev.date === date ? prev.project || null : null;

let startedAt = null;
if (state !== 'idle') {
  if (prev && prev.date === date && prev.state !== 'idle' && prev.startedAt) startedAt = prev.startedAt;
  else startedAt = nowIso;
}

let budget = { capCny: 0, spentCny: 0, remainingCny: 0, status: 'OK' };
if (prev && prev.budget && prev.date === date) budget = { ...budget, ...prev.budget };

if (opts.spent !== undefined) {
  const spent = Number(opts.spent);
  if (!Number.isFinite(spent) || spent < 0) fail('--spent must be a non-negative number');
  const cap = opts.cap !== undefined ? Number(opts.cap) : Number(budget.capCny || 0);
  if (!Number.isFinite(cap) || cap < 0) fail('--cap must be a non-negative number');
  const remaining = Math.max(0, Math.round((cap - spent) * 1e6) / 1e6);
  budget = { capCny: cap, spentCny: spent, remainingCny: remaining, status: budgetStatus(spent, cap) };
} else if (opts.cap !== undefined) {
  const capNum = Number(opts.cap);
  if (!Number.isFinite(capNum) || capNum <= 0) fail('--cap must be a positive number');
  let parsed = null;
  let problem = '';
  try {
    const out = execFileSync(process.execPath, [path.join(repoRoot, 'scripts', 'budget-check.mjs'), '--cap', String(capNum), '--json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    parsed = JSON.parse(out);
  } catch (err) {
    try {
      parsed = JSON.parse(String(err.stdout || ''));
    } catch {
      parsed = null;
    }
    if (!parsed) problem = err && err.message ? err.message : String(err);
  }
  if (parsed) {
    budget = {
      capCny: Number(parsed.capCny),
      spentCny: Number(parsed.spentCny),
      remainingCny: Number(parsed.remainingCny),
      status: String(parsed.status),
      pricingPhase: parsed.pricingPhase || null,
      checkedAt: parsed.time || null,
    };
  } else {
    console.error('WARN: budget-check failed; budget ceiling kept, spent not refreshed: ' + problem);
    budget = { ...budget, capCny: capNum };
  }
}

const theme =
  opts.theme !== undefined
    ? opts.theme || null
    : prev && prev.theme
      ? prev.theme
      : null;

const next = {
  state,
  stage,
  date: state === 'idle' && !opts.date ? null : date,
  kind,
  theme,
  message: opts.message !== undefined ? opts.message : prev && prev.message ? prev.message : '',
  project,
  startedAt,
  updatedAt: nowIso,
  budget,
};

fs.mkdirSync(path.dirname(statusPath), { recursive: true });
fs.writeFileSync(statusPath, JSON.stringify(next, null, 2) + '\n');

if (opts.json) {
  console.log(JSON.stringify(next, null, 2));
} else {
  console.log(`status: ${next.state}/${next.stage} — ${next.message} (spent ¥${Number(budget.spentCny).toFixed(4)} / cap ¥${Number(budget.capCny).toFixed(2)}, ${budget.status})`);
}

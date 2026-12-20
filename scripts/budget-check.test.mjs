// node --test scripts/budget-check.test.mjs
// 用临时账本 + 临时状态文件验证预算闸门的四种结果：OK / LOW / STOP / 拒绝中途加预算。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repoRoot, 'scripts', 'budget-check.mjs');

function setup(costCny) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-builds-budget-'));
  const ledgerPath = path.join(dir, 'ledger.json');
  const statePath = path.join(dir, 'state.json');
  const ledger = {
    config: { peakEnabled: true, peakWindows: [{ start: 1, end: 4 }, { start: 6, end: 10 }], peakHolidays: [] },
    days: { '2026-12-20': { costCny } },
  };
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger));
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, DSH_COST_LEDGER: ledgerPath, BUDGET_STATE_PATH: statePath },
  });
  const setCost = (next) => {
    ledger.days['2026-12-20'].costCny = next;
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger));
  };
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  return { run, setCost, cleanup, statePath };
}

test('starts a round at zero spend and reports OK', () => {
  const env = setup(100);
  try {
    const r = env.run('--new', '--cap', '3', '--json');
    assert.equal(r.status, 0);
    const out = JSON.parse(r.stdout);
    assert.equal(out.status, 'OK');
    assert.equal(out.spentCny, 0);
    assert.equal(out.remainingCny, 3);
    assert.equal(out.baselineCny, 100);
    assert.ok(fs.existsSync(env.statePath));
  } finally {
    env.cleanup();
  }
});

test('moves through OK, LOW and STOP as the ledger grows, and the cap cannot be raised mid-round', () => {
  const env = setup(100);
  try {
    assert.equal(env.run('--new', '--cap', '3').status, 0);
    env.setCost(100.5);
    let r = env.run('--cap', '3', '--json');
    assert.equal(r.status, 0);
    assert.equal(JSON.parse(r.stdout).status, 'OK');
    env.setCost(102.75);
    r = env.run('--cap', '3', '--json');
    assert.equal(r.status, 2);
    assert.equal(JSON.parse(r.stdout).status, 'LOW');
    env.setCost(103.1);
    r = env.run('--cap', '3', '--json');
    assert.equal(r.status, 3);
    assert.equal(JSON.parse(r.stdout).status, 'STOP');
    r = env.run('--cap', '10');
    assert.equal(r.status, 64);
    assert.match(r.stderr, /refusing mid-round cap change/);
  } finally {
    env.cleanup();
  }
});

test('--new resets the baseline for the next task', () => {
  const env = setup(100);
  try {
    assert.equal(env.run('--new', '--cap', '3').status, 0);
    env.setCost(103.5);
    assert.equal(env.run('--cap', '3').status, 3);
    const r = env.run('--new', '--cap', '10', '--json');
    assert.equal(r.status, 0);
    const out = JSON.parse(r.stdout);
    assert.equal(out.capCny, 10);
    assert.equal(out.spentCny, 0);
    assert.equal(out.baselineCny, 103.5);
  } finally {
    env.cleanup();
  }
});

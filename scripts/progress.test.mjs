import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const statusScript = path.join(scriptsDir, 'status.mjs');
const addScript = path.join(scriptsDir, 'add-project.mjs');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'daily-builds-progress-'));
}

function run(script, args, env) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
}

test('status.mjs: running -> build keeps startedAt, budget from --spent, stage/date work', () => {
  const dir = tmpDir();
  const statusPath = path.join(dir, 'status.json');
  try {
    const r1 = run(
      statusScript,
      ['set', '--state', 'running', '--stage', 'research', '--date', '2026-12-20', '--message', '调研中', '--theme', 'AI 上下文与提示词工具', '--spent', '0.30', '--cap', '3', '--json'],
      { STATUS_PATH: statusPath },
    );
    assert.equal(r1.status, 0, r1.stderr);
    const s1 = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
    assert.equal(s1.state, 'running');
    assert.equal(s1.stage, 'research');
    assert.equal(s1.date, '2026-12-20');
    assert.equal(s1.kind, 'small');
    assert.equal(s1.theme, 'AI 上下文与提示词工具');
    assert.equal(s1.budget.status, 'OK');
    assert.equal(s1.budget.spentCny, 0.3);
    assert.equal(s1.budget.capCny, 3);
    assert.ok(Math.abs(s1.budget.remainingCny - 2.7) < 1e-9);
    assert.match(s1.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/);
    assert.ok(s1.startedAt);

    // 把 startedAt 改成过去的时间再写一次同日期状态：必须保留原开工时间
    s1.startedAt = '2026-12-20T09:00:00+08:00';
    fs.writeFileSync(statusPath, JSON.stringify(s1));

    const r2 = run(
      statusScript,
      ['set', '--state', 'running', '--stage', 'build', '--date', '2026-12-20', '--message', '定题：长文分块器', '--project', 'projects/2026-12-20-chunker/', '--spent', '2.75', '--cap', '3'],
      { STATUS_PATH: statusPath },
    );
    assert.equal(r2.status, 0, r2.stderr);
    const s2 = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
    assert.equal(s2.stage, 'build');
    assert.equal(s2.project, 'projects/2026-12-20-chunker/');
    assert.equal(s2.startedAt, s1.startedAt);
    assert.equal(s2.budget.status, 'LOW');
    assert.equal(s2.budget.spentCny, 2.75);
    assert.equal(s2.theme, 'AI 上下文与提示词工具');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('status.mjs: Saturday is big, STOP at cap, terminal state, input validation', () => {
  const dir = tmpDir();
  const statusPath = path.join(dir, 'status.json');
  try {
    const r1 = run(
      statusScript,
      ['set', '--state', 'running', '--stage', 'start', '--date', '2026-12-26', '--message', '周六开工', '--spent', '0.2', '--cap', '10', '--json'],
      { STATUS_PATH: statusPath },
    );
    assert.equal(r1.status, 0, r1.stderr);
    const s1 = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
    assert.equal(s1.kind, 'big');
    assert.ok(s1.startedAt);

    const r2 = run(
      statusScript,
      ['set', '--state', 'shipped', '--stage', 'done', '--date', '2026-12-26', '--message', '已发布：上下文工作台', '--project', 'projects/2026-12-26-workbench/', '--spent', '10.5', '--cap', '10'],
      { STATUS_PATH: statusPath },
    );
    assert.equal(r2.status, 0, r2.stderr);
    const s2 = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
    assert.equal(s2.state, 'shipped');
    assert.equal(s2.stage, 'done');
    assert.equal(s2.budget.status, 'STOP');
    assert.equal(s2.budget.remainingCny, 0);
    assert.equal(s2.startedAt, s1.startedAt);

    // 第二天是周一 → small，且 startedAt 重新开始、project 清空、kind 变回 small
    s2.startedAt = '2026-12-26T09:00:00+08:00';
    fs.writeFileSync(statusPath, JSON.stringify(s2));
    const r3 = run(
      statusScript,
      ['set', '--state', 'running', '--stage', 'start', '--date', '2026-12-21', '--message', '周一开工', '--spent', '0', '--cap', '3'],
      { STATUS_PATH: statusPath },
    );
    assert.equal(r3.status, 0, r3.stderr);
    const s3 = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
    assert.equal(s3.kind, 'small');
    assert.equal(s3.project, null);
    assert.notEqual(s3.startedAt, '2026-12-26T09:00:00+08:00');

    const badState = run(statusScript, ['set', '--state', 'nope', '--message', 'x'], { STATUS_PATH: statusPath });
    assert.equal(badState.status, 64);
    const badStage = run(statusScript, ['set', '--state', 'running', '--stage', 'sleeping', '--message', 'x'], { STATUS_PATH: statusPath });
    assert.equal(badStage.status, 64);
    const badSpawn = run(statusScript, ['set', '--state', 'running', '--stage', 'start', '--spent', 'oops', '--cap', '3'], { STATUS_PATH: statusPath });
    assert.equal(badSpawn.status, 64);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('add-project.mjs: registers meta.json, replaces same date, validates input', () => {
  const root = tmpDir();
  try {
    const base = path.join(root, 'projects');
    const proj = path.join(base, '2026-12-20-chunker');
    fs.mkdirSync(proj, { recursive: true });
    fs.writeFileSync(path.join(proj, 'index.html'), '<!doctype html><title>chunker</title>');
    const meta = {
      title: '长文分块器',
      slug: 'chunker',
      kind: 'small',
      date: '2026-12-20',
      theme: 'AI 上下文与提示词工具',
      audience: '用 AI 读长文的人',
      summary: '把长文按段切成带重叠的块',
      before: '手动复制粘贴分段',
      after: '粘贴后一键切块并复制',
      howToUse: '打开 index.html',
      tags: ['ai', 'context'],
    };
    fs.writeFileSync(path.join(proj, 'meta.json'), JSON.stringify(meta));
    const env = { PROJECTS_PATH: path.join(root, 'projects.json'), PROJECTS_BASE_DIR: base };

    const r1 = run(addScript, [proj], env);
    assert.equal(r1.status, 0, r1.stderr);
    let data = JSON.parse(fs.readFileSync(env.PROJECTS_PATH, 'utf8'));
    assert.equal(data.projects.length, 1);
    assert.equal(data.projects[0].title, '长文分块器');
    assert.equal(data.projects[0].url, 'projects/2026-12-20-chunker/');
    assert.equal(data.projects[0].hasPage, true);
    assert.equal(data.projects[0].audience, '用 AI 读长文的人');

    // 同日期重新登记：替换旧条目，不重复
    fs.writeFileSync(path.join(proj, 'meta.json'), JSON.stringify({ ...meta, title: '长文分块器 v2' }));
    const r2 = run(addScript, [proj], env);
    assert.equal(r2.status, 0, r2.stderr);
    data = JSON.parse(fs.readFileSync(env.PROJECTS_PATH, 'utf8'));
    assert.equal(data.projects.length, 1);
    assert.equal(data.projects[0].title, '长文分块器 v2');

    // 再登记一个更晚日期的作品：按日期倒序，新日期在前
    const proj2 = path.join(base, '2026-12-26-workbench');
    fs.mkdirSync(proj2, { recursive: true });
    fs.writeFileSync(path.join(proj2, 'README.md'), '# workbench');
    fs.writeFileSync(
      path.join(proj2, 'meta.json'),
      JSON.stringify({ ...meta, title: '上下文工作台', slug: 'workbench', kind: 'big', date: '2026-12-26', summary: '整周旗舰' }),
    );
    const r3 = run(addScript, [proj2], env);
    assert.equal(r3.status, 0, r3.stderr);
    data = JSON.parse(fs.readFileSync(env.PROJECTS_PATH, 'utf8'));
    assert.equal(data.projects.length, 2);
    assert.equal(data.projects[0].date, '2026-12-26');
    assert.equal(data.projects[0].hasPage, false);
    assert.match(data.projects[0].url, /^https:\/\/github\.com\/liuyi-07\/daily-builds\/blob\/main\/projects\/2026-12-26-workbench\/README\.md$/);

    // 缺少必填字段 → 64
    fs.writeFileSync(path.join(proj, 'meta.json'), JSON.stringify({ ...meta, audience: '' }));
    const r4 = run(addScript, [proj], env);
    assert.equal(r4.status, 64);

    // 目录在 projects 之外 → 64
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'meta.json'), JSON.stringify({ ...meta, audience: 'x' }));
    const r5 = run(addScript, [outside], env);
    assert.equal(r5.status, 64);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

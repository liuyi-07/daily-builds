#!/usr/bin/env node
/**
 * check-site.mjs — 首页与数据文件的静态自检（发布前跑一次）
 * 检查：内联脚本语法、必需锚点、WEEK 标记、status.json / projects.json 合法性、
 *       作品链接目标存在、shipped 必须已登记作品、首页本周主题与 status.theme 一致。
 * 退出码：0 全过；1 有失败项。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
function check(cond, msg) {
  if (cond) console.log('ok   - ' + msg);
  else {
    console.error('FAIL - ' + msg);
    failed++;
  }
}

const html = fs.readFileSync(process.env.SITE_INDEX || path.join(root, 'index.html'), 'utf8');
check(/^<!doctype html>/i.test(html.trim()), 'index.html 以 <!doctype html> 开头');
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
check(!!scriptMatch, '含有内联脚本');
if (scriptMatch) {
  try {
    new vm.Script(scriptMatch[1]);
    check(true, '内联脚本语法可解析');
  } catch (err) {
    check(false, '内联脚本语法: ' + err.message);
  }
}
const ids = ['board', 'state-title', 'state-message', 'state-note', 'updated', 'countdown', 'next-at', 'stages', 'budget', 'budget-fill', 'budget-text', 'kind', 'source', 'week-range', 'weekstrip', 'gallery', 'works-count'];
for (const id of ids) check(html.includes(`id="${id}"`), `首页含 #${id}`);
for (const marker of ['<!-- WEEK:START -->', '<!-- WEEK:END -->']) check(html.includes(marker), `首页含 ${marker}`);
const start = html.indexOf('<!-- WEEK:START -->');
const end = html.indexOf('<!-- WEEK:END -->');
check(start > 0 && end > start, 'WEEK 标记顺序正确');
const week = start > 0 && end > start ? html.slice(start, end) : '';
const themeTitle = /<h2[^>]*id="week-theme-title"[^>]*>([^<]+)<\/h2>/.exec(week);
check(!!themeTitle && themeTitle[1].trim().length > 0, '本周主题标题存在于 WEEK 标记之间');

const status = JSON.parse(fs.readFileSync(process.env.STATUS_PATH || path.join(root, 'status.json'), 'utf8'));
const projects = JSON.parse(fs.readFileSync(process.env.PROJECTS_PATH || path.join(root, 'projects.json'), 'utf8'));
check(['idle', 'running', 'shipped', 'skipped', 'aborted'].includes(status.state), 'status.state 合法: ' + status.state);
check(['waiting', 'start', 'research', 'build', 'verify', 'publish', 'done'].includes(status.stage), 'status.stage 合法: ' + status.stage);
check(!Number.isNaN(Date.parse(status.updatedAt)), 'status.updatedAt 可解析');
check(Array.isArray(projects.projects), 'projects.json 含 projects 数组');

const dates = new Set();
for (const p of projects.projects) {
  for (const f of ['title', 'date', 'theme', 'audience', 'summary', 'before', 'after', 'url', 'repoUrl']) {
    check(typeof p[f] === 'string' && p[f].length > 0, `作品字段 ${f} 非空 (${p.date})`);
  }
  dates.add(p.date);
  const target = p.hasPage ? path.join(root, p.path, 'index.html') : path.join(root, p.path, 'README.md');
  check(fs.existsSync(target), `作品链接目标存在: ${p.path}${p.hasPage ? 'index.html' : 'README.md'}`);
}
if (status.state === 'shipped' && status.date) check(dates.has(status.date), 'shipped 状态对应的日期已登记进 projects.json');
if (status.theme && themeTitle) check(themeTitle[1].trim() === status.theme, '首页本周主题与 status.theme 一致（' + status.theme + '）');

console.log(failed ? `FAILED: ${failed} check(s)` : 'ALL SITE CHECKS PASSED');
process.exit(failed ? 1 : 0);

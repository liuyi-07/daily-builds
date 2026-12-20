#!/usr/bin/env node
/**
 * add-project.mjs — 把 projects/<dir>/meta.json 登记进根目录 projects.json（首页作品墙数据源）
 *
 * 用法：node scripts/add-project.mjs projects/<date-slug> [--json]
 *   - 校验 meta.json 的必填字段；
 *   - 同日期 / 同目录的旧条目会被替换（改了 meta 可重新登记）；
 *   - 按日期倒序排列；
 *   - 有 index.html 的登记为可在线打开的网页工具，否则链接指向 README。
 * 环境变量（测试用）：PROJECTS_PATH / PROJECTS_BASE_DIR
 * 退出码：0 成功；64 参数 / 文件错误。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectsPath = process.env.PROJECTS_PATH || path.join(repoRoot, 'projects.json');
const projectsBase = process.env.PROJECTS_BASE_DIR || path.join(repoRoot, 'projects');

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const dirArg = args.find((a) => !a.startsWith('--'));

function fail(msg) {
  console.error('ERROR: ' + msg);
  process.exit(64);
}

if (!dirArg) fail('usage: node scripts/add-project.mjs projects/<date-slug> [--json]');

const absDir = path.resolve(process.cwd(), dirArg);
const rel = path.relative(projectsBase, absDir);
if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) fail('project dir must be inside ' + projectsBase + ': ' + absDir);
if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) fail('not a directory: ' + absDir);

let meta;
try {
  meta = JSON.parse(fs.readFileSync(path.join(absDir, 'meta.json'), 'utf8'));
} catch (err) {
  fail('cannot read meta.json: ' + (err && err.message ? err.message : String(err)));
}

const required = ['title', 'date', 'kind', 'theme', 'audience', 'summary', 'before', 'after', 'howToUse'];
for (const key of required) {
  if (typeof meta[key] !== 'string' || !meta[key].trim()) fail('meta.json missing required non-empty string field: ' + key);
}
if (!/^\d{4}-\d{2}-\d{2}$/.test(meta.date)) fail('meta.date must be YYYY-MM-DD');
if (!['small', 'big'].includes(meta.kind)) fail('meta.kind must be small or big');

const relPath = rel.split(path.sep).join('/');
const relDir = 'projects/' + relPath + '/';
const dirName = relPath.split('/').pop();
const hasPage = fs.existsSync(path.join(absDir, 'index.html'));

const entry = {
  date: meta.date,
  title: meta.title.trim(),
  slug: typeof meta.slug === 'string' && meta.slug.trim() ? meta.slug.trim() : dirName,
  kind: meta.kind,
  theme: meta.theme.trim(),
  audience: meta.audience.trim(),
  category: typeof meta.category === 'string' ? meta.category.trim() : '',
  summary: meta.summary.trim(),
  before: meta.before.trim(),
  after: meta.after.trim(),
  hasPage,
  path: relDir,
  url: hasPage ? relDir : `https://github.com/liuyi-07/daily-builds/blob/main/${relDir}README.md`,
  repoUrl: `https://github.com/liuyi-07/daily-builds/tree/main/${relDir}`,
  tags: Array.isArray(meta.tags) ? meta.tags.filter((t) => typeof t === 'string') : [],
};

let data = { updatedAt: null, projects: [] };
try {
  const old = JSON.parse(fs.readFileSync(projectsPath, 'utf8'));
  if (old && Array.isArray(old.projects)) data = old;
} catch {
  // 第一次登记：还没有 projects.json
}

const nowIso = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 19) + '+08:00';
const others = data.projects.filter((p) => p && p.date !== entry.date && p.path !== entry.path);
const projects = [entry, ...others].sort((a, b) => String(b.date).localeCompare(String(a.date)));
const next = { updatedAt: nowIso, projects };

fs.mkdirSync(path.dirname(projectsPath), { recursive: true });
fs.writeFileSync(projectsPath, JSON.stringify(next, null, 2) + '\n');

if (asJson) {
  console.log(JSON.stringify(entry, null, 2));
} else {
  console.log(`indexed: ${entry.title} -> ${entry.url} (${projects.length} total, projects.json updated)`);
}

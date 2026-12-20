# daily-builds

每天一件小而完整的 **AI 效率作品**；每周六一件当周主题的旗舰大作品。全部公开发布并归档在本仓库，网页作品直接在线可打开。只做 AI / 人工智能方向，不做光学。

- 在线站点（GitHub Pages）：https://liuyi-07.github.io/daily-builds/
- 排程：每天 18:10（北京时间）自动开工，周六为大项目（预算 ¥10），其余日子为小项目（预算 ¥3）；开工前先调研，过质量闸门才发布。
- 运行规则与质量闸门：[AGENTS.md](AGENTS.md)
- 费用口径：本机 `dsh-cost-meter` 账本；`scripts/budget-check.mjs` 以全机累计费用差额为本轮花费（含子代理，偏保守）。

## 本周主题（2026-12-20 → 2026-12-26）

**AI 上下文与提示词工具** —— 把要交给 AI 的材料整理好、把要它做的事说清楚：长文分块、去噪清洗、上下文预算、提示词模板与复用等小工具；周六做一个把这条流程串起来的旗舰工具。

## 作品索引

按主题分组。每行写「以前 → 现在」；暂无作品，首期由 2026-12-20 18:10 的自动运行产出。

### 主题：AI 上下文与提示词工具（2026-12-20 → 2026-12-26）

| 日期 | 作品 | 类型 | 给谁 | 一句话（以前 → 现在） |
|---|---|---|---|---|
| — | 待发布 | — | — | 首次自动运行：2026-12-20 18:10（北京时间） |

## 目录

- `projects/` — 每个作品一个目录，网页作品入口为 `projects/<目录>/index.html`（在线地址 `https://liuyi-07.github.io/daily-builds/projects/<目录>/`）
- `templates/` — 项目 README 与 `meta.json` 模板
- `scripts/` — `budget-check.mjs` 费用闸门及其测试
- `journal/` — 每次运行的日志、调研与被否原因、周复盘
- `ideas/THEMES.md` — 主题周表（本周主题、已发布、下周主题）
- `ideas/BACKLOG.md` — 选题池（`[用户]` 条目优先）

## 验证方式

每个项目目录的 `README.md` 都写明「调研 / 以前 vs 现在 / 怎么验证」，并记录当次真实运行过的验证结果。仓库级脚本示例：

```bash
node scripts/budget-check.mjs --new --cap 3   # 开始一轮预算
node scripts/budget-check.mjs --cap 3         # 随时查看已用/剩余与当前计价时段
```

## License

[MIT](LICENSE)

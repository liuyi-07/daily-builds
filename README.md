# daily-builds

每天一件小而完整的效率作品；每周六一件大作品。全部公开发布并归档在本仓库，网页作品直接在线可打开。

- 在线站点（GitHub Pages）：https://liuyi-07.github.io/daily-builds/
- 排程：每天 18:10（北京时间）自动开工。周六为大项目（预算 ¥10），其余日子为小项目（预算 ¥3）。排程只负责在谷价时段启动，作品过质量闸门才发布。
- 运行规则与质量闸门：[AGENTS.md](AGENTS.md)
- 费用口径：本机 `dsh-cost-meter` 账本；`scripts/budget-check.mjs` 以全机累计费用差额为本轮花费（含子代理，偏保守）。

## 作品索引

| 日期 | 作品 | 类型 | 一句话 |
|---|---|---|---|
| — | 尚未发布第一期 | — | 首次自动运行：2026-12-20 18:10（北京时间） |

## 目录

- `projects/` — 每个作品一个目录，网页作品的入口为 `projects/<目录>/index.html`（在线地址 `https://liuyi-07.github.io/daily-builds/projects/<目录>/`）
- `templates/` — 项目 README 与 `meta.json` 模板
- `scripts/` — 辅助脚本（`budget-check.mjs` 费用闸门）
- `journal/` — 每次运行的日志与未发布原因
- `ideas/BACKLOG.md` — 待做选题池

## 验证方式

每个项目目录的 `README.md` 都写明「怎么验证」，并记录当次真实运行过的验证结果。仓库级脚本示例：

```bash
node scripts/budget-check.mjs --new --cap 3   # 开始一轮预算
node scripts/budget-check.mjs --cap 3         # 随时查看已用/剩余与当前计价时段
```

## License

[MIT](LICENSE)

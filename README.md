# daily-builds

每天一件小而完整的 **AI 效率作品**；每周六一件当周主题的旗舰大作品。全部公开发布并归档在本仓库，网页作品直接在线可打开。只做 AI / 人工智能方向，不做光学。

- 在线站点 / 实时进度板（GitHub Pages）：https://liuyi-07.github.io/daily-builds/
- 随时看进度：打开首页即可——进度板每 30 秒自动读取仓库里的 [status.json](status.json)，显示此刻的阶段、一句人话进度、今日预算和距下一次开工的倒计时；下面是本周主题、周节奏和作品墙（数据来自 [projects.json](projects.json)）。
- 排程：每天 18:10（北京时间）自动开工，周六为大项目（预算 ¥10），其余日子为小项目（预算 ¥3）；开工前先调研，过质量闸门才发布。
- 运行规则与质量闸门：[AGENTS.md](AGENTS.md)
- 费用口径：本机 `dsh-cost-meter` 账本；`scripts/budget-check.mjs` 以全机累计费用差额为本轮花费（含子代理，偏保守）。

## 本周主题（2026-12-20 → 2026-12-26）

**AI 上下文与提示词工具** —— 把要交给 AI 的材料整理好、把要它做的事说清楚：长文分块、去噪清洗、上下文预算、提示词模板与复用等小工具；周六做一个把这条流程串起来的旗舰工具。

## 作品索引

按主题分组。每行写「以前 → 现在」；作品墙数据来自 [projects.json](projects.json)。

### 主题：AI 上下文与提示词工具（2026-12-20 → 2026-12-26）

| 日期 | 作品 | 类型 | 给谁 | 一句话（以前 → 现在） |
|---|---|---|---|---|
| 2026-12-24 | [表格预检台](projects/2026-12-24-table-preflight/) | 小工具 | 把 Excel / CSV 表格贴给聊天 AI 做分析、怕它猜错字段口径的中文用户 | 直接贴表让 AI 猜列含义（状态 1 是什么？空白算不算 0？）→ 本地逐列体检类型 / 缺失 / 常见值与疑点，补一句口径，生成带「先复述、逐条问、等口径确认再算」规矩的确认单 |
| 2026-12-23 | [对话交接台](projects/2026-12-23-chat-handoff-desk/) | 小工具 | 要换新对话继续干活、不想从头复述的中文聊天 AI 用户 | 换对话只能从头重讲或让旧 AI 再总结，怕漏约束、把未决写成已定 → 贴入旧对话按字面摘出带行号、说话人与线索词的候选，勾选修改后生成带四条交接规则和五项自检的交接单 |
| 2026-12-22 | [提示词对撞台](projects/2026-12-22-prompt-collision-checker/) | 小工具 | 写系统提示词、自定义指令或智能体设定的中文聊天 AI 用户 | 规矩越堆越多、互相打架只能反复改词试 → 整段贴入点一次，按字面列出 8 类对撞、重复和未填占位符的回执，附两句原话、行号与改法 |
| 2026-12-21 | [待办验真台](projects/2026-12-21-action-quote-checker/) | 小工具 | 把会议转写交给聊天 AI 整理待办、发出前想核对的人 | 逐条翻原稿找依据、怕提议被写成承诺 → 贴回原稿一次核对，按可进入确认 / 还差信息 / 证据未对上出回执 |
| 2026-12-20 | [长文共读接力](projects/2026-12-20-longdoc-reading-relay/) | 小工具 | 把长报告贴给通用聊天 AI 的普通用户 | 整篇粘贴被截断、分段后反复重抄要求 → 按预算拆成逐轮提示词，每轮交固定笔记，最后一条汇总收束 |

## 目录

- `projects/` — 每个作品一个目录，网页作品入口为 `projects/<目录>/index.html`（在线地址 `https://liuyi-07.github.io/daily-builds/projects/<目录>/`）
- `templates/` — 项目 README 与 `meta.json` 模板
- `index.html` — 首页：实时进度板 + 本周主题（`<!-- WEEK:START -->` 到 `<!-- WEEK:END -->` 之间每周六更新）+ 作品墙
- `status.json` — 当前状态（idle / running / shipped / skipped / aborted）、阶段、一条进度消息、预算；每次阶段变化由 `scripts/status.mjs` 写入并单独提交推送
- `projects.json` — 已发布作品索引，由 `scripts/add-project.mjs` 从各作品的 `meta.json` 登记生成
- `scripts/` — `budget-check.mjs` 费用闸门、`status.mjs` 进度写入、`add-project.mjs` 作品登记、`check-site.mjs` 首页自检及测试
- `journal/` — 每次运行的日志、调研与被否原因、周复盘
- `ideas/THEMES.md` — 主题周表（本周主题、已发布、下周主题）
- `ideas/BACKLOG.md` — 选题池（`[用户]` 条目优先）

## 验证方式

每个项目目录的 `README.md` 都写明「调研 / 以前 vs 现在 / 怎么验证」，并记录当次真实运行过的验证结果。仓库级脚本示例：

```bash
node scripts/budget-check.mjs --new --cap 3   # 开始一轮预算
node scripts/budget-check.mjs --cap 3         # 随时查看已用/剩余与当前计价时段
node scripts/status.mjs set --state running --stage research --message "调研中：长文分块器" --cap 3   # 写进度
node scripts/add-project.mjs projects/<日期-名称>   # 发布作品后登记进作品墙
node --test scripts/                               # 全部脚本测试
node scripts/check-site.mjs                        # 首页与数据文件自检
```

## License

[MIT](LICENSE)

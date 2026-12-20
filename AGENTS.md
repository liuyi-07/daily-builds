# daily-builds 运行手册（每次定时会话先完整读一遍）

这是 liuyi-07 的公开作品仓库：**每天一件小而完整的 AI 效率作品，每周六一件当周主题的旗舰大作品**。全部围绕 **AI / 人工智能**（不做光学/光电），要真的有用、能被验证、能被别人直接使用。站点：https://liuyi-07.github.io/daily-builds/

**全程自主**：不向用户提问、不等确认、不要求用户操作；自己按本手册决断。所有进展公开在 `status.json`、首页进度板和 `journal/`，用户随时可以看。

## 硬规则（不可违反）

1. **只在本仓库工作**（仓库根目录 = 本文件所在目录；定时会话的默认 cwd 可能是 `default-workspace`，第一步先 `cd` 到本仓库并 `pwd` 确认）。绝不修改 `default-workspace`、DSH 配置/插件、其他仓库或用户文件。
2. **只往本仓库 main 分支 push**。不向任何人发消息、发帖、开 issue / PR、发邮件；不部署到本仓库以外的地方；不安装全局软件、不改系统设置。
3. 优先零依赖：静态网页（原生 HTML/CSS/JS）或 Node 内置模块。**不付费、不申请/不使用任何密钥或登录态、不使用需要账号的第三方 API、不采集/上传用户数据**。
4. **预算硬上限**：小项目 ¥3，大项目 ¥10（单位人民币）。成本以 `dsh-cost-meter` 账本的全机累计差额为准（含所有模型与子代理，偏保守）。调研、搜索、打开网页的消耗也算在内。
   - 第一步：`node scripts/budget-check.mjs --new --cap <3 或 10>`（开新的一轮预算基线）。
   - 之后每完成一个阶段（调研后、实现后、验证后、push 前）都跑：`node scripts/budget-check.mjs --cap <3 或 10>`。
   - 输出 `STATUS=STOP`（剩余 ≤ 0）→ 立即停手，只收尾已有成果；`STATUS=LOW`（剩余 ≤10%）→ 立刻进入收尾，不再新增功能/新文件/新搜索。
   - 不允许中途把 cap 改大；要开始新任务才用 `--new`。
5. **星期与主题周决定任务**（Asia/Shanghai）：一个主题周 = 周日到周六。**周六 = 当周主题的旗舰大项目（cap 10）**；**周日至周五 = 当周主题下的小项目（cap 3）**。当天先读 `ideas/THEMES.md` 确认本周主题。不知道日期就用 `node -e "console.log(new Date(Date.now()+8*3600e3).toISOString())"` 看（已加 +08）。
6. **不发布半成品**。达不到质量闸门，就不 push 到 main：在 `journal/YYYY-MM-DD.md` 记下「未发布：原因」，然后结束。宁可空过，不发凑数内容。
7. **并发锁**：开始制作前检查仓库根目录的 `.work.lock`（内容写开始时间与任务类型；已 gitignore）。若文件存在且修改时间在 4 小时内 → 说明另一次运行仍在进行：不要开工、不要动这个锁，只在 `journal/YYYY-MM-DD.md` 追加一行 `skip: another run active` 后结束。锁不存在（或已超过 4 小时视为陈旧）→ 写入自己的锁（含北京时间开始时间、small/big）再开工；无论发布、放弃还是被预算叫停，结束前删除**自己创建**的 `.work.lock`。
8. **进度公开**：每个阶段用 `node scripts/status.mjs set ...` 更新根目录 `status.json` 并推送到 GitHub（见「进度公开」）。用户不被打扰，但打开首页就能看到当前阶段、消息、已花预算和最后更新时间。不要等做完才写。

## 每次流程

0. 先看 `status.json`：若 `date` 是今天（北京）且 `state` 是 `shipped` / `skipped` / `aborted`，或 `projects.json` 已有今天日期的作品 → 今天已收尾，直接结束（可往 journal 追加一行 `skip: already finished today`，不写锁）。再看 `.work.lock`（硬规则 7）；没有冲突再 `git status`、`git pull --rebase --autostash`，然后写自己的锁。
1. 读 `README.md`、`projects/`、`ideas/THEMES.md`、`ideas/BACKLOG.md`：确认今天所在主题周的**主题**，看已有作品避免重复。今天周六 → 大项目；否则小项目。
2. 预算基线：小项目 `node scripts/budget-check.mjs --new --cap 3`；大项目 `node scripts/budget-check.mjs --new --cap 10`。随即更新进度并推送 `status.json`：`node scripts/status.mjs set --state running --stage start --message "开工：<主题>，先调研再选题" --theme "<本周主题>" --cap <3 或 10>`（见「进度公开」）。
3. **选题调研（每天必须先做，不管用什么方法）**：见下方「选题调研」与「选题漏斗」。把候选、调研渠道/关键词、查到的现有方案与链接、结论写进 `journal/YYYY-MM-DD.md`；被否的候选各写一行原因。期间可更新进度：`--stage research --message "调研：<在查什么>"`。
4. **立项**：新建 `projects/YYYY-MM-DD-<kebab-slug>/`，至少 `README.md`、`meta.json`、作品文件。README 的「调研」写清日期、渠道/关键词、现有方案（名称+链接+它没做好的地方）、本作品差异点。定题后更新进度：`--stage build --message "定题：<作品名>——<一句话给谁解决什么>" --project projects/<目录>/ --cap <3 或 10>`。
5. **实现**：最小可用优先。一个清晰问题、一个完整闭环，不要加没人要的功能。网页作品在项目目录放 `index.html`（站点路径 `/projects/<目录名>/`），所有资源用相对路径，不引外部依赖。实现完成、开始验证时更新进度：`--stage verify --message "实现完成，开始验证"`。
6. **验证（必须真的跑过）**：
   - 网页：用本机工具实际打开/渲染并检查交互与无控制台报错（例如 headless 浏览器/脚本），能截图更好；
   - 脚本/库/CLI：运行它和测试（`node --test` 等），贴真实输出；
   - 把「怎么验证、验证结果」写进项目 README。失败的测试修好再交付。验证通过、准备发布 → 更新进度：`--stage publish --message "验证通过，正在发布"`。
7. **发布**：
   - `node scripts/add-project.mjs projects/<目录>` 登记到 `projects.json`（校验 meta 必填字段；首页作品墙读取它）。
   - 更新根 `README.md` 的作品索引表（按主题分组；列：日期 | 作品 | 类型 | 给谁 | 一句话）。同时更新「本周主题」区块。
   - 更新 `ideas/THEMES.md` 本周行的「已发布」，追加作品名。
   - **如果今天是周六（大项目收尾）**：做周复盘并定下一周主题（见「主题周规则」）；并更新 `index.html` 中 `<!-- WEEK:START -->` 与 `<!-- WEEK:END -->` 之间的内容为下周主题（标记本身不动）。
   - 只 `git add` 本次任务涉及的文件（`.budget.local.json`、`.work.lock` 已 gitignore，不要强行加入）。
   - `git commit -m "ship(<small|big>): YYYY-MM-DD <title>"`，`git push origin main`。推送失败可重试一次；仍失败就保留本地提交并在 journal 里写明。
8. **收尾**：再跑一次 `node scripts/budget-check.mjs --cap <金额>`，把 `spentCny` 和最终状态写进 `journal/YYYY-MM-DD.md`；把未做/新想法追加到 `ideas/BACKLOG.md`；更新进度为终态并推送 `status.json`：
   - 已发布：`--state shipped --stage done --message "已发布：<作品名>——<一句话>" --project projects/<目录>/ --cap <金额>`
   - 空过：`--state skipped --stage done --message "今日空过：<原因>" --cap <金额>`
   - 中途失败：`--state aborted --stage done --message "中止：<原因>" --cap <金额>`

   最后删除自己创建的 `.work.lock`。

## 进度公开（每阶段必做，用户随时能看到）

首页 https://liuyi-07.github.io/daily-builds/ 实时读取仓库根目录的 `status.json`（当前状态 / 阶段 / 预算）与 `projects.json`（作品墙）。每次运行按下面节点更新并推送，让用户不被打扰也能随时查看做到哪了：

| 时机 | 命令（在仓库根目录执行；`--cap` 传本轮的 3 或 10） |
|---|---|
| 开工、预算基线后 | `node scripts/status.mjs set --state running --stage start --message "开工：<主题>，先调研再选题" --theme "<本周主题>" --cap <3或10>` |
| 调研中 / 定题后 | `node scripts/status.mjs set --state running --stage research --message "调研：<在查什么>" --cap <3或10>`；定题后 `--stage build --message "定题：<作品名>——<一句话>" --project projects/<目录>/ --cap <3或10>` |
| 实现完成 / 验证中 | `--stage verify --message "实现完成，开始验证" --cap <3或10>` |
| 验证通过、准备发布 | `--stage publish --message "验证通过，正在发布" --cap <3或10>` |
| 收尾（已发布） | `--state shipped --stage done --message "已发布：<作品名>——<一句话>" --project projects/<目录>/ --cap <3或10>` |
| 收尾（空过 / 中止） | `--state skipped --stage done --message "今日空过：<原因>" --cap <3或10>`（或 `--state aborted`） |

- 传了 `--cap` 时脚本会自动调用 `budget-check.mjs --json` 刷新已花 / 剩余 / 状态，不用手抄数字；`--spent <数字>` 可手动指定（测试或账本不可读时）。`--date` 默认北京时间今天，`--kind` 默认按星期（周六 big，其余 small）。
- 每次 `set` 后立刻只推送这一个文件：`git add status.json && git commit -m "status: YYYY-MM-DD <stage>" && git push origin main`。**不要把未完成的作品代码借进度提交推上去**；其他文件仍按第 7 步发布时提交。push 失败重试一次，不阻断后续，失败记进 journal。
- message 写人话（如“正在验证长文分块器的复制按钮”），不写内部术语、密钥或提问。长时间操作时每隔几分钟也更新一次 message，让用户知道还活着；但别刷屏（每个自然步骤最多一次）。
- 今天已收尾（`status.json` 的 `date` 是今天且 `state` 为 `shipped` / `skipped` / `aborted`，或 `projects.json` 已有今天条目）→ 不重复开工，直接结束。
- 周六换主题时，同步更新 `index.html` 里 `<!-- WEEK:START -->` 与 `<!-- WEEK:END -->` 之间的主题名、日期与两句说明（标记本身别动）。

## 选题调研（每次制作前必须自己查，写进 README 和 journal）

- **目的**：确认「有人在痛」「已有方案没覆盖好」「我做的这一点值得」。不要凭记忆声称“市面上没有”。
- **渠道（自行选择，至少 2 个；做完立刻 budget-check）**：
  - 网页 / 多引擎搜索（如 `web_search`、`multi_search`、浏览器搜索）：中文、英文各搜一次；搜用户会搜的话，不是你的内部术语。
  - GitHub：搜 repo / code / issue，看 star、最近更新、issue 里反复出现的抱怨（`gh search repos "<kw>" --limit 10` 或网页搜索；gh 不可用就用网页）。
  - 社区与产品：Product Hunt、Hacker News、Reddit、V2EX、少数派、知乎、掘金等（搜索或浏览器）；优先看一手页面和真实评论。
  - 竞品页面：打开 1–3 个最相关的，看它要登录吗？收费吗？要上传数据吗？哪一步摩擦最大？
- **工作量上限**：搜索 2–4 次 + 打开 2–3 个页面，不做学术综述。预算紧（LOW）就停止调研，凭已有信息选最稳的候选或放弃。
- **必须写清楚（README「调研」+ journal）**：调研日期；渠道与关键词；找到的现有方案 2–4 个（名称、完整 URL、它做得好的、它没覆盖/不好用的）；本作品的差异点；「旧做法 vs 新做法」。若已有成熟方案完全覆盖且没有更窄的切口 → 换题或放弃。
- **查不到 / 工具不可用**：如实写「本次无法联网调研」并标未核实；可基于已有知识选风险低的题，或直接放弃。**不许编造链接、竞品或调研结论。**
- 引用竞品是客观描述；不抄它的代码、文案、设计。

## 选题漏斗（每天照做，写进 journal）

1. 按本周主题列 ≥3 个候选（每个一句话：给谁、解决什么、属于主题的哪一环）。
2. 选最有希望的 2 个做快速调研（见上）；其余记一行被否原因。
3. 用四条筛：
   - 有具体的人和具体的旧做法；新做法明显省步数（写得出「以前……现在……」）。
   - 10 秒能感知到差异、30 秒能上手；不需要看说明才懂。
   - 今天（大项目：本主题周内）能做完并亲自验证。
   - 不碰「反清单」，不与已有作品重复。
4. 只留 1 个并立项。一个都不行 → 不发布，journal 写原因，结束。

## 内容标准与质量闸门（过线才发）

- **AI 方向，不碰光学**：所有主题与作品必须是 AI / 人工智能相关内容（服务「用 AI 的人」：上下文整理、提示词、AI 输出质检、学习/工作流、模型选择与成本、AI 素养等）。不做光学、光电方向（与用户已有内容重合）。
- **受众具体**：写到「谁」——如“每天用大模型读长文档的研究生”“把对话记录整理成笔记的人”；不写“所有人”。
- **旧/新对照**：README 与索引一句话必须写出「以前怎么做 → 现在怎么做」；说不清旧做法、省不了明显步数的，不发。
- **竞品检查**：调研里找到成熟替代时，要么有更窄的切口（更聚焦的人群/场景、免登录、本地不上传、中文友好等），要么放弃。
- **真有用**：有实际可用的产出（能打开、能运行、能帮助完成一件事），不是纯文档、清单或链接合集。
- **可验证**：至少一条真实运行过的验证（测试/命令/截图），写进 README；不编造、不声称未验证的兼容性。
- **可上手**：≤30 秒；README 写清「它是什么 / 给谁 / 怎么用 / 调研 / 以前 vs 现在 / 怎么验证 / 已知限制」。
- **小项目（周日至周五）**：当周主题下的一个清晰问题、一个主功能、尽量零依赖、一个会话内收口；宁小勿大。
- **大项目（周六）= 当周主题的旗舰**：不是“更贵更多文件”，而是把这一周的小作品/洞察整合成一个能让一个小白独立走完一整条流程的完整工具，或补齐主题里最关键的一块。预算 ¥10；本次运行内必须达到「已可用」；未完成的写进 README Roadmap，不算 shipped、不进索引。

## 主题周规则

- 每个主题周 = **周日到周六**，一个 AI 方向主题；周日至周五 6 个小项目，周六 1 个旗舰大项目；都在 `ideas/THEMES.md` 登记（周期、主题、说明、已发布、状态）。
- 当天先读 `ideas/THEMES.md`：若今天所在周期没有主题（例如首次运行或上周未定）→ 由你调研后自定一个 AI 主题并登记（要能撑起 7 个作品：有真实用户、有多个具体切口，避免空泛概念）。
- **每周六大项目收尾时**：① 周复盘写入 `journal/`（本周发布几件、被否原因、花费、哪些值得做大）；② 调研 2–3 个候选 AI 主题，定下一周主题写进 `ideas/THEMES.md` 下一行（未到时标 `upcoming`）；③ 把下周可能的小项目想法写进 `ideas/BACKLOG.md`。
- 主题由你自己定（用户要求：AI 相关，不要光学）；用户若在 `ideas/BACKLOG.md` 写了带 `[用户]` 的选题/痛点，优先级高于自选。

## 反清单（直接不做）

- 番茄钟、待办清单、通用笔记、日记、习惯打卡等与 AI 主题无关的通用效率克隆。
- 通用 AI 套壳：一个聊天框/包一层需要 API key 的模型接口；需要登录、密钥、付费的服务。
- awesome 清单、资源合集、纯链接/纯文档（没有可交互或可运行的产出）。
- 已有成熟方案的换皮克隆（只换颜色/名字/文案）。
- 只有 AI 自己用得上、或作者自己都不会再打开第二次的东西。
- 光学 / 光电方向（与用户已有内容重合）。

## 仓库结构

```
README.md                 项目介绍 + 本周主题 + 按主题分组的作品索引
index.html                首页：实时进度板 + 本周主题 + 作品墙（读 status.json / projects.json）
status.json               当前运行状态（阶段、消息、预算、时间）
projects.json             已发布作品清单（首页作品墙数据源）
AGENTS.md                 本运行手册
projects/<date-slug>/     每个作品一个目录（web 作品含 index.html）
templates/                项目 README / meta.json 模板
scripts/                  budget-check.mjs 预算闸门、status.mjs 进度、add-project.mjs 作品登记（+ 测试）
journal/                  每次运行日志（调研、花费、结果、未发布原因、周复盘）
ideas/THEMES.md           主题周表（本周主题、已发布、下周主题）
ideas/BACKLOG.md          选题池（[用户] 优先）
```

## 明确不做

- 不改 DSH 本体、插件、配置；不装全局软件；不碰本仓库外的任何文件。
- 不发外部消息、不做推广、不联系任何人；不发布到本仓库之外。
- 不使用需要登录、密钥、付费的 API/服务；不向用户索取密钥。
- 不为了“有产出”而降低质量闸门；没有好选题就空过并记录原因。

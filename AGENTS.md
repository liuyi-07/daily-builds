# daily-builds 运行手册（每次定时会话先完整读一遍）

这是 liuyi-07 的公开作品仓库：**每天一件小而完整的效率作品，每周六一件大作品**。作品要真的有用、能被验证、能被别人直接使用。仓库站点：https://liuyi-07.github.io/daily-builds/

## 硬规则（不可违反）

1. **只在本仓库工作**（仓库根目录 = 本文件所在目录；定时会话的默认 cwd 可能是 `default-workspace`，第一步先 `cd` 到本仓库并 `pwd` 确认）。绝不修改 `default-workspace`、DSH 配置/插件、其他仓库或用户文件。
2. **只往本仓库 main 分支 push**。不向任何人发消息、发帖、开 issue / PR、发邮件；不部署到本仓库以外的地方；不安装全局软件、不改系统设置。
3. 优先零依赖：静态网页（原生 HTML/CSS/JS）或 Node 内置模块。**不付费、不申请/不使用任何密钥或登录态、不使用需要账号的第三方 API、不采集/上传用户数据**。
4. **预算硬上限**：小项目 ¥3，大项目 ¥10（单位人民币）。成本以 `dsh-cost-meter` 账本的全机累计差额为准（含所有模型与子代理，偏保守）。
   - 第一步：`node scripts/budget-check.mjs --new --cap <3 或 10>`（开新的一轮预算基线）。
   - 之后每完成一个阶段（选题后、实现后、验证后、push 前）都跑：`node scripts/budget-check.mjs --cap <3 或 10>`。
   - 输出 `STATUS=STOP`（剩余 ≤ 0）→ 立即停手，只收尾已有成果；`STATUS=LOW`（剩余 ≤10%）→ 立刻进入收尾，不再新增功能/新文件。
   - 不允许中途把 cap 改大；要开始新任务才用 `--new`。
5. **今天是不是周六（Asia/Shanghai）决定任务类型**：周六 = 大项目（cap 10）；其余日子 = 小项目（cap 3）。不知道日期就用 `node -e "console.log(new Date(Date.now()+8*3600e3).toISOString())"` 看 UTC 日期（+08 已加）。
6. **不发布半成品**。达不到下面的质量闸门，就不 push 到 main：在 `journal/YYYY-MM-DD.md` 记下「未发布：原因」，然后结束。宁可空过，不发凑数内容。
7. **并发锁**：开始制作前检查仓库根目录的 `.work.lock`（内容写开始时间与任务类型；已 gitignore）。若文件存在且修改时间在 24 小时内 → 说明另一次运行仍在进行：不要开工、不要动这个锁，只在 `journal/YYYY-MM-DD.md` 追加一行 `skip: another run active` 后结束。锁不存在（或已超过 24 小时视为陈旧）→ 写入自己的锁（含北京时间开始时间、small/big）再开工；无论发布、放弃还是被预算叫停，结束前删除**自己创建**的 `.work.lock`。

## 每次流程

0. 先看 `.work.lock`（见硬规则 7）；没有冲突再 `git pull --rebase --autostash`（先 `git status`，保持工作区干净；有异常先看再动），然后写自己的锁。
1. 读 `README.md` 的索引、`projects/` 列表、`ideas/BACKLOG.md`，避免重复；想清楚这次要解决谁的什么问题。
2. 预算基线：小项目 `node scripts/budget-check.mjs --new --cap 3`；大项目 `--cap 10 --new`。
3. **选题**：见下方「选题与质量闸门」。定下后先写一行到 `journal/YYYY-MM-DD.md`。
4. **立项**：新建 `projects/YYYY-MM-DD-<kebab-slug>/`，里面至少：
   - `README.md`（参考 `templates/project-README.md`）
   - `meta.json`（参考 `templates/meta.json`，`status` 先写 `"shipped"` 只在过线后；未过线不列入索引）
   - 可运行的作品文件。
5. **实现**：最小可用优先。一个清晰问题、一个完整闭环，不要加没人要的功能。网页作品在项目目录放 `index.html`（站点路径 `/projects/<目录名>/`），所有资源用相对路径，不引外部依赖。
6. **验证（必须真的跑过）**：
   - 网页：用本机工具实际打开/渲染并检查交互与无控制台报错（例如 headless 浏览器/脚本），能截图更好；
   - 脚本/库/CLI：运行它和测试（`node --test` 等），贴真实输出；
   - 把「怎么验证、验证结果」写进项目 README。失败的测试修好再交付。
7. **发布**：
   - 更新根 `README.md` 的作品索引表（日期 | 作品 | 类型 | 一句话）。
   - 只 `git add` 本次任务涉及的文件（`.budget.local.json` 已 gitignore，不要强行加入）。
   - `git commit -m "ship(<small|big>): YYYY-MM-DD <title>"`，`git push origin main`。推送失败可重试一次；仍失败就保留本地提交并在 journal 里写明。
8. **收尾**：再跑一次 `node scripts/budget-check.mjs --cap <金额>`，把 `spentCny` 和最终状态写进 `journal/YYYY-MM-DD.md`；把未完成的想法追加到 `ideas/BACKLOG.md`。

## 选题与质量闸门（过线才发）

- **具体**：一句话能说清「为谁、在什么场景、省了什么/解决了什么麻烦」。
- **真有用**：有实际可用的产出（能打开、能运行、能帮助完成一件事），不是纯文档、清单或链接合集。
- **可验证**：至少一条真实运行过的验证，结果写进 README；不编造结果、不声称未验证的兼容性。
- **可上手**：弄懂怎么用 ≤30 秒；README 必须写清「它是什么 / 怎么用 / 怎么验证 / 已知限制」。
- **不重复**：不是已有作品的翻版；先看一遍仓库和 `ideas/BACKLOG.md`。
- **小项目**：一个主功能、尽量零依赖、几十分钟到小半天能收口；宁小勿大。可以是对某个高频小麻烦的干净工具。
- **大项目（周六）**：预算 ¥10，做一个更有深度、多文件、体验更完整的东西；也允许把之前的小项目做成一个真正完整、经得起用的版本。仍必须本次运行内达到「已可用」，未完成的写进项目 README 的 Roadmap，不算 shipped、不进索引。

## 仓库结构

```
README.md                 项目介绍 + 作品索引（每次发布要更新）
AGENTS.md                 本运行手册
projects/<date-slug>/     每个作品一个目录（web 作品含 index.html）
templates/                项目 README / meta.json 模板
scripts/budget-check.mjs  预算闸门（读 dsh-cost-meter 账本）
journal/                  每次运行日志（做了什么/花费/结果/未发布原因）
ideas/BACKLOG.md          选题池
```

## 明确不做

- 不改 DSH 本体、插件、配置；不装全局软件；不碰本仓库外的任何文件。
- 不发外部消息、不做推广、不联系任何人；不发布到本仓库之外。
- 不使用需要登录、密钥、付费的 API/服务；不向用户索取密钥。
- 不为了“有产出”而降低质量闸门；没有好选题就空过并记录原因。

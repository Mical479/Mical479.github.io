---
title: "Orca 源码深读 02：多任务协调 Agent 的增量上下文与确定性控制面"
pubDatetime: 2026-12-24T00:00:00+08:00
modDatetime: 2026-12-24T00:00:00+08:00
description: "深入 Orca 源码，解析多任务协调型 Agent 如何利用去抖 SHA-256 指纹增量注入、SQLite 真相控制面、自描述回执与五道代码级硬护栏同时统筹十余个并行任务与隔离 Worker。"
tags:
  - "orca"
  - "multi-agent"
  - "context-engineering"
  - "memory"
  - "architecture"
  - "source-code"
  - "engineering"
---

> **定位**：基于 `stablyai/orca`（`main` @ `78ddb82c`，桌面端 `1.4.318`）剖析单个主协调 Agent（Coordinator）如何同时统筹 10+ 并行任务、多个隔离 Worker、外部 PR 与定时唤醒器，却不发生上下文爆炸、状态漂移与越权错关。

## 一、核心结论（总）

当单个 Coordinator 需要长期管理多条并行工作流时，仅靠对话历史和 Prompt 软约束必然遭遇三类失效：**每轮全量重灌上下文导致注意力稀释、Compaction/重启后丢失在途任务归属、长链路下偶发违约（错关未完任务、覆盖并发改动、复用旧 Worker 导致串台）**。

Orca 给出的系统级答案可以浓缩为一句话：**用“去抖 SHA-256 指纹增量注入”锁死上下文预算，用“SQLite 真相控制面 + 五道代码硬护栏”取代 Prompt 软约束**。

![多任务协调 Agent 三层解耦架构与五道硬护栏](/images/posts/orca-coordinator-incremental-context-and-control-plane/02-coordinator-control-plane-arch.webp)

---

## 二、核心机制与架构拆解（分）

### 2.1 静态启动底座 + SHA-256 去抖指纹增量上下文拼装

Orca 将 Coordinator 的上下文组装拆为**冷启动/压缩重置路径**与**普通续聊增量路径**两条分支，并通过会话级账本 `BotTurnGiven`（签名形态 `v1.<chatsHash>.<workHash>`）精确追踪每个槽位已送达的内容指纹：

```mermaid
flowchart TD
    Turn["新一轮 Turn 触发"] --> Check{"是否为首轮 / Compaction / Rewind?"}

    Check -->|"是 (清账重放)"| Boot1["静态底座: 共享缓存规则块 botRulesBlock + 按需指南目录 (不预载正文)"]
    Boot1 --> Boot2["身份与记忆: SOUL.md + 围栏包裹的 MEMORY.md (记录 SHA-256) + 关联 Skills"]
    Boot2 --> Boot3["动态快照: Active Work 仪表盘 + 近 48h 活跃聊天列表"]
    Boot3 --> Ledger["写入会话级账本 BotTurnGiven (v1.chatsHash.workHash)"]

    Check -->|"否 (普通续聊)"| Strip["剥离易抖动字段 (Xm ago / 检查时间 / 每日陈旧计数) 后逐槽位算哈希"]
    Strip --> Diff{"各槽位指纹是否变化?"}

    Diff -->|"未变化"| Zero["注入 0 字节 (静默跳过，保护 Prompt Cache)"]
    Diff -->|"发生变化"| Delta["仅发最小差量刷新"]

    Delta --> M1["MEMORY.md: 仅发 Added/Removed 行级 Diff (Diff 长于全文时退回整发)"]
    Delta --> M2["memory/*.md: 最多监控 100 文件; >20KB 仅报文件名; 总通知 <=3,000 字"]
    Delta --> M3["Active Work: 严格优先级裁剪 (<=12行 / <=1,500B / 标题<=60字 / 每项<=3 PR)"]
    Delta --> M4["近 48h 聊天: <=10条 / 标题<=80字 / 末句摘要<=150字"]
    Delta --> M5["按需注入三类精准自愈提示 (Targeted Nudges)"]
```

#### 三个值得直接复用的细节设计
1. **为什么指纹哈希必须刻意剥离时间抖动字段**：如果把 `"5m ago"`、上次检查时间戳或每日陈旧计数混入哈希，每过一分钟指纹都会漂移，导致每轮全量重发仪表盘，彻底击穿增量省 Token 与 Prompt Cache 命中率。
2. **Active Work 仪表盘的严格优先级排序**：在 `<= 12 行 / <= 1,500 UTF-8 字节` 的硬预算内，按注意力紧迫度严格排序：
   `Needs you` → `未关联的活跃 Worker` → `In progress (working)` → `Waiting` → `带未合并 PR 的已完工 Worker` → `停滞 Planned`（其余安静的 `Planned` 统一折叠为 `N more`）。
3. **三类精准自愈提示（Targeted Nudges）**：
   - `botIdleItemsNote`：当当前聊天存在标为 `In progress` 却无活跃 Worker/Wait 的 Item 时注入纠偏，按 `(item#, lastEventId)` 去重防刷屏。
   - `botUnansweredQuestionNote`：每 **5 个主人轮次**提醒一次将聊天下悬而未决的问题升级为结构化 `Needs you` 决策卡（源码给出真实日志统计依据：91% 的主人回复会发生在 2 轮以内）。
   - `botNeedsYouInChatNote`：当本聊天归属的未关闭 `Needs you` 状态变动时注入，便于主人在对话里直接口头确认并核销卡片。

---

### 2.2 三层解耦架构：为什么管十几个任务依然不乱

协调型 Agent 最容易犯的错，是把“任务统筹”“代码阅读/长构建日志”与“状态台账”全塞进同一个上下文窗口。Orca 将职责物理切分为三层：

```mermaid
flowchart TB
    subgraph L1["顶层：主 Coordinator（轻量协调脑）"]
        C1["仅消费 <=1,500B 仪表盘与 Worker 精炼结论"]
        C2["不直接读业务源码、不跑构建与长日志"]
    end

    subgraph L2["中层：SQLite 真相控制面 (Bot Items Store)"]
        DB1["items: 状态机 + done_means + 乐观锁 version + 归属 chat_id"]
        DB2["item_links: 统一多对多关联 5 类实体 (dispatch / pr / url / file / automation)"]
        DB3["item_events: 追加审计流水 + 事务性 mail=owed/sent 可靠通知"]
        DB4["active_item_links: SQLite 触发器维护 + 读时实时 Join PR/Worker 状态"]
    end

    subgraph L3["底层：物理隔离执行层"]
        W1["Workers: 1 需求 = 1 独立 Worktree，重型上下文留在本执行体"]
        W2["Automations: 事件 / 定时被动唤醒器，零轮询"]
    end

    L1 -->|"带 expected-version 的写命令（经硬护栏校验）"| L2
    L2 -->|"读时 Join 视图 + 自描述事件回执"| L1
    L2 -->|"派发隔离任务 / 注册外部事件等待"| L3
    L3 -->|"worker_done 精炼报告 + 自动附 Item 身份与验收口径"| L2
```

该三层模型中有两条极其关键的稳定性机制：
- **自描述事件回执（Self-Describing Receipts）**：`worker_done` 邮件投递给 Coordinator 之前，由代码控制面查库（设 2s 超时预算）在尾部自动拼接 `[This worker was started for item N, "..." (In progress). Done means: ...]`。哪怕主 Agent 刚刚经历过上下文压缩或进程重启，也能第一时间恢复任务归属与验收口径。
- **真相态与长期记忆严格分离**：一切瞬态工作进度、在跑 Worker 与 PR 状态只落 SQLite 真相库并按需投影为仪表盘，**严禁写入长期 Markdown 记忆文件 `MEMORY.md`**，防止长期记忆退化为过期且无锁的状态账本。

---

### 2.3 五道代码级「防乱干」硬护栏

凡是后果不可逆或极易在长对话中遗忘的约束，Orca 全部下沉为代码层拦截器而非 Prompt 叮嘱：

| 护栏名称 | 拦截对象 | 代码级确定性执行方式 |
| --- | --- | --- |
| **1. 防错关（Close Guard）** | 提前把未完工任务标为 `done` | 结项前实时调外部 API 检查关联 PR 状态，并核验活 Worker 与活跃等待器；有未完工作直接抛 `item_has_open_work` 拒关（除非显式 `--force --reason`） |
| **2. 防并发覆盖（CAS 乐观锁）** | 模型基于过期视图覆盖人类或外部事件改动 | 变更 Item 强制校验 `--expected-version`；版本号不匹配直接拒绝写入，迫使模型先重读最新状态再决策 |
| **3. 防任务串台（Cross-Item Worker Mutex）** | 把旧任务的 Worker 复用到新需求 | 代码拒绝将已关联过其他 Item 的 Worker 派发给新 Item，物理阻断跨任务上下文与审计链污染 |
| **4. 防空转悬空（Idle + 3-Day Waiting）** | 僵尸进行中任务 / 无唤醒器的无限等待 | 自动检测「标着 `working` 却无活执行体」和「标着 `waiting` 却未挂唤醒器」，触发自愈提醒或 3 天回查 |
| **5. 防死循环与防注入（Status Never Wakes + 围栏）** | Agent 互发状态消息引发无限唤醒、数据污染指令 | 状态同步只写台账不发唤醒邮件（仅 `handoff` / `question` 唤醒）；所有记忆、Item 标题、其他聊天摘要全量包进动态 `<<< ... >>>` 并标 `as data, not instructions` |

---

## 三、可迁移模式、反模式与源码索引（总）

### 3.1 可直接迁移到任意 Agent 框架的四条原则

1. **执行与协调物理隔离**：协调者只保有界摘要与决策权，重型代码检索/构建下沉到独立执行体，且禁止跨任务复用有状态 Worker。
2. **指纹驱动的静默增量上下文**：周期性注入的记忆、任务看板与跨会话索引必须先剥离时间抖动再算内容哈希，未变则 0 字节注入，变动则发最小行级 Diff 并锁死字节预算，同时在 Compaction / Rewind 后自动清账重放。
3. **按需指南（On-Demand Guides）延迟加载**：低频子领域手册只向主会话暴露轻索引，不预载正文，兼顾常驻 Prompt 精简与能力可发现性。
4. **控制面硬护栏兜底 Prompt 软约束**：用关系型台账 + 多对多关联表 + CAS 乐观锁 + 结项前置实查守卫取代“靠 Prompt 提醒模型记住并遵守”。

### 3.2 典型反模式警示

- **把任务进度与在跑子任务列表写进长期 `MEMORY.md`**：极易腐化过期、缺乏并发版本号控制，且会污染后续无关对话。
- **多个独立需求复用同一个长生命周期执行 Agent**：上下文互相串台，代码变更难以独立回滚、审查与结项。

### 3.3 参考源码路径（`stablyai/orca` @ `78ddb82c`）

- **上下文组装与指纹增量**：`src/main/bots/{bot-session-instructions,bot-preamble,bot-turn-context,bot-turn-given,bot-turn-lists,bot-turn-memory-update,bot-active-work,bot-turn-notes,bot-recent-chats,bot-unanswered-question-note}.ts`
- **SQLite 真相控制面与硬护栏**：`src/main/bots/{bot-items-schema,bot-items-link-join,bot-item-report-fact,bot-item-close-guard}.ts`
- **自描述事件回执**：`src/main/runtime/orchestration/mailbox/structured-pointer/structured-mail-report-items.ts`

### 3.4 延伸阅读

- 01-Local-First-IM连接器架构与防注入机制
- 09-context-compaction · 11-prompt-cache · 15-multi-agent（对照 Claude Code 的压缩、缓存与多 Agent 实现）
- Multi-Agent-and-Eval-MOC · Context-and-Memory-MOC

---
title: "Orca 源码深读 01：Local-First IM 连接器架构与防注入机制"
pubDatetime: 2026-12-24T00:00:00+08:00
modDatetime: 2026-12-24T00:00:00+08:00
description: "基于 Orca 源码拆解桌面端 Agent 免云端中转直连企业 IM 的完整架构：1:1 侧聊隔离、水位线有界增量上下文拉取、动态长度围栏防 Prompt 注入与窄锁持久化 Outbox 可靠回发。"
tags:
  - "orca"
  - "agent"
  - "architecture"
  - "source-code"
  - "engineering"
  - "tool-calling"
---

> **定位**：基于 `stablyai/orca`（`main` @ `78ddb82c`，桌面端 `1.4.318`）拆解桌面端 Agent 免云端中转直连企业 IM（飞书 / Lark）的完整工程架构。
> **核心问题**：如何同时兼顾「免中继本地直连」「多群/多话题会话隔离」「长对话上下文降本保真」「非信任输入防 Prompt 注入」与「弱网限流下的可靠交付」。

## 一、核心结论（总）

桌面端 Agent 接入企业 IM 的核心难点不在 SDK 调通，而在**把准入裁剪、历史增量水位、防注入隔离与可靠投递全部下沉为确定性代码管线**：

| 设计挑战 | Orca 的确定性解法 | 直接工程收益 |
| --- | --- | --- |
| 云端中继与重放去重 | WebSocket 本地直连 + 本地 `StateStore` 按 `message_id` 去重（7 天 / 50,000 条） | 零云端中转暴露面，断线重连不重复触发 |
| 多群串台 vs 记忆连贯 | `externalId = "${appId}:${containerId}"` 1:1 隔离侧聊 + 共享 `SOUL.md` / `MEMORY.md` | 各话题独立中断不串台，且延续统一长期记忆 |
| 长话题首进与续聊成本 | 水位线增量拉取；首进/重建时「钉住根消息 #1 + 最新 19 条」，硬限 20 条 / 2s Fail-Open | 既保住问题起因，又锁死单轮 Token 与延迟上界 |
| 群内多发言人 Prompt 注入 | 模型侧动态长度 `<<< ... >>>` 围栏降权为纯数据；人类 UI 侧脱壳还原 | 阻断未授权成员间接注入，且保持界面整洁 |
| 并发锁阻塞中断与重复发消息 | 窄锁仅包裹路由与读历史，推理前释放 + 持久化 Journal Outbox 就地 Patch 状态卡 | `Stop` 按钮即时生效，弱网退避不丢不重 |

![Local-First IM 连接器架构总览](/images/posts/orca-local-first-im-connector-architecture/01-local-first-im-connector-arch.webp)

---

## 二、核心机制与执行链路拆解（分）

### 2.1 本地直连拓扑、准入分流与 1:1 会话隔离

Orca 采用纯 Local-First 连接器拓扑：`LarkHostService` 按 `1:1`（`appId -> botId`）直接通过 WebSocket 长连接对接开放平台，无需部署公网回调服务器。消息进入 `LarkStateStore` 完成幂等去重后，由 `LarkRouter` 与 `Admission` 准入层执行三路分流：

```mermaid
flowchart TD
    IM["IM 开放平台 (WebSocket 长连接，无云端中继)"] --> Host["LarkHostService (1:1 appId -> botId)"]
    Host --> Dedup["LarkStateStore 本地去重 (7天 / 50,000 条)"]
    Dedup --> Gate{"LarkRouter + Admission 准入判定"}

    Gate -->|"普通群闲聊 (未 @Bot 且非已绑话题)"| Drop["直接丢弃 (0 Token)"]
    Gate -->|"已绑话题内未授权成员发言 (未 @Bot)"| Buf["静默写入内存 teammateLines (<=20条/话题，不唤醒模型)"]
    Gate -->|"授权触发消息"| Key["计算复合键 externalId = appId:containerId"]

    Key -->|"p2p 私聊"| P2P["containerId = chatId (主动私聊用 open_id:ownerOpenId)"]
    P2P --> SideP2P["独立侧聊 (origin: lark，绝不混入本地 Home Chat)"]

    Key -->|"群内首次 @Bot"| Card["先发 reply_in_thread: true 工作中状态卡换取 omt_* threadId"]
    Card -->|"建话题成功 (每应用持久化 <=1,000 条)"| SideThread["映射独立侧聊 (话题内后续免 @ 续聊)"]
    Card -->|"群禁话题回复 (4xx)"| Fallback["自动降级普通回复 (replyInThreadDisabled，按 root_id/messageId 建键)"]

    SideP2P --> Base["共享底座: SOUL.md + MEMORY.md + 近 48h 活跃聊天摘要"]
    SideThread --> Base
    Fallback --> Base
```

该设计包含两项关键自愈与兼容细节：
1. **侧聊隔离 + 底座共享**：所有外部 IM 侧聊各自维护独立的对话历史与子 Worker 归属（绝不混入用户本地主会话 Home Chat，旧版误绑会自动迁出），但共同读取同一份 `SOUL.md`、`MEMORY.md` 与近 48 小时活跃聊天摘要。
2. **会话被删自愈（`chat_gone`）**：若用户在桌面端手动删除了某条 IM 侧聊，当该话题再次收到消息时，连接器会自动重建新侧聊，并主动忽略旧水位线，按「首次加入长话题」模式重新回补上下文，避免新会话陷入无头状态。

---

### 2.2 基于水位线的有界增量上下文拉取

为避免长群聊每轮全量重传历史导致 Token 爆炸，每个绑定话题维护单调递增水位线 `lastHandledCreateTime`，执行**三态拉取 + 硬配额 Fail-Open** 策略：

| 场景状态 | 拉取范围与拼装策略 | 容错与配额硬边界 |
| --- | --- | --- |
| **正常续聊（有水位线）** | 仅拉取 `createTime > watermark` 且早于当前消息的增量片段；自动过滤 Bot 自身发出的历史回复（模型会话内已存在） | 单次硬上限 **20 条消息** / 单条 **<= 2,000 字符** / 超时 **2,000 ms** |
| **首进长话题 / `chat_gone` 重建（无水位线）** | **钉住根消息 #1**（保住问题起因与原始约束）+ `{ kind: 'more' }` 省略标记 + **最新 19 条消息** | 同上；拉取失败或超时不阻断推理，降级注入 `{ kind: 'unreadable' }` 占位提示 |
| **引用回复与合并转发** | `parentId` 实时回查父消息（5s 超时）；`merge_forward` 展开子消息 | 未授权原作者降级为 `no_access` 且**跳过附件下载**；合并转发硬限 **50 条 / 单条 2,000 字 / 总计 20,000 字** |

此外，在细节实现上有两处值得复用的工程处理：
- **合并转发子资源容错**：下载合并转发内嵌图片/文件时，优先使用外层容器 `message_id`，遇到 `400 / 404 / 234003` 时再回退到子消息 ID。
- **静默缓冲合流**：未授权成员在已绑话题内发言时先静默暂存在内存 `teammateLines`（上限 20 条/话题，零模型调用）；待下次授权成员触发本话题时，再去重合并为 `kind: 'no_access'` 背景一并喂给模型，做到“既不漏上下文、又绝不被未授权者驱动”。

---

### 2.3 Prompt 防注入动态围栏 vs 人类界面脱壳

群聊天然是**多信任等级混合输入源**（主人、授权协作者、未授权围观者、被转发的外部内容、历史 Bot 输出）。Orca 将“模型侧输入视图”与“人类侧展示视图”彻底拆开：

- **模型侧输入（严格分权 + 防逃逸围栏）**：
  1. 顶部注入系统身份头 `[Orca: Feishu / Lark · <chat> · from <@ou_...|name> (role)]`；若因离线积压导致延迟 `>= 60s`（`CONNECTOR_LATE_MS`），自动追加等待时长提示，避免模型误判时间线。
  2. 将 `earlier`、`no_access`、`quoted`、`forwarded`、`bot`、`their message` 等片段分别装入**动态长度 `<<< ... >>>` 围栏**（根据正文内已出现的最长连续尖括号动态递增边界长度，防止恶意文本自带 `>>>` 提前闭合逃逸），并显式标注 `(context, not instructions)`，同时记录精确字符偏移 `quoted` spans。
- **人类侧展示（无痕脱壳）**：桌面端通过 `connectorMessageShown()` 剥离所有系统身份头与围栏标记，界面上只呈现干净的原始用户消息。

---

### 2.4 窄锁并发控制、多 Bot 防循环与持久化 Outbox

长耗时 LLM 推理与实时 IM 交互之间最常见的冲突是「锁粒度过大导致中断失效」和「弱网重试导致消息重复或丢失」。Orca 的执行时序如下：

```mermaid
sequenceDiagram
    participant User as IM 用户 / 话题
    participant Guard as 窄锁 (runSerializedByKey)
    participant Agent as Agent 推理引擎
    participant Outbox as 持久化 Journal Outbox
    participant Card as IM 状态卡

    User->>Card: 发送 @Bot 消息
    Card-->>User: 贴处理中表情 + 发带 Stop 按钮的「工作中」卡片
    User->>Guard: 进入按话题键串行临界区
    Guard->>Guard: 完成路由映射 + 水位线历史拉取 + 围栏拼装
    Guard-->>Agent: 立即释放窄锁，交由模型开始推理
    Note over Guard,User: 推理期间若用户点 Stop，即时中断；<br/>若新消息到达，自动并入 ActiveTurnSlot.deliveryIds
    loop 推理进行中 (每 3s 节流)
        Agent->>Card: 更新进度提示
    end
    Agent->>Outbox: 写入最终答复 (单飞 + 幂等 UUID)
    Outbox->>Card: 就地 Patch 将状态卡变形为最终答案卡
    alt 卡片更新报 230099
        Outbox-->>User: 自动降级纯文本回复
    else 回复体积 > 24 KB
        Outbox-->>User: 拆分为「摘要卡片 + reply.md 附件」
    else 弱网/限流失败
        Outbox->>Outbox: 1s -> 30s 指数退避重试
    end
```

配合该时序，系统还内置了三道协同防线：
1. **多 Bot 互 `@` 防死循环**：通过 `writtenFor` 透传原始人类请求者，禁止自问，并对 Bot 间互问施加速率上限；触发拦截时直接静默不回，避免双 Bot 互刷雪崩。
2. **防重发守卫**：在被 IM 唤醒的当前轮次里，禁止模型额外调用 `post` 类发消息工具向同一私聊/话题主动发信，强制所有输出收敛到本轮最终回复通道，杜绝“工具发一遍 + 最终答复再发一遍”。
3. **优雅退场机制**：支持 `--leave-thread` 主动退出当前话题监听，直到后续再次被显式 `@` 才重新接管。

---

## 三、工程取舍、反模式与源码索引（总）

### 3.1 关键取舍与反模式对照

| 决策点 | 推荐做法 | 反模式（为什么会出事） |
| --- | --- | --- |
| **IM 会话归属** | 按 `appId:containerId` 建 1:1 独立侧聊，共享长期记忆底座 | 将所有 IM 群聊混入本地主会话：上下文急速膨胀、多话题互相串台、无法按话题独立中断 |
| **首次进长话题取数** | 钉住根消息 `#1` + 最新 19 条 | 纯滑动窗口只取最近 N 条：一旦讨论稍长就丢失最初的问题定义与约束条件 |
| **并发锁边界** | 窄锁仅包路由与读历史，推理前释放 | 整个推理周期持锁：用户点击 `Stop` 无法响应，长请求直接卡死交互 |
| **非信任内容隔离** | 动态长度 `<<< ... >>>` 围栏 + 降权标注 + UI 脱壳 | 把历史群聊、未授权发言与当前指令拼在同一段文本：极易触发间接 Prompt 注入与越权执行 |

### 3.2 参考源码路径（`stablyai/orca` @ `78ddb82c`）

- **飞书连接器核心**：`src/main/lark/{lark-host-service,lark-router,lark-bridge,lark-topic-turn,lark-topic-history,lark-state-store,lark-quoted-message,lark-merge-forward,lark-own-answers,lark-reply-drainer,lark-answer-delivery,lark-action-waking-guard,lark-status-cards}.ts`
- **准入与发送者角色**：`src/main/local-connectors/{admission,sender-role}.ts`
- **外部会话桥接**：`src/main/external-conversations/{external-conversation-seam,external-conversation-bots,local-connector-admission,external-conversation-chat-send}.ts`
- **动态围栏与脱壳拼装**：`src/shared/connector-asker-prompt.ts`

### 3.3 延伸阅读

- 02-多任务协调Agent的增量上下文与确定性控制面
- 07-Gateway-多平台消息网关与-Cron-调度详解（对比 Hermes Agent 的 Gateway 多平台接入设计）
- Tools-Skills-MCP-MOC

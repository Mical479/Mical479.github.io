---
title: "MCP协议详解：Host、Client、Server与JSON-RPC运行机制"
pubDatetime: 2026-04-27T00:00:00+08:00
description: "从工程实现视角拆解 MCP 的 Host-Client-Server 边界、生命周期、JSON-RPC 传输、能力协商与安全隔离机制。"
tags:
  - "AI"
  - "MCP"
  - "Agent"
  - "LLM"
  - "协议设计"
  - "JSON-RPC"
  - "源码与架构"
---

> **定位**：本文面向想真正实现或排查 MCP 的工程读者，重点解释 MCP Host、MCP Client、MCP Server 的职责边界，以及协议层对生命周期、消息格式、传输、能力协商和安全边界的具体规定。
> 适用场景：你正在接入一个 MCP Server、实现自己的 MCP Client/Server、排查工具调用失败，或者想理解为什么 MCP 不是“给模型加几个插件”这么简单。

# MCP协议详解：Host、Client、Server与JSON-RPC运行机制

## 为什么 MCP 的核心不是“工具”，而是边界

MCP 的直觉入口通常是 Tools：模型想查数据库、读文件、调 API，于是通过 MCP 调一个工具。但如果只把 MCP 理解成工具调用协议，会漏掉它最重要的工程设计：MCP 真正标准化的是 **AI 应用怎样在安全边界内连接外部能力**。

在官方架构里，MCP 采用 Host-Client-Server 架构。Host 是 AI 应用容器，Client 是 Host 为某个 Server 创建的隔离连接，Server 则暴露工具、资源和提示模板。这个拆分解决的不是“能不能调工具”，而是几个更底层的问题：

- 谁能看到完整对话？
- 谁负责用户授权和权限确认？
- 多个外部服务之间怎样隔离？
- Server 需要模型能力时，能不能反向请求 LLM？
- 协议升级时，双方怎样知道哪些能力可以用？

![MCP Host Client Server 架构](https://oss.suyang.site/obsidian/2026-04-27/mcp-protocol-deep-dive/01-mcp-host-client-server-architecture.png)

这张图可以先建立一个判断：MCP Server 不是直接挂在模型上的插件，而是挂在 Host 管控下的协议端点。模型通常不会直接和 Server 讲话；Host 负责协调模型、用户权限、上下文聚合和多个 Client 的生命周期。

## MCP 能力什么时候出现：Tools 不是唯一主线

如果只从日常使用看，最容易记住的是 Tools，因为它最像“模型调用函数”。但按协议演进看，MCP 从初始规范开始就不是单一工具协议。2024-11-05 版本已经把 Server Features 分成 Tools、Resources、Prompts，也已经有 Client Features 里的 Roots 与 Sampling；2025-06-18 才新增 Elicitation，让 Server 可以在交互中请求用户补充结构化信息。

![MCP 能力演进时间图](https://oss.suyang.site/obsidian/2026-04-27/mcp-protocol-deep-dive/05-mcp-capability-evolution-timeline.png)

这张时间图里有一个容易忽略的事实：Tools、Resources、Prompts 是 Server 提供给 Client 的能力；Roots、Sampling、Elicitation 是 Client 提供给 Server 的能力。两边方向不同，安全含义也不同。

| 能力          | 首次出现的协议版本  | 方向               | 核心作用                              |
| ----------- | ---------- | ---------------- | --------------------------------- |
| Tools       | 2024-11-05 | Server -> Client | 暴露可执行动作，让模型可在 Host 控制下调用外部能力      |
| Resources   | 2024-11-05 | Server -> Client | 暴露上下文资源，例如文件、记录、schema、应用状态       |
| Prompts     | 2024-11-05 | Server -> Client | 暴露可复用提示模板和工作流入口                   |
| Roots       | 2024-11-05 | Client -> Server | 告诉 Server 哪些本地文件系统边界可见            |
| Sampling    | 2024-11-05 | Client -> Server | 允许 Server 请求 Client/Host 代为调用 LLM |
| Elicitation | 2025-06-18 | Client -> Server | 允许 Server 请求用户补充结构化输入             |

2025-03-26 更像基础设施增强：引入 OAuth 2.1 授权框架、Streamable HTTP、JSON-RPC batching 和 tool annotations。2025-06-18 又移除了 JSON-RPC batching，同时加入 structured tool output、resource links 和 Elicitation。2025-11-25 则继续增强 Elicitation 与 Sampling：前者新增 URL mode，后者支持通过 `tools` 与 `toolChoice` 做采样时的工具调用。

## 每种能力适合解决什么场景

MCP 的六种核心能力可以按“动作、上下文、模板、边界、模型、用户输入”来理解。它们不是互相替代的关系，而是在一次 AI 应用运行里承担不同环节。

| 能力          | 最适合的应用场景                        | 典型例子                                                             | 不适合拿来做什么                                             |
| ----------- | ------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------- |
| Tools       | 需要执行外部动作，并希望模型按 schema 传参       | 查询订单、创建工单、执行 SQL、调用内部 API、触发 CI、搜索网页                             | 不适合承载大量静态上下文；不要把“读一份文档”伪装成工具动作                       |
| Resources   | 需要让模型读取、引用、订阅上下文数据              | 读取代码文件、暴露数据库 schema、提供日志片段、返回设计文档、订阅应用状态变化                       | 不适合执行有副作用的操作；资源读取应该尽量是可观察、可缓存、可复现的                   |
| Prompts     | 需要把某类任务沉淀成可复用工作流入口              | “分析慢查询”“生成 PR 摘要”“解释这个模块”“按公司规范写故障复盘”                            | 不适合替代用户当前意图；Prompt 模板应该服务场景，而不是劫持对话                  |
| Roots       | Server 需要知道自己能访问哪些本地工作区边界       | IDE 告诉代码分析 Server 当前 repo 根目录；桌面应用只暴露某个项目文件夹                     | 不适合当作权限绕过机制；Root 只是边界声明，不代表 Server 可以随意读取所有文件        |
| Sampling    | Server 需要借助 Host 侧 LLM 做中间推理或生成 | 检索 Server 请求模型总结候选文档；代码 Server 请求模型生成补丁说明；多步骤工具 Server 请求模型判断下一步 | 不适合让 Server 直接掌握模型密钥或绕过用户确认；最终模型选择仍应由 Host/Client 控制 |
| Elicitation | Server 执行到一半缺少结构化信息，需要向用户补字段    | 部署工具询问环境名和版本号；报销工具要求发票类型；数据库工具要求确认危险操作原因                         | 不适合弹出任意自由文本骚扰用户；应只请求必要字段，并让 Host 负责展示与校验             |

更具体一点，Tools 是“做事”，Resources 是“给资料”，Prompts 是“给任务入口”，Roots 是“划工作区边界”，Sampling 是“Server 借 Host 的模型能力”，Elicitation 是“Server 通过 Host 向用户补问”。如果一个 MCP Server 设计得比较干净，通常不会把所有需求都塞进 Tools，而是把这些能力拆开：文档通过 Resources 暴露，操作通过 Tools 执行，常用任务通过 Prompts 提供入口，文件边界靠 Roots，必要的推理靠 Sampling，缺字段时才用 Elicitation。

举个 IDE 场景：代码库 Server 可以通过 Roots 知道当前项目目录，通过 Resources 暴露源文件和依赖图，通过 Prompts 提供“解释模块”“生成测试计划”模板，通过 Tools 执行“运行测试”“搜索符号”，在需要模型辅助判断时用 Sampling 请求 Host 侧 LLM，在缺少目标分支、测试范围或确认信息时用 Elicitation 向用户补充结构化输入。这就是 MCP 作为协议组合拳的价值。

![ReAct Agent 中 Roots Sampling Elicitation 的 MCP 流程](https://oss.suyang.site/obsidian/2026-04-27/mcp-protocol-deep-dive/06-mcp-roots-sampling-elicitation-flow.png)

注意这张图里的入口顺序：用户首次请求进入的是 Host 和 ReAct Agent，LLM 先做一次“Thought”，判断是否需要上下文、动作或用户补充信息。只有当 Agent 需要外部能力时，才进入 MCP Client 到 MCP Server 的协议通道；Roots、Sampling、Elicitation 都是在这个受控通道里被 Host 管理的能力，而不是用户请求的第一跳。

## MCP Host：AI 应用的控制面

MCP Host 可以理解为“真正拥有用户会话的应用”。例如桌面 AI 编辑器、IDE、聊天客户端、Agent 工作台，都可以是 Host。Host 的职责不是实现每个外部能力，而是管理能力接入的控制面。

Host 至少承担五件事。

第一，Host 创建和管理多个 MCP Client。每个 Client 对应一个 Server，因此一个 Host 可以同时连接文件系统 Server、GitHub Server、数据库 Server、浏览器自动化 Server。多个 Client 之间彼此隔离，Server A 不天然知道 Server B 的存在。

第二，Host 控制权限与用户同意。工具调用、采样请求、资源读取都可能涉及敏感数据，Host 要决定什么时候展示给用户、什么时候拒绝、什么时候要求二次确认。

第三，Host 负责上下文聚合。Server 只能拿到 Host 决定传给它的上下文。完整对话历史、其他 Server 的返回、用户账户信息，不应该默认暴露给某个 Server。

第四，Host 负责 LLM 集成。Sampling 是一个容易被忽略的机制：Server 可以请求 Client 代为调用模型，但模型密钥、模型选择和用户确认仍在 Client/Host 侧。这让 Server 能实现更强的 agentic 行为，同时不要求 Server 拥有模型 API key。

第五，Host 负责生命周期清理。stdio 模式下 Host 启动 Server 子进程，关闭时关 stdin、等退出、必要时终止进程；HTTP 模式下 Host/Client 负责会话头、连接关闭和重连策略。

## MCP Client：一条连接就是一个隔离会话

MCP Client 是 Host 内部创建的协议对象。它不是用户意义上的“客户端应用”，而是 Host 连接某个 Server 的会话单元。

官方架构强调一个关系：**一个 Client 和一个 Server 之间是 1:1 的 stateful session**。这条规则非常关键，因为它决定了 MCP 的安全边界和状态边界。

Client 的工作包括：

- 发起 `initialize`，完成协议版本和 capability 协商；
- 在协商成功后转发 `tools/list`、`tools/call`、`resources/read` 等请求；
- 处理 Server 发来的通知，例如资源列表变化、工具列表变化；
- 在 Server 请求 sampling、roots 或 elicitation 时，把请求交回 Host 决策；
- 维护 HTTP session id、SSE 重连、stdio 子进程状态等传输细节。

换句话说，Client 是协议适配器，也是隔离阀门。Host 可以有完整视野，但某个 Client 只代表“Host 与某个 Server 的一段受控关系”。

## MCP Server：专注暴露外部能力

MCP Server 的职责是窄而清楚的：提供某类上下文或能力。它可以是本地进程，也可以是远程服务；可以包装文件系统、数据库、搜索服务、内部业务 API，也可以包装一个专门的推理工作流。

Server 主要暴露三类 server feature：

| 能力 | 方法 | 解决的问题 |
| --- | --- | --- |
| Tools | `tools/list`, `tools/call` | 把外部动作声明为可发现、可校验、可调用的工具 |
| Resources | `resources/list`, `resources/read`, `resources/templates/list`, `resources/subscribe` | 把文件、记录、schema、应用状态等上下文用 URI 暴露 |
| Prompts | `prompts/list`, `prompts/get` | 把可复用提示模板交给 Host/Client 选择和填参 |

Server 也可以请求 Client 能力，例如通过 `sampling/createMessage` 请求模型生成，通过 `roots/list` 获取 Host 允许暴露的文件系统根目录，通过 elicitation 请求用户补充结构化输入。但这些能力都必须先在初始化阶段协商成功。

## 生命周期：先协商，再运行，最后关闭

MCP 的生命周期分三段：Initialization、Operation、Shutdown。这个顺序不是建议，而是协议互通的基础。

![MCP 生命周期](https://oss.suyang.site/obsidian/2026-04-27/mcp-protocol-deep-dive/02-mcp-lifecycle.png)

初始化阶段必须由 Client 发起 `initialize` 请求。请求里包含 `protocolVersion`、Client capabilities 和 `clientInfo`。Server 返回自己支持的 `protocolVersion`、Server capabilities、`serverInfo`，以及可选的 `instructions`。

随后 Client 必须发送通知：

```json
{
  "jsonrpc": "2.0",
  "method": "notifications/initialized"
}
```

在这个通知之前，协议对双方有明确限制：Client 在收到 Server 的 initialize 响应前，不应发送除 ping 之外的请求；Server 在收到 initialized 通知前，不应发送除 ping 和 logging 之外的请求。这个约束避免了“能力还没协商完，就开始调用扩展能力”的竞态。

版本协商也发生在 initialize 里。Client 发送自己支持的协议版本，Server 如果支持就返回同版本；如果不支持，则返回另一个自己支持的版本。若 Client 不支持 Server 返回的版本，应断开连接。HTTP transport 在后续请求中还需要带上 `MCP-Protocol-Version: <protocol-version>` 头。

## JSON-RPC 2.0：MCP 消息的骨架

MCP 消息使用 JSON-RPC 2.0 编码，并要求 UTF-8。协议消息分为 request、response、notification 三类。

![MCP JSON-RPC 消息结构](https://oss.suyang.site/obsidian/2026-04-27/mcp-protocol-deep-dive/03-mcp-json-rpc-anatomy.png)

Request 必须包含 `jsonrpc`、`id`、`method`，可选 `params`。`id` 必须是字符串或数字，不能为 `null`，同一会话内请求方不应重复使用 request id。

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/list",
  "params": {}
}
```

成功响应必须带回同一个 `id`，并包含 `result`：

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "tools": []
  }
}
```

错误响应包含 `error.code`、`error.message` 和可选 `error.data`。如果请求本身 malformed，响应中的 `id` 可能不存在或无法匹配。

```json
{
  "jsonrpc": "2.0",
  "id": 5,
  "error": {
    "code": -32602,
    "message": "Invalid params"
  }
}
```

Notification 和 request 最大区别是没有 `id`，因此接收方不能回复 response：

```json
{
  "jsonrpc": "2.0",
  "method": "notifications/tools/list_changed"
}
```

这个设计让 MCP 同时支持同步请求、异步通知和双向请求。所谓“双向”，是指 Server 不只能被动响应 Client；在协商了 client feature 后，Server 也可以向 Client 发起 `sampling/createMessage`、`roots/list` 等请求。

## Tools：动作必须可发现、可描述、可校验

Tools 是最像“插件”的部分，但协议并不鼓励 Server 暴露一个黑箱函数。一个工具至少要能被列出、被描述、被 schema 约束。

`tools/list` 返回工具清单。工具定义通常包含：

- `name`：工具名；
- `title`：给人看的显示名；
- `description`：工具做什么；
- `inputSchema`：参数 JSON Schema；
- 可选 `outputSchema`、`annotations`、`icons` 等。

`tools/call` 调用工具，参数里包含 `name` 和 `arguments`。返回结果通常放在 `content` 数组中，可以包含 text、image、audio 或 resource link。工具失败时，协议层错误和工具业务错误要区分：JSON-RPC error 表示协议调用失败；工具业务失败可以通过 tool result 的 `isError` 表达。

这也是实现 MCP Server 时最常见的分界线：参数不合法、工具不存在、协议状态不对，应该走 JSON-RPC error；目标 API 返回“查询不到数据”“构建失败”这类业务结果，则更适合成为工具返回内容。

## Resources：上下文不是字符串，而是有 URI 的对象

Resources 解决的是“模型要看的上下文从哪里来”。它不是简单把文件内容塞给模型，而是让 Server 用 URI 暴露可发现、可读取、可订阅的上下文对象。

`resources/list` 用于发现资源，支持分页；`resources/read` 用 URI 读取内容；`resources/templates/list` 暴露参数化 URI template；如果 Server 声明了 `subscribe`，Client 还可以订阅单个资源变化，并接收 `notifications/resources/updated`。

资源内容有两类：

- 文本内容：`text` 字段承载内容；
- 二进制内容：`blob` 字段承载 base64 编码数据。

常见 URI scheme 包括 `file://`、`https://`、`git://`，也可以定义自定义 scheme，但必须符合 RFC3986。这里的设计重点是：资源有身份、有 MIME type、有可选 annotations，Host 可以决定怎样展示、筛选、注入上下文，而不是把所有内容都无差别交给模型。

## Prompts：模板是协议资源，不是客户端私货

Prompts 让 Server 暴露可复用提示模板。它的定位不是替代用户提示，而是把某类外部能力的推荐用法、参数化任务和上下文组织方式标准化。

`prompts/list` 返回模板列表，`prompts/get` 根据 name 和 arguments 返回具体 prompt messages。一个数据库 Server 可以暴露“分析慢查询”的 prompt，一个代码库 Server 可以暴露“解释某个模块”的 prompt。Host 可以把这些 prompt 作为 UI 入口、命令面板选项，或者模型可选择的任务模板。

这说明 MCP 不只管工具执行，还管“怎样把外部系统的使用方式交给 AI 应用”。Tools 是动作，Resources 是上下文，Prompts 是操作意图的模板化表达。

## Client Features：Server 反向请求 Host 能力

能力协商后的运行面可以看成两半：Server 给 Client 提供 Tools/Resources/Prompts；Client 给 Server 提供 Roots/Sampling/Elicitation。

![MCP 能力地图](https://oss.suyang.site/obsidian/2026-04-27/mcp-protocol-deep-dive/04-mcp-capability-map.png)

`roots/list` 允许 Server 请求 Host 暴露的文件系统 root。当前规范里 root URI 必须是 `file://` URI。它不是“Server 随便扫本机文件”，而是 Host 告诉 Server：哪些目录属于当前工作边界。

`sampling/createMessage` 允许 Server 请求 Client 代为调用 LLM。这里最重要的安全点是：Server 不拥有模型密钥，也不直接控制模型选择。Server 可以表达 `modelPreferences`，例如成本、速度、智能程度的优先级，也可以给模型名 hint，但最终选择由 Client/Host 完成。

Sampling 还支持工具使用场景。Server 可以在 sampling request 中提供工具数组和 `toolChoice`，让客户端侧模型在这次采样中产生 tool use。协议规定 tool use 和 tool result 要配平：assistant message 里出现的每个 tool use，都必须在后续 user message 的 tool result 中对应解决，而且包含 tool result 的 user message 不能混入其他内容。

Elicitation 则用于让 Server 请求客户端向用户收集结构化输入。它适合“工具运行到一半发现缺少必要字段”的场景，但依然应该由 Host 展示、校验和确认。

## Transport：stdio 和 Streamable HTTP

MCP 当前定义两个标准 transport：stdio 和 Streamable HTTP。协议本身是 transport-agnostic，只要能保持 JSON-RPC 消息格式和生命周期要求，也可以实现自定义 transport。

stdio 模式通常用于本地 Server。Client 启动 Server 子进程，Server 从 stdin 读 JSON-RPC 消息，向 stdout 写 JSON-RPC 消息。每条消息以换行分隔，消息内部不能包含嵌入换行。Server 可以把日志写到 stderr，但 stdout 只能写合法 MCP 消息；Client 写给 stdin 的也只能是合法 MCP 消息。

Streamable HTTP 模式用于远程或独立进程 Server。Server 提供一个 MCP endpoint，同时支持 POST 和 GET。Client 每次向 Server 发送 JSON-RPC 消息，都必须用新的 HTTP POST，请求头 `Accept` 需要同时声明 `application/json` 和 `text/event-stream`。如果 POST body 是 request，Server 可以返回一个 JSON response，也可以返回 SSE stream，在流里发送相关 request、notification，最后给出 response。

GET 则用于客户端打开 SSE 流，让 Server 在没有先收到 POST 的情况下向 Client 发送请求或通知。Server 可以支持断线恢复：SSE event id 可以作为流内 cursor，Client 用 `Last-Event-ID` 续接。HTTP session 如果由 Server 在初始化响应里通过 `MCP-Session-Id` 分配，Client 后续请求必须带上这个 header。

安全方面，Streamable HTTP 有几条硬边界：Server 必须校验 Origin 以防 DNS rebinding；本地运行时应绑定 localhost，而不是 0.0.0.0；需要时应实现认证授权；收到无效或不支持的 `MCP-Protocol-Version` 应返回 400。

## 通用机制：分页、取消、进度、日志和 `_meta`

MCP 的很多方法都有统一的工程小机制。

分页使用 `cursor` 和 `nextCursor`。例如 `tools/list`、`resources/list`、`prompts/list` 都可能分页，Client 不能假设一次拿完全部内容。

取消通过 cancellation notification 表达。连接断开本身不应被解释为取消请求，尤其在 Streamable HTTP/SSE 场景里，网络断开可能只是传输中断；要取消，应显式发送取消通知。

进度通知用于长任务。工具调用、资源读取、采样等都可能耗时，Server 可以把进度交给 Client 展示，Host 再决定怎样在 UI 上呈现。

Logging 允许 Server 向 Client 发日志，但日志不是协议控制流的一部分。实现时要避免把日志误写到 stdio 的 stdout，否则会污染 JSON-RPC 消息流。

`_meta` 是协议预留的扩展元数据字段。它适合携带不影响核心语义的附加信息，但不应该把关键协议状态塞进只有某个实现才懂的 `_meta` 里。

## 实现 MCP 时最容易踩的边界

第一，不要把 Host 和 Client 混成一个概念。Host 是应用控制面，Client 是连接某个 Server 的协议会话。一个 Host 可以管理多个 Client，且每个 Client 都应维护独立状态。

第二，不要在未协商 capability 时调用对应方法。Server 没声明 `tools`，Client 就不应该调用 `tools/list`；Client 没声明 `sampling`，Server 就不应该发 `sampling/createMessage`。

第三，不要让 Server 默认看到完整对话。MCP 的设计原则之一就是 Server 只能收到必要上下文，完整对话和跨 Server 协调由 Host 控制。

第四，区分协议错误和业务错误。JSON-RPC error 表示协议层调用失败；工具内部执行失败通常应该作为工具结果返回，并由 Host/模型决定后续处理。

第五，stdio 下 stdout 必须干净。任何调试日志、banner、进度条，只要写到 stdout，都可能让 Client 解析 JSON-RPC 失败。

第六，HTTP 下不要忽略 Origin、session id 和 protocol version header。这些不是“部署细节”，而是 MCP 在远程 transport 下保持安全与兼容的基础。

## MCP Prompts / Resources 与 Skill 的区别

MCP 的 Prompts / Resources 和 Skill 都在给 Agent 补能力，但层级不同。**MCP 偏“连接协议”，Skill 偏“工作方法”；带 scripts/CLI 的 Skill 则进一步变成“工作方法 + 执行工具包”。**

| 对比点 | MCP | Skill |
| --- | --- | --- |
| 核心定位 | 标准化连接外部系统 | 沉淀任务方法和团队经验 |
| 资源和模板 | 通过 Resources / Prompts 由 Server 暴露 | 通过说明文档、模板、参考资料暴露 |
| 执行动作 | 通过 Tools 调用 Server 能力 | 通过 scripts、CLI、SDK、本地命令执行 |
| 部署形态 | 需要 Server、transport、capability 协商 | 通常是一个目录，按需加载，脚本即工具 |
| 优势场景 | 多 Host 复用、权限治理、长期服务、实时数据 | 单 Agent 自动化、内容生产、固定流程、快速落地 |

所以现在很多平台更推 Skill，并不只是因为 Skill 更好理解，而是因为 **Skill + scripts/CLI 已经能覆盖一部分轻量 MCP 场景**：拉远程资料、调用 API、处理文件、上传 OSS、生成报告、跑测试，都可以直接由 Skill 脚本完成。对个人或小团队来说，搭一个 MCP Server 可能太重，一个 Skill 目录加几个脚本就足够用了。

但 MCP 没有因此失去价值。它的优势在标准化和治理：Host 可以统一发现工具、协商能力、控制权限、隔离 Server、复用同一个远程服务。只要场景进入多客户端、企业系统、强权限、长期连接、资源订阅，MCP 仍然比脚本式 Skill 更稳。

可以把取舍压成一句话：**小团队、单 Agent、快速自动化，用 Skill + CLI 更香；平台级、多 Host、企业集成、权限治理，用 MCP 更稳。** 真正复杂的 Agent 系统通常会两者并用：MCP 提供受控能力通道，Skill 规定这些能力该如何组合、验证和产出。

## 总结：MCP 是“受控上下文交换协议”

如果给 MCP 一个更准确的工程定义，它不是工具协议，也不是插件协议，而是 **受控上下文交换协议**。

Host 负责用户、模型、权限和上下文总控；Client 负责一条到 Server 的隔离会话；Server 负责把某个外部系统包装成标准能力。JSON-RPC 2.0 提供消息骨架，initialize 提供版本与能力协商，Tools/Resources/Prompts 提供 Server 能力，Roots/Sampling/Elicitation 提供 Client 能力，stdio 和 Streamable HTTP 提供本地与远程传输形态。

理解 MCP 的关键，不是背下所有 method 名，而是抓住这条主线：**任何能力都必须先声明、再协商、再调用；任何上下文都应该经过 Host 的边界控制；任何外部系统都被放进一个可观察、可取消、可授权、可替换的协议会话里。**

## 参考资料

- [Model Context Protocol Specification: Architecture](https://modelcontextprotocol.io/specification/2025-11-25/architecture)
- [Model Context Protocol Specification: Lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)
- [Model Context Protocol Specification: Transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
- [Model Context Protocol Specification: Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- [Model Context Protocol Specification: Resources](https://modelcontextprotocol.io/specification/2025-11-25/server/resources)
- [Model Context Protocol Specification: Prompts](https://modelcontextprotocol.io/specification/2025-11-25/server/prompts)
- [Model Context Protocol Specification: Roots](https://modelcontextprotocol.io/specification/2025-11-25/client/roots)
- [Model Context Protocol Specification: Sampling](https://modelcontextprotocol.io/specification/2025-11-25/client/sampling)
- [Model Context Protocol Specification 2024-11-05](https://modelcontextprotocol.io/specification/2024-11-05)
- [Model Context Protocol Key Changes 2025-03-26](https://modelcontextprotocol.io/specification/2025-03-26/changelog)
- [Model Context Protocol Key Changes 2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18/changelog)
- [Model Context Protocol Key Changes 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/changelog)

---
title: "Mem0 为什么不是普通 RAG：整体架构、记忆分层与核心对象"
pubDatetime: 2026-04-26T00:00:00+08:00
modDatetime: 2026-04-26T00:00:00+08:00
description: "解析 Mem0 开源内核如何将 Agent 长期记忆拆分为主记忆集合、实体索引与 SQLite 会话账本三层运行时状态，以及 Memory 编排器的核心架构。"
tags:
  - "mem0"
  - "agent"
  - "memory"
  - "source-code"
---

> **定位**：本章先不急着追单个函数，而是先回答一个更大的问题：Mem0 到底把“长期记忆”拆成了哪些真正可运行的部件。
> 前置依赖：了解向量检索、LLM 提取、Agent Memory 的基本概念即可。
> 适用场景：想建立 Mem0 源码全局地图，或者准备继续读写入、检索与存储章节。

## 为什么 Mem0 不是普通 RAG 封装

很多“记忆层”项目，最终都会退化成两件事：把对话切片，做 embedding，然后塞进向量库。Mem0 的开源版本虽然也用向量库，但它在源码里明确把“长期记忆”拆成了三种状态：

- 主记忆集合：保存最终可检索的 memory 文本、hash、时间戳和过滤字段。
- 实体索引集合：把人名、产品名、组织名、短语等实体单独抽出来，建立跨记忆的链接。
- 历史与消息缓冲：用本地 SQLite 记录 `history` 和 `messages`，给后续提取和解释提供上下文。

这意味着 Mem0 的核心不是“一个向量库 SDK”，而是一个运行时编排器。这个编排器在 `mem0/memory/main.py` 里叫 `Memory`，几乎所有重要行为都从这里发起。

换句话说，第 1 篇真正要回答的问题不是“Mem0 支持哪些后端”，而是：**它为什么需要同时维护主记忆、实体索引和会话账本，才能把 Agent Memory 做成一个稳定子系统。**
先看下面这张总图，重点抓三层状态：主记忆、实体索引和 SQLite 账本分别解决的不是同一个问题。

![Mem0 整体架构总图](/images/posts/mem0-architecture/ch01-architecture-overview.webp)

## 源码分析

`mem0/__init__.py` 先暴露了两个入口方向：一个是托管式客户端 `MemoryClient`，一个是开源内核 `Memory`。

`mem0/__init__.py:1`

```python
import importlib.metadata

__version__ = importlib.metadata.version("mem0ai")

from mem0.client.main import AsyncMemoryClient, MemoryClient
from mem0.memory.main import AsyncMemory, Memory
```

这段代码做了什么：

1. `mem0` 包不是只暴露本地内核，也同时暴露托管 API client。
2. 这让仓库一开始就存在两条产品路径：本地 OSS memory 与 hosted platform。
3. 如果后面读到 `client/`、`server/`、`mem0-ts/`，不要误以为它们是旁支，它们对应的是同一套“记忆层”的不同交付面。

真正决定架构边界的是 `Memory.__init__`。`mem0/memory/main.py:331` 把核心组件一次性装配好：

```python
class Memory(MemoryBase):
    def __init__(self, config: MemoryConfig = MemoryConfig()):
        self.config = config

        self.embedding_model = EmbedderFactory.create(
            self.config.embedder.provider,
            self.config.embedder.config,
            self.config.vector_store.config,
        )
        self.vector_store = VectorStoreFactory.create(
            self.config.vector_store.provider, self.config.vector_store.config
        )
        self.llm = LlmFactory.create(self.config.llm.provider, self.config.llm.config)
        self.db = SQLiteManager(self.config.history_db_path)
        self.collection_name = self.config.vector_store.config.collection_name
```

这段代码做了什么：

1. `Memory` 并不自己实现 embedding、LLM 或向量存储，而是只负责编排。
2. 三个 provider 维度全部通过 Factory 装配，所以开源版天然支持多模型、多向量库。
3. `SQLiteManager` 不是附属工具，而是和 `vector_store` 平级的核心状态组件。
4. `collection_name` 之后还会被拿去派生实体集合名，这说明实体索引并不是外挂，而是主存储的一条旁路。

字段/方法 | 类型 | 作用
--- | --- | ---
`embedding_model` | Embedder instance | 负责文本向量化
`vector_store` | Vector store instance | 保存主记忆并提供搜索
`llm` | LLM instance | 从消息中提取记忆
`db` | `SQLiteManager` | 保存历史轨迹和最近消息
`collection_name` | `str` | 主集合命名基准

这里还有一个经常被忽略的信号：`Memory` 在同步实现里先把 `embedding_model`、`vector_store`、`llm`、`db` 这些状态边界装配完整，后半段再提供结构几乎平行的 `AsyncMemory`。对应源码可以顺手看 `mem0/memory/main.py:1765` 之后的异步版本，初始化字段和主流程阶段名基本一致。这说明 Mem0 先定义的是**状态边界**，再分别给出 sync/async 两套执行外壳。

## 作用域不是业务约定，而是 Memory 的第一层边界

在 Mem0 里，`user_id`、`agent_id`、`run_id` 不是“建议传”的标签，而是写入和检索都绕不过去的硬边界。这个边界不是散落在业务代码里，而是统一收敛到 `_build_filters_and_metadata` 与 `_build_session_scope` 两个 helper。

`mem0/memory/main.py:231-317`

```python
def _build_filters_and_metadata(...):
    base_metadata_template = deepcopy(input_metadata) if input_metadata else {}
    effective_query_filters = deepcopy(input_filters) if input_filters else {}

    user_id = _validate_and_trim_entity_id(user_id, "user_id")
    agent_id = _validate_and_trim_entity_id(agent_id, "agent_id")
    run_id = _validate_and_trim_entity_id(run_id, "run_id")

    if not session_ids_provided:
        raise Mem0ValidationError(...)
```

这段代码做了什么：

1. Mem0 在入口层就强制要求至少有一个 session id，不允许“无作用域记忆”混进系统。
2. 同一份 `id` 既进入存储 payload，也进入查询 filter，后面写入、检索、history、entity linking 都复用它。
3. `actor_id` 只进 query filter，不进基础 metadata，说明说话者身份要等到更靠近消息内容的位置再落盘。

紧接着 `mem0/memory/main.py:317` 还把这些作用域拼成稳定的 `session_scope`：

```python
def _build_session_scope(filters):
    parts = []
    for key in sorted(["user_id", "agent_id", "run_id"]):
        val = filters.get(key)
        if val:
            parts.append(f"{key}={val}")
    return "&".join(parts)
```

它的价值不在于“拼字符串”本身，而在于**给 SQLite 里的上下文缓存定义了统一主键**。后面第 2 篇你会看到，`messages` 表和 `get_last_messages()` 全都围绕这个 deterministic scope 运转，所以写入链路能稳定回看“同一个人、同一个 agent、同一次 run”的最近 10 条消息。

## `entity_store` 暗示了 Mem0 的第二索引层

Mem0 最容易被忽略的设计是 `entity_store`。这个属性不是在初始化时马上构造，而是惰性创建，而且集合名会从主集合自动派生出 `*_entities`。

`mem0/memory/main.py:389`

```python
@property
def entity_store(self):
    if self._entity_store is None:
        entity_config = _safe_deepcopy_config(self.config.vector_store.config)
        entity_collection = f"{self.collection_name}_entities"
        if hasattr(entity_config, 'collection_name'):
            entity_config.collection_name = entity_collection
        self._entity_store = VectorStoreFactory.create(
            self.config.vector_store.provider, entity_config
        )
    return self._entity_store
```

这段代码做了什么：

1. 主记忆集合和实体集合共享同一类 vector backend，但集合名分离。
2. 这样做让实体检索具备独立索引空间，而不用把实体字段硬塞进 memory payload 里。
3. 对 Qdrant 这种本地嵌入式模式，代码还显式复用了 client，避免 RocksDB 锁冲突。

这一层的意义很大。它说明 Mem0 并不满足于“记忆文本相似就算命中”，而是希望把“谁、什么、哪类对象”做成可复用的横向索引。更重要的是，主记忆和实体索引共用同一套 provider factory，这意味着它并没有引入另一套数据库系统，而是在**同一个向量后端里划出第二个集合边界**。后面的检索篇里，entity boost 就来自这里。

如果把 `Memory` 的运行时对象关系单独抽出来，会更容易看清 `entity_store` 和 `SQLiteManager` 为什么不是边角料，而是主链路旁边两条正式支路。

![Memory 运行时关系图](/images/posts/mem0-architecture/ch01-runtime-map.webp)

## `SQLiteManager` 让记忆具备时间与过程

如果只有向量库，Mem0 很难回答两个问题：

- 这条记忆是什么时候加进去的？
- 最近几轮消息是什么？LLM 提取的时候能不能看见上下文？

`mem0/memory/storage.py:11` 给出的答案是：单独维护一个本地 SQLite 账本。

```python
class SQLiteManager:
    def __init__(self, db_path: str = ":memory:"):
        self.db_path = db_path
        self.connection = sqlite3.connect(self.db_path, check_same_thread=False)
        self._lock = threading.Lock()
        self._migrate_history_table()
        self._create_history_table()
        self._create_messages_table()
```

这段代码做了什么：

1. 历史和消息数据不依赖外部服务，默认随本地运行时落地。
2. 启动时先迁移 `history` 表，再创建 `history` 和 `messages`，说明 Mem0 把 schema 演进当作正式问题来处理。
3. `history` 存的是 memory 变更轨迹，`messages` 存的是最近对话上下文，这两者服务的不是同一件事。

如果继续往下看 `mem0/memory/storage.py:257-296`，会发现 `save_messages()` 每次写完都会把同一 `session_scope` 下旧消息裁剪到最近 10 条，而 `get_last_messages()` 再把这 10 条按时间升序取出来。这就把“会话上下文”明确建模成一个**固定窗口缓冲区**，而不是不断膨胀的聊天日志。第 2 篇写入链路里，LLM 提取看到的 `last_k_messages` 就来自这个缓冲区。

字段/表 | 作用 | 对应问题
--- | --- | ---
`history` | 记录 `ADD/UPDATE/DELETE` 等事件 | 一条记忆经历了什么变化
`messages` | 缓存 session 最近消息 | 下次提取时上下文从哪里来
`session_scope` | 把 `user_id/agent_id/run_id` 拼成稳定键 | 不同会话如何隔离

## Factory 家族决定了 Mem0 的可移植边界

前面讲的是状态拆分，这里补的是另一条同样重要的边界：这些状态组件怎样被装配成一个可替换的运行时。

Mem0 之所以能同时支持 OpenAI、Anthropic、Gemini、Qdrant、pgvector、Redis、Weaviate 等后端，靠的不是一个超级配置文件，而是 `Factory` 家族把 provider 名称映射成真实类路径。

`mem0/utils/factory.py:27`

```python
class LlmFactory:
    provider_to_class = {
        "ollama": ("mem0.llms.ollama.OllamaLLM", OllamaConfig),
        "openai": ("mem0.llms.openai.OpenAILLM", OpenAIConfig),
        "anthropic": ("mem0.llms.anthropic.AnthropicLLM", AnthropicConfig),
        "gemini": ("mem0.llms.gemini.GeminiLLM", BaseLlmConfig),
    }
```

这段代码做了什么：

1. Mem0 不在主流程里写 provider 分支，而是提前把分支压进 Factory。
2. provider 不只是类路径映射，还绑定了 provider-specific config class。
3. 这让 `Memory` 可以继续保持薄入口，只关心“我要一个 LLM”，而不关心“它到底是 OpenAI 还是 Gemini”。

## 架构回收：Mem0 的真正核心是什么

到这里，Mem0 的核心设计其实已经很清楚了：

- `Memory` 是编排层，不是存储层。
- `vector_store` 保存主记忆，`entity_store` 保存横向实体索引。
- `SQLiteManager` 保存过程性上下文和可追踪历史。
- `Factory` 家族把多 provider 的复杂度拦在系统边界之外。

所以第 1 篇最重要的判断是：**Mem0 的关键创新不只是“把对话存下来”，而是把长期记忆拆成了多种可组合状态，再用统一入口把它们编排起来。**  
下一篇我们就顺着这条主线，去看 `Memory.add` 如何把一段消息变成真正落库的记忆。

## 章节衔接

第 1 篇先把边界划清：`Memory` 负责编排，`vector_store` 负责主记忆，`entity_store` 负责横向对象索引，`SQLiteManager` 负责时间和过程。接下来第 2 篇就顺着这张地图，只看一件事：一轮新消息进入后，Mem0 怎样沿着这些边界把它拆成可落库的多份状态，而不是直接“做个 embedding 然后 insert”。

## 架构图谱

| 模块 | 职责 | 输入 | 转换 / 设计方法 | 输出 |
| --- | --- | --- | --- | --- |
| `Memory` | 统一编排入口 | message、filters、config | 装配 provider、协调写入与检索 | memory results |
| `embedding_model` | 文本向量化 | query / memory text | embed / embed_batch | vectors |
| `llm` | 记忆提取 | recent messages、existing memories | 单次结构化提取 | extracted memories |
| `vector_store` | 主记忆存储 | vector + payload | search / insert / update / delete | candidates / persisted memories |
| `entity_store` | 实体索引 | entity text、linked ids | 单独集合、近似匹配 | entity boosts |
| `SQLiteManager` | 历史与消息缓冲 | messages、event records | 本地事务写入 | history / messages tables |

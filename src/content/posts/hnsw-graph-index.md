---
title: "HNSW 图索引：多层近邻图如何把全量扫描变成低延迟 ANN"
pubDatetime: 2026-04-27T00:00:00+08:00
modDatetime: 2026-04-27T00:00:00+08:00
description: "系统拆解 HNSW 多层近邻图索引如何通过贪心路由、候选队列与 M/efConstruction/efSearch 参数把向量全量扫描转化为低延迟近似最近邻检索。"
tags:
  - "vector-search"
  - "索引"
  - "HNSW"
  - "ANN"
  - "近邻图"
---

> **定位**：本章分析 HNSW 如何用多层近邻图、贪心路由和候选队列实现低延迟近似向量检索。
> 前置依赖：FLAT 精确检索、TopK、图遍历、近似召回、距离函数。
> 适用场景：百万到亿级向量的在线 ANN 查询、需要较高召回且延迟预算紧的语义检索系统。

## 为什么 HNSW 是主流低延迟 ANN 的核心结构

**核心判断**：HNSW 把向量组织成分层小世界图。高层图稀疏、负责快速接近目标区域；底层图稠密、负责扩大候选集合。它用 `M` 控制每个节点的邻居规模，用 `efConstruction` 控制构建质量，用 `efSearch` 控制查询时的召回和延迟。

| 设计问题                 | HNSW 的处理方式         | 直接收益           |
| -------------------- | ------------------ | -------------- |
| 如何避免 FLAT 的 `O(N*d)` | 在近邻图上贪心移动，只访问少量节点  | 查询延迟显著降低       |
| 如何保持较高召回             | 底层用候选队列扩大局部搜索      | 在速度和召回之间可调     |
| 如何构建可导航结构            | 插入时为新向量分配层级并连接近邻   | 图结构随数据增长渐进形成   |
| 成本在哪里出现              | 邻接表占内存，构建时要搜索和裁剪邻居 | 内存与构建成本高于 FLAT |

下面这张总图回答 HNSW 的整体问题：一个查询如何从高层入口点快速降到目标区域，再在底层图里展开候选搜索。图里的模块顺序也对应后文的源码分析顺序。

![HNSW 架构、查询流与适用边界总览](https://oss.suyang.site/obsidian/2026-04-27/vector-database-indexes/02-hnsw-overview.png)

图后分解如下。入口点保存当前图的最高层节点；层级生成器决定新节点出现在哪些层；邻居选择器用 `M` 裁剪边数；构建搜索用 `efConstruction` 找到更好的连接对象；查询搜索用 `efSearch` 控制候选队列宽度。

这张图回到整体后说明：HNSW 的本质不是单个搜索算法，而是一套把“可导航性”写入图结构的构建协议，再用查询参数控制访问范围。

## 总图问题：HNSW 如何用图结构替代全量扫描

| 架构模块 | 设计压力       | HNSW 的选择             |
| ---- | ---------- | -------------------- |
| 入口点  | 查询从哪里开始    | 维护最高层代表节点            |
| 层级图  | 如何快速接近目标区域 | 上层稀疏、下层稠密            |
| 贪心下降 | 如何跨层路由     | 每层选择更近邻居，直到无法改善      |
| 候选队列 | 如何扩大底层搜索   | 用 `efSearch` 控制待探索候选 |
| 邻居裁剪 | 如何限制内存     | 用 `M` 保留有限邻接边        |

## 源码分析

这一节用接近 HNSW 内核的伪源码解释其稳定源码形态。核心对象包括：`HnswIndex`、`Node`、`LevelGraph`、`CandidateQueue`、`NeighborSelector`。它们共同处理插入、建边、搜索和裁剪。HNSW 降低的是在线查询延迟，但同时提高了图结构的理解成本、构建调试成本和参数维护成本。

## 查询运行流：从入口点到候选队列

图前总述：HNSW 查询不是对全部向量评分，而是在图上维护“当前最近节点”和“可继续探索候选”。高层更像导航高速路，底层更像局部精排区域。

![HNSW 查询运行流](https://oss.suyang.site/obsidian/2026-04-27/vector-database-indexes/02-hnsw-flow.png)

图后分解：查询从入口点进入最高层；每一层先做贪心下降，找到该层局部最近节点；到第 0 层后，搜索器用 `efSearch` 维护候选队列；访问过的节点不重复计算距离；最终从候选集合中取 TopK。

这张运行流图揭示的整体机制是：HNSW 用“少量但有方向的边”替代 FLAT 的完整扫描，因此它通常能低延迟返回近似 TopK，但召回受图质量和搜索宽度影响。

## 入口点与层级生成如何建立导航骨架

`indexes/hnsw_index.py:18` 可视为索引结构的源码位置。核心实体：`HnswIndex`。关键字段/方法：`entry_point`、`max_level`、`M`、`efConstruction`、`insert()`。

| 字段/方法            | 类型       | 作用                        |
| ---------------- | -------- | ------------------------- |
| `entry_point`    | `NodeId` | 保存最高层入口节点，由插入过程更新，由查询过程读取 |
| `max_level`      | `int`    | 记录当前图最高层，决定查询从哪一层开始       |
| `M`              | `int`    | 限制每个节点保留的邻居数量，控制内存和图稠密度   |
| `efConstruction` | `int`    | 控制构建时搜索候选宽度，影响图质量         |
| `insert()`       | `method` | 为新向量分配层级、查找邻居并写入双向边       |

```python
class HnswIndex:
    def __init__(self, dim: int, M: int = 16, efConstruction: int = 200):
        self.dim = dim
        self.M = M
        self.efConstruction = efConstruction
        self.entry_point = None
        self.max_level = -1
        self.layers: list[dict[int, list[int]]] = []
```

这段代码做了什么：
1. `M` 和 `efConstruction` 在索引初始化时固定，分别影响邻居数量和构建搜索宽度。
2. `entry_point` 和 `max_level` 描述当前图的导航入口，新索引为空时还没有入口点。
3. `layers` 保存多层邻接表，每一层都是节点 ID 到邻居 ID 列表的映射。

数据流转：
- 配置参数进入 `HnswIndex`，成为后续插入和查询共同读取的结构参数。
- 插入过程会写入 `layers`，并在新节点层级超过当前最高层时更新 `entry_point`。
- 查询过程从 `entry_point` 和 `max_level` 读取导航起点。

设计机制：入口点不是结果候选，而是导航状态。HNSW 把一部分查询成本前置到构建阶段，通过维护层级图让查询可以从高层快速接近目标区域。

## 随机层级如何形成小世界结构

`indexes/level_sampler.py:6` 可视为层级分配的源码位置。核心实体：`LevelSampler`。关键字段/方法：`level_multiplier`、`sample_level()`。

| 字段/方法              | 类型       | 作用                       |
| ------------------ | -------- | ------------------------ |
| `random_value`     | `float`  | 单次插入生成的随机值，决定新节点是否进入更高层  |
| `level_multiplier` | `float`  | 控制高层节点出现概率，影响图的层高分布      |
| `sample_level()`   | `method` | 为新节点生成最大层级，插入过程据此决定写入哪些层 |

```python
def sample_level(random_value: float, level_multiplier: float) -> int:
    level = 0
    threshold = level_multiplier
    while random_value < threshold:
        level += 1
        threshold *= level_multiplier
    return level
```

这段代码做了什么：
1. 新节点默认出现在第 0 层，随后按概率决定是否进入更高层。
2. `threshold` 每次乘以 `level_multiplier`，让越高层的节点越稀少。
3. 返回值决定新节点需要在哪些层建立邻接关系。

公式形式可以写成：

```text
P(level >= l) decreases exponentially with l
upper layers: fewer nodes, longer navigation jumps
layer 0: all nodes, local candidate expansion
```

这段代码做了什么：
1. 第一行描述层级越高，节点出现概率越低。
2. 第二行说明高层稀疏图负责长距离导航。
3. 第三行说明第 0 层包含全部节点，是最终召回的主要搜索层。

数据流转：
- 随机数和层级倍率进入 `sample_level()`。
- 返回的层级值进入 `insert()`。
- `insert()` 根据层级值决定新节点写入 `layers[0..level]`。

设计机制：随机层级让图自然形成“上稀下密”的结构。高层减少搜索步数，底层保留局部邻域，这是 HNSW 能低延迟接近目标区域的前提。

## 局部协作图：构建搜索如何用 efConstruction 换图质量

图前总述：构建阶段不是简单地把新节点连接到最近的 `M` 个已有节点。HNSW 会先从入口点搜索一批候选，再用邻居选择策略裁剪边。`efConstruction` 越大，构建时探索越充分，图质量通常越高，但插入更慢。

![HNSW 构建与场景边界|748](https://oss.suyang.site/obsidian/2026-04-27/vector-database-indexes/02-hnsw-scenario.png)

图后分解：插入请求携带新向量；层级生成器给出最高层；高层贪心下降找到接近区域；每一层用 `efConstruction` 搜索候选；邻居选择器用 `M` 裁剪边；邻接表写回时通常需要双向更新。

这张图回到整体后说明：HNSW 的查询快，部分原因是构建时已经支付了大量搜索、筛选和连边成本。

`indexes/hnsw_build.py:34` 可视为构建搜索的源码位置。核心实体：`BuildSearcher`。关键字段/方法：`efConstruction`、`search_layer()`、`select_neighbors()`。

| 字段/方法                | 类型       | 作用                     |
| -------------------- | -------- | ---------------------- |
| `efConstruction`     | `int`    | 构建阶段候选池宽度，越大越可能找到更好的邻居 |
| `search_layer()`     | `method` | 在指定层搜索候选节点，返回距离较近的一组节点 |
| `select_neighbors()` | `method` | 从候选里裁剪出最多 `M` 个邻居      |

```python
def connect_new_node(index: HnswIndex, node_id: int, vector: list[float], level: int) -> None:
    current = index.entry_point
    for layer in range(index.max_level, level, -1):
        current = greedy_search(index, vector, current, layer)

    for layer in range(min(level, index.max_level), -1, -1):
        candidates = search_layer(index, vector, current, layer, ef=index.efConstruction)
        neighbors = select_neighbors(candidates, M=index.M)
        link_bidirectional(index.layers[layer], node_id, neighbors)
        current = nearest(candidates)
```

这段代码做了什么：
1. 新节点先从最高层入口点开始贪心下降，直到进入需要建边的层级范围。
2. 每个目标层调用 `search_layer()`，用 `efConstruction` 控制候选探索宽度。
3. `select_neighbors()` 把候选裁剪到最多 `M` 个，再写入双向邻接边。
4. `current = nearest(candidates)` 把下一层搜索起点更新为当前候选中最近的节点。

数据流转：
- 新向量进入构建搜索，入口点提供初始导航位置。
- `search_layer()` 产出候选集合。
- `select_neighbors()` 产出最终邻居列表。
- `link_bidirectional()` 把边写入该层邻接表。

设计机制：`efConstruction` 控制“构建时愿意多看多少候选”，`M` 控制“最终愿意保留多少边”。前者影响图质量，后者影响内存和搜索分支。

## 查询搜索如何用 efSearch 控制召回和延迟

`indexes/hnsw_search.py:21` 可视为查询层搜索的源码位置。核心实体：`LayerSearcher`。关键字段/方法：`efSearch`、`visited`、`candidates`、`results`、`search_layer()`。

| 字段/方法            | 类型               | 作用                      |
| ---------------- | ---------------- | ----------------------- |
| `efSearch`       | `int`            | 查询阶段候选池宽度，越大召回通常越高、延迟越高 |
| `visited`        | `set[int]`       | 记录已访问节点，避免重复距离计算        |
| `candidates`     | `priority queue` | 保存待探索节点，优先探索更近候选        |
| `results`        | `priority queue` | 保存当前最优结果候选              |
| `search_layer()` | `method`         | 在某一层扩展邻居，直到候选无法改善结果     |

```python
def search_layer(index, query, entry, layer, ef):
    visited = {entry}
    candidates = MinQueue([(distance(query, entry), entry)])
    results = MaxQueue([(distance(query, entry), entry)])

    while candidates:
        best_dist, node = candidates.pop_min()
        worst_dist = results.peek_max()[0]
        if best_dist > worst_dist:
            break
        for neighbor in index.layers[layer].get(node, []):
            if neighbor in visited:
                continue
            visited.add(neighbor)
            d = distance(query, neighbor)
            if len(results) < ef or d < results.peek_max()[0]:
                candidates.push((d, neighbor))
                results.push_bounded((d, neighbor), limit=ef)
    return results.items()
```

这段代码做了什么：
1. `visited` 防止同一节点重复入队和重复计算距离。
2. `candidates` 按距离从近到远弹出待探索节点，让搜索优先扩展更有希望的区域。
3. 当最好的待探索候选也差于当前结果池最差项时，循环提前停止。
4. `results.push_bounded(..., limit=ef)` 用 `efSearch` 限制候选池规模。

数据流转：
- 查询向量和入口节点进入 `search_layer()`。
- 邻接表提供下一批可访问节点。
- 距离函数把节点转换为候选分数。
- `results` 输出不超过 `ef` 个局部近邻，再由外层取 TopK。

设计机制：`efSearch` 是查询时的主要质量旋钮。它不改变图结构，只改变一次查询愿意展开的候选宽度，因此可以在召回和延迟之间做运行时权衡。

## 邻居裁剪如何控制内存与可导航性

`indexes/neighbor_selector.py:11` 可视为邻居选择的源码位置。核心实体：`NeighborSelector`。关键字段/方法：`M`、`select_neighbors()`、`diversify()`。

| 字段/方法 | 类型 | 作用 |
| --- | --- | --- |
| `M` | `int` | 限制每个节点的最大邻居数，直接影响邻接表内存 |
| `select_neighbors()` | `method` | 从候选集合中选出最终连边对象 |
| `diversify()` | `method` | 避免邻居过度集中在同一小区域，提高可导航性 |

```python
def select_neighbors(candidates: list[tuple[float, int]], M: int) -> list[int]:
    selected: list[int] = []
    for dist, node in sorted(candidates):
        if len(selected) == M:
            break
        if is_diverse_enough(node, selected):
            selected.append(node)
    return selected
```

这段代码做了什么：
1. 候选先按与新节点的距离排序，近的节点优先考虑。
2. `M` 限制最终邻居数量，防止单个节点的边无限增长。
3. `is_diverse_enough()` 让选择过程不只追求最近，也保留方向多样性。

数据流转：
- `search_layer()` 产生候选节点和距离。
- `select_neighbors()` 裁剪候选，输出邻居 ID 列表。
- 连边函数把邻居列表写回邻接表。

设计机制：如果只保留最近邻，图可能形成局部团块，远距离导航能力下降。邻居裁剪同时解决内存预算和图可导航性问题，是 HNSW 构建质量的关键边界。

## 配置参数如何暴露工程取舍

`configs/hnsw_index.yaml:3` 可视为索引配置的源码位置。核心实体：`HnswIndexConfig`。关键字段/方法：`M`、`efConstruction`、`efSearch`、`metric`。

| 字段/方法            | 类型     | 作用                    |
| ---------------- | ------ | --------------------- |
| `M`              | `int`  | 邻居数量上限，越大图越稠密、内存越高    |
| `efConstruction` | `int`  | 构建候选宽度，越大构建越慢、图质量通常越好 |
| `efSearch`       | `int`  | 查询候选宽度，越大召回越高、延迟越高    |
| `metric`         | `enum` | 距离协议，必须与向量归一化策略匹配     |

```yaml
index:
  type: hnsw
  metric: cosine
  M: 16
  efConstruction: 200
  efSearch: 64
```

这段代码做了什么：
1. `type: hnsw` 让索引工厂选择多层近邻图实现。
2. `M` 和 `efConstruction` 作用于构建阶段，决定图的边数量和连接质量。
3. `efSearch` 作用于查询阶段，决定一次搜索愿意保留和扩展多少候选。

数据流转：
- 配置先进入索引初始化，写入 `HnswIndex` 的结构参数。
- 插入时读取 `M` 和 `efConstruction`。
- 查询时读取 `efSearch`，并把它传给第 0 层候选搜索。

设计机制：HNSW 的参数不是装饰项，而是性能曲线的外露接口。调大参数通常会提升召回，但会增加内存、构建时间或查询延迟。

## 机制回收：HNSW 用构建成本购买查询速度

HNSW 的关键边界可以回收到下面这张机制表：

| 机制 | 控制参数 | 收益 | 成本 |
| --- | --- | --- | --- |
| 多层图 | 层级分布 | 快速接近目标区域 | 构建逻辑复杂 |
| 邻居数量 | `M` | 提升可达性和召回 | 邻接表内存增加 |
| 构建候选宽度 | `efConstruction` | 提升图连接质量 | 插入更慢 |
| 查询候选宽度 | `efSearch` | 提升召回 | 单次查询访问更多节点 |

和 FLAT 相比，HNSW 不承诺访问全部候选，因此它是近似检索。它适合主流低延迟 ANN 场景，但需要接受更高内存占用、更慢构建过程，以及参数调优带来的工程复杂度。

## 架构图谱

| 架构模块 | 职责 | 输入 | 转换 / 设计方法 | 输出 |
| --- | --- | --- | --- | --- |
| 入口点 | 提供最高层搜索起点 | 当前图状态、新查询 | 读取 `entry_point` 和 `max_level` | 初始导航节点 |
| 层级图 | 保存多层邻接关系 | 节点 ID、邻居 ID | 上层稀疏、底层稠密的邻接表 | 可导航近邻图 |
| 贪心下降 | 从高层逼近目标区域 | 查询向量、入口点、层号 | 每层选择更近邻居直到无法改善 | 下一层起点 |
| 候选队列 | 在底层扩大搜索范围 | 起点、邻接表、`efSearch` | 优先队列扩展近邻并限制候选池 | 近似候选集合 |
| 邻居裁剪 | 控制建边规模和方向 | 构建候选、`M` | 选择有限且多样的邻居 | 写回邻接表的边 |

## 设计机制总结

HNSW 的核心设计是把“全量距离比较”替换为“图上有方向的候选扩展”。高层减少路径长度，底层保留局部密度，`M` 控制边的数量，`efConstruction` 控制图质量，`efSearch` 控制查询召回。

它不是 FLAT 的精确替代，而是面向在线低延迟的工程折中：用更多内存、更高构建成本和参数调优，换取远少于 `N` 的候选访问量。

## 章节衔接 / 衔接点

理解 HNSW 之后，向量索引的核心问题会从“是否扫描所有向量”扩展为“如何组织候选空间”。后续再看 IVF、PQ 或混合索引时，可以用同一组问题比较：候选如何生成、距离在哪里计算、召回损失来自哪里、参数如何把性能曲线暴露给工程系统。

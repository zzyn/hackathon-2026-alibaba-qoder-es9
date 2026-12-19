# StarWarp 星跃 · 设计文档（design）

> 版本 0.1 / 2026-12-12 / 对应 `requirements.md` 0.1
> 标注“待 M0 验证”的内容是尚未在本项目环境中实测的假设。

## 1. 架构

```
浏览器（对话 / 证据面板 / 星图 / 天区影像）
        │  POST /api/chat（SSE）   POST /api/proposals/{draft_id}/confirm
        ▼
FastAPI 后端
  ├─ Agent 循环：LLM 工具调用（DeepSeek，OpenAI 兼容接口；原定 Qwen/百炼）
  ├─ 会话状态（内存）
  ├─ 工具层：参数校验 → 构造查询 → 执行 → 统一结果
  ├─ 界面指令生成（由工具结果推导，不由模型输出）
  └─ 回放器（读取录制的事件）
        ▼
Elasticsearch 9.4
  exoplanets · papers · logs-starwarp.alerts · logs-starwarp.proposals · logs-starwarp.trace · lightcurves（P1）
```

**关键决定**

| 决定 | 理由 |
|---|---|
| 单 Agent，4 个 P0 工具 | 流程短，多 Agent 只会增加延迟和不稳定 |
| 会话状态放后端内存 | 单机演示足够；模型只收到状态摘要 |
| 界面指令由后端生成 | 保证星图与证据一致，模型无法让界面显示不存在的结果 |
| 写入由用户确认触发 | 满足需求 5.3，模型无法绕过 |
| 向量在 Python 端生成 | 不依赖 ES 推理端点，少一个故障点；现用本地模型，检索时也不依赖外部 API |

## 2. 技术栈与目录

- 后端：Python 3.11+、FastAPI、`elasticsearch` 9.x 客户端、`openai` SDK（指向百炼兼容接口）
- 前端：Vite + TypeScript、Three.js；天区影像用 CDS hips2fits 的 DSS2 彩色切图（后端缓存）+ SVG 叠加（原定 Aladin Lite v3，见 m0-results.md）
- 配置（环境变量）：`LLM_API_KEY`、`LLM_BASE_URL`、`LLM_MODEL`（默认 DeepSeek）、`EMBED_PROVIDER=local|openai`、`EMBED_MODEL`、`EMBED_DIMS`、`ES_URL`、`ES_API_KEY`、`STARWARP_MODE=live|replay`

```
starwarp/
  backend/
    app.py              # 路由与 SSE
    agent/loop.py       # Agent 循环
    agent/prompt.py     # 系统提示与示例
    agent/state.py      # 会话状态
    tools/              # targets.py literature.py alerts.py proposal.py lightcurve.py
    tools/base.py       # ToolResult、校验、trace 写入
    es/mappings/        # 各索引模板 JSON
    replay/             # 回放器与录制文件
  ingest/               # exoplanets.py papers.py alerts.py verify.py
  frontend/src/         # chat/ xray/ starmap/ aladin/
  eval/                 # cases.yaml run.py
  docs/                 # dev-process.md（Qoder 使用记录）
```

## 3. 数据模型

### 3.1 `exoplanets`

来源：NASA Exoplanet Archive TAP 服务的 `pscomppars` 表（每颗行星一行）。文档 `_id` 使用归一化后的行星名，重复导入时覆盖。

| 字段 | 类型 | 说明 |
|---|---|---|
| `pl_name` | keyword | 原始名称 |
| `pl_name_norm` | keyword | 归一化：转小写、去掉空格和连字符（“TRAPPIST-1 e” → `trappist1e`） |
| `hostname` | keyword | 宿主星 |
| `dist_pc` | float | 原始 `sy_dist`（秒差距） |
| `dist_ly` | float | `dist_pc × 3.26156` |
| `pl_rade` | float | 半径（地球半径），可为空 |
| `pl_bmasse` | float | 质量（地球质量），可为空 |
| `pl_eqt` | float | 平衡温度（K），可为空 |
| `pl_insol` | float | 入射流量（地球 = 1），可为空 |
| `pl_orbper` | float | 轨道周期（天） |
| `st_teff` / `st_spectype` | float / keyword | 宿主星温度与光谱型 |
| `sy_vmag` | float | 视星等 |
| `ra` / `dec` | double | 度 |
| `sky_pos` | geo_point | 见 3.6 |
| `pm_ra` / `pm_dec` | float | 自行（毫角秒每年） |
| `discoverymethod` / `disc_year` | keyword / integer | |
| `source_url` | keyword | NASA 该行星概览页链接 |

### 3.2 `papers`

来源：arXiv，仅演示目标相关的摘要。`_id` 使用 arXiv 编号。

| 字段 | 类型 |
|---|---|
| `arxiv_id` | keyword |
| `title` / `abstract` | text |
| `abstract_vec` | dense_vector（维度取决于 `EMBED_MODEL`，余弦相似度） |
| `target_names` | keyword（归一化后的目标名或宿主星名，可多值） |
| `authors` | keyword |
| `published` | date |
| `url` | keyword |

### 3.3 `logs-starwarp.alerts-default`（LogsDB 数据流）

来源：ZTF 公开告警，经公开 broker（候选 ALeRCE 或 Fink）按演示目标周边天区拉取。**来源和字段以 M0 实际拉到的数据为准。**

| 字段 | 类型 |
|---|---|
| `@timestamp` | date（观测时间） |
| `event.dataset` | keyword（`ztf`） |
| `object_id` / `candidate_id` | keyword |
| `ra` / `dec` | double |
| `sky_pos` | geo_point |
| `mag` / `band` | float / keyword |
| `event_type` | keyword（broker 给出的分类，可为空） |
| `quality_score` | float（真伪评分，可为空） |
| `source_url` | keyword |

### 3.4 `logs-starwarp.proposals-default`（LogsDB 数据流）

只追加。状态变化以新事件表示。

| 字段 | 类型 |
|---|---|
| `@timestamp` | date |
| `proposal_id` | keyword（后端生成，形如 `SW-20261212-a3f9`） |
| `status` | keyword（`saved`） |
| `author` | keyword（固定 `agent`） |
| `session_id` | keyword |
| `target` | keyword |
| `ra` / `dec` | double |
| `rationale` | text |
| `priority` | keyword（`high` / `medium` / `low`） |
| `evidence` | object 数组（证据的快照：工具、查询摘要、命中数、来源） |
| `disclaimer` | keyword（“提案不代表已安排观测”） |

### 3.5 `logs-starwarp.trace-default`（LogsDB 数据流）

每次工具调用一条：`@timestamp`、`session_id`、`turn`、`tool`、`args`（flattened）、`total`、`took_ms`、`status`、`mode`。

三个数据流共用一个索引模板，显式设置 `index.mode: logsdb`，模板优先级高于内置的 `logs-*-*` 模板。

### 3.6 天球坐标的存储与锥形搜索

- 存储：`lat = dec`；`lon = ra − 360`（当 `ra > 180`），否则 `lon = ra`。
- 查询：ES 的 `geo_distance` 在球面上计算，单位为米。角半径 θ（度）换算为
  `距离（米）= θ × π / 180 × 6371008.8`。
  3 角分约为 5560 米。
- 返回的角距离用排序值反向换算，以角秒显示。
- 自行：近邻红矮星每年可移动约 1 角秒。默认角半径 3 角分远大于几十年的累计位移，P0 不做历元修正；若把角半径缩到 1 角分以下，需先按 `pm_ra` / `pm_dec` 把坐标推算到告警时刻。

### 3.7 `lightcurves`（P1，时序索引）

`index.mode: time_series`。维度 `target`（宿主星名）、`sector`（如 `K2-C12`、`ZTF-zr`）；指标 `flux`、`flux_err`（gauge）；`quality`（0 为高质量）；`@timestamp`；另有 `mission`、`flux_unit`、`cadence_min`。
用显式 `start_time`/`end_time`（2010–2035）的时序**索引**而非数据流：时序数据流只接受“当前时间附近”的写入，而 K2（2016–2017）、ZTF（2018–2020）都是历史数据。TSDB 由维度和时间戳生成 `_id`，重复导入天然去重。
数据：TRAPPIST-1 的 K2 第 12 期长曝光 PDCSAP 流量（MAST，3338 点）与 ZTF DR 测光（IRSA，g/r/i 共 207 点，星等换算为相对流量）。

## 4. 工具设计

### 4.1 统一返回结构

```json
{
  "evidence_id": "ev_0007",
  "tool": "search_targets",
  "status": "ok",
  "total": 14,
  "hits": [],
  "excluded_missing": 3,
  "searched": "exoplanets，dist_ly ≤ 50，pl_rade 0.8–1.5",
  "query": {},
  "filter_diff": {"dist_ly_max": [120, 50]},
  "took_ms": 12,
  "sources": ["NASA Exoplanet Archive pscomppars"],
  "mode": "live"
}
```

- `status` 取 `ok`、`empty`、`error`。`empty` 时 `searched` 必填，供模型如实说明（需求 3.3、4.5）。
- `query` 是实际发给 ES 的请求体，证据面板直接显示。
- 交给模型的版本会裁掉 `query` 和向量，`hits` 只保留必要字段，控制上下文长度。

### 4.2 `search_targets`

| 参数 | 类型 | 说明 |
|---|---|---|
| `refine` | boolean | `true` 时与会话中现有条件合并，只覆盖本次给出的字段 |
| `dist_ly_max` | number | 距离上限（光年） |
| `rade_min` / `rade_max` | number | 半径范围（地球半径） |
| `eqt_min` / `eqt_max` | number | 平衡温度范围（K） |
| `sort_by` | enum | `distance`（默认）、`eqt_near_earth`、`radius_near_earth` |
| `size` | integer | 默认 10，上限 25 |

- **合并在后端做**：`refine=true` 时后端用 `active_filters` 补全缺省字段，并计算 `filter_diff`。上下文是否保留不依赖模型复述参数（需求 2.1、2.2）。
- **缺失值**：对每个参与过滤的字段另发一个计数查询，统计“满足其余条件但该字段缺失”的数量，填入 `excluded_missing`（需求 1.3）。
- **排序**：`eqt_near_earth` 用脚本排序 `abs(pl_eqt − 255)`；`radius_near_earth` 用 `abs(pl_rade − 1)`。
- 执行后更新 `active_filters` 和 `candidate_ids`。

### 4.3 `search_literature`

| 参数 | 类型 | 说明 |
|---|---|---|
| `query` | string | 主题，如“大气 宜居性” |
| `target` | string | 可选，缺省取当前目标 |
| `size` | integer | 默认 5 |
| `compare` | boolean | `true` 时额外返回纯关键词结果，供对比面板使用 |

查询结构（待 M0 验证许可证）：

```json
{
  "retriever": {
    "rrf": {
      "retrievers": [
        {"standard": {"query": {"multi_match": {"query": "…", "fields": ["title^2", "abstract"]}}}},
        {"knn": {"field": "abstract_vec", "query_vector": [], "k": 20, "num_candidates": 100}}
      ],
      "filter": {"terms": {"target_names": ["trappist1e", "trappist1"]}},
      "rank_window_size": 50
    }
  },
  "size": 5
}
```

**兜底**：若 RRF 不可用，分别执行关键词查询和 kNN 查询，在 Python 端按 `1 / (60 + 名次)` 求和合并，面板标注“应用层合并”。

### 4.4 `search_alerts`

| 参数 | 类型 | 说明 |
|---|---|---|
| `target` | string | 可选，缺省取当前目标；由后端查出坐标 |
| `radius_arcmin` | number | 默认 3，上限 60 |
| `time_from` / `time_to` | date | 可选 |
| `event_type` | string | 可选 |
| `size` | integer | 默认 10 |

查询：`bool.filter` 中放 `geo_distance`（中心为目标的 `sky_pos`）和可选的时间、类型过滤；按 `_geo_distance` 升序。聚合给出按年份的命中数，用于“历史记录”的概览。

### 4.5 `save_proposal`

| 参数 | 类型 | 说明 |
|---|---|---|
| `rationale` | string | 观测理由 |
| `priority` | enum | `high` / `medium` / `low` |
| `evidence_refs` | string 数组 | 引用的 `evidence_id` |

流程：

1. 后端校验：存在当前目标；`evidence_refs` 非空且全部存在于当前会话、属于当前目标。不满足则返回 `error` 让模型修正（需求 5.2）。
2. 生成 `draft_id`，草稿存入会话，返回 `status: pending_confirmation`。**此时不写 ES。**
3. 前端显示草稿卡片和“确认保存”“取消”按钮。
4. 用户确认 → `POST /api/proposals/{draft_id}/confirm` → 后端生成 `proposal_id`，以 `refresh=wait_for` 写入数据流。
5. 后端立即用 `term` 查询 `proposal_id` 检索，把检索到的文档返回前端显示（需求 5.5）。两步都写 trace。

坐标从 `exoplanets` 取，不采用模型给出的值。

### 4.6 `analyze_lightcurve`（P1）

两步 ES|QL：先对 `quality == 0` 的点按 `sector` 求 `MEDIAN` 和 `MEDIAN_ABSOLUTE_DEVIATION`；再取偏离超过 `threshold_mad`（默认 5）倍 MAD 的点。Python 端把同方向、间隔不超过 max(3 个采样间隔, 1 小时)（无固定采样时为 1 天）的点聚成时段。返回值一律称“统计异常候选”。
每个数据段附 `sampling_note`，说明它能分辨什么（稀疏采样段“无候选”不代表没有短时变化），由工具而不是模型给出这一限定。界面另收到归一化曲线（`ui_action: lightcurve`），绘制小倍数图、候选色带与时段表，不进入模型上下文。

## 5. Agent 循环

```
收到用户消息
 → 组装：系统提示 + 状态摘要 + 最近 6 轮对话 + 工具定义
 → 循环（最多 6 步）：
     调用 Qwen（流式）
     若返回工具调用：校验 → 推送 tool_start → 执行（超时 10 秒）→ 写 trace
                    → 更新状态 → 推送 tool_result 和 ui_action → 结果交回模型
     若返回文本：流式推送 answer，结束
 → 达到上限：要求模型基于已有结果作答并说明
```

**系统提示要点**

- 只依据工具结果陈述事实，引用时带来源；工具没返回的数值不写。
- 追问收窄条件时使用 `refine=true`，只传变化的字段。
- `status=empty` 时复述 `searched`，不说“从未”“不存在”。
- 指代不明时先反问。
- 距离近不等于宜居；提案不等于已排程；角距离不等于到地球的距离。
- 附 3 个工具调用示例（首次检索、收窄、零命中）。

**模型参数**：低 temperature；模型名由 `QWEN_MODEL` 配置。

## 6. 会话状态

```json
{
  "session_id": "…",
  "turn": 3,
  "current_target": "TRAPPIST-1 e",
  "active_filters": {"dist_ly_max": 50, "rade_min": 0.8, "rade_max": 1.5, "sort_by": "eqt_near_earth"},
  "candidate_ids": ["trappist1e", "…"],
  "evidence": [{"evidence_id": "ev_0007", "target": "TRAPPIST-1 e", "tool": "search_alerts", "total": 4}],
  "drafts": {}
}
```

- 交给模型的摘要只含 `current_target`、`active_filters`、候选名称列表和证据的编号与一句话摘要。
- **当前目标的确定**：工具结果只有一个目标时自动设定；用户点选时通过 `POST /api/session/{id}/target` 设定；用户在对话中提到名称时由后端用 `pl_name_norm` 匹配。
- **目标切换**：`current_target` 变化时清空 `evidence` 和 `drafts`（需求 2.5）。`search_targets` 的证据不绑定目标，切换后保留。

## 7. 接口与事件

| 接口 | 说明 |
|---|---|
| `POST /api/chat` | 请求体 `{session_id, message}`，以 SSE 返回事件 |
| `POST /api/session/{id}/target` | 点选目标 |
| `POST /api/proposals/{draft_id}/confirm` | 确认写入，返回 `proposal_id` 和回查到的文档 |
| `DELETE /api/proposals/{draft_id}` | 取消草稿 |
| `GET /api/proposals/{proposal_id}` | 按 ID 检索 |
| `GET /api/health` | ES、模型、当前模式 |

SSE 事件：

| 事件 | 载荷 |
|---|---|
| `tool_start` | `tool`、`args` |
| `tool_result` | 完整的统一返回结构 |
| `ui_action` | `highlight`（目标列表与弱化列表）、`focus`（目标、赤经、赤纬、距离）、`show_draft`（草稿） |
| `answer` | 文本增量 |
| `error` | 原因 |
| `done` | 本轮结束 |

## 8. 前端

| 区域 | 内容 |
|---|---|
| 对话 | 流式回答、候选列表（可点选）、草稿卡片与确认按钮 |
| 证据面板 | 每次工具调用一张卡：工具名、参数（变化项高亮）、ES 查询（可展开）、命中数、耗时、来源、实时或回放标记；文献卡带“关键词 / 混合”对比开关 |
| 星图（P1） | Three.js。由赤经、赤纬、距离换算三维坐标；候选高亮，被排除的弱化；`focus` 时移动视角 |
| 天区影像（P1） | DSS2 彩色切图（`GET /api/skyimage`，hips2fits，磁盘缓存，回放可离线），随 `focus` 切换坐标；告警按 TAN 投影叠加为 SVG，并画出检索锥形 |

三维坐标：`x = d·cos(dec)·cos(ra)`，`y = d·cos(dec)·sin(ra)`，`z = d·sin(dec)`。不支持 WebGL 时退回二维距离示意图。

## 9. 回放模式

- 录制：实时模式下加 `?record=场景名`，把该轮全部 SSE 事件连同间隔写入 `replay/场景名.jsonl`。
- 播放：`STARWARP_MODE=replay` 时，按消息顺序匹配录制文件并按原节奏推送，所有 `mode` 字段为 `replay`，界面顶部显示“回放”标记。
- 切换：界面提供隐藏快捷键调用 `POST /api/mode`，无需重启。

## 10. 错误处理

| 情况 | 处理 |
|---|---|
| 参数校验失败 | 返回 `error` 及原因给模型，计入步数 |
| ES 超时或不可用 | `tool_result.status=error`，对话中说明“查询失败”，不说“没有结果” |
| 模型接口失败 | 重试一次；仍失败则推送 `error` 并提示可切回放 |
| 找不到目标名 | 返回最接近的 3 个名称供模型反问 |
| 写入成功但回查为空 | 等待 1 秒重试一次；仍为空则明确报告“已写入但未能回查” |

## 11. 测试

| 层次 | 内容 |
|---|---|
| 单元 | 秒差距换算；坐标映射；角半径换算；名称归一化；条件合并与 `filter_diff` |
| 工具集成（真实 ES） | 120 光年结果包含 50 光年结果；缺失值计数；锥形搜索命中已知告警；写入后回查 |
| Agent 回归 | `eval/cases.yaml` 10 条对话，断言工具名和关键参数；改提示后必跑 |
| 演示彩排 | 四轮加一次加演，实时和回放各一遍；断网切换计时 |

## 12. 需求追溯

| 需求 | 设计章节 |
|---|---|
| 1 目标检索 | 3.1、4.2 |
| 2 多轮上下文 | 4.2、5、6 |
| 3 文献检索 | 3.2、4.3 |
| 4 告警核查 | 3.3、3.6、4.4 |
| 5 提案 | 3.4、4.5、7 |
| 6 证据面板 | 3.5、4.1、8 |
| 7 行为约束 | 5、10 |
| 8 数据导入 | 3 |
| 9 回放与稳定性 | 9、11 |
| 10 星图与影像 | 7、8 |
| 11 光变分析 | 3.7、4.6 |
| 12 开发过程 | 2（`docs/dev-process.md`） |

## 13. 待 M0 验证

1. RRF retriever 在本地 ES 9.4 当前许可证下是否可用。
2. 自定义 `logs-starwarp.*` 模板的 LogsDB 模式、`geo_point` 字段和 `refresh=wait_for` 写入是否如预期。
3. 百炼兼容接口下所选 Qwen 模型的流式工具调用是否稳定，是否支持一次返回多个工具调用。
4. 所选 broker 能否按天区拉取到演示目标周边的 ZTF 告警，命中数是多少。
5. 嵌入模型的向量维度。

# M0 验证记录

> 2026-12-12，本机 Docker，`docker.elastic.co/elasticsearch/elasticsearch:9.4.0` 单节点。

| 项 | 结论 | 复现命令 | 输出 |
|---|---|---|---|
| 0.1 RRF retriever | **basic 许可证不可用**；trial 可用。项目默认用 trial（`docker-compose.yml` 中 `xpack.license.self_generated.type=trial`），并保留应用层合并兜底：检索时若报许可证错误，自动切到 Python 端 `1/(60+名次)` 合并，证据面板标注“应用层合并” | `ES_LICENSE=basic docker compose up -d` 后执行 rrf retriever 查询 | `AuthorizationException(403, 'security_exception', 'current license is non-compliant for [Reciprocal Rank Fusion (RRF)]')` |
| 0.2 LogsDB 数据流 | 通过。`logs-starwarp.*-*` 模板（priority 500）生效，`index.mode=logsdb`；`refresh=wait_for` 写入后立即 `term` 回查命中 1 条；`geo_point` 的 `geo_distance` 命中；同一数据流内重复 `_id` 以 `op_type=create` 写入返回 409，可用于导入去重 | 见 `tests/test_flow_es.py`、`python -m ingest.verify` | `index_mode: logsdb`，回查命中 1 |
| 0.3 Qwen 流式工具调用 | 通过。`qwen-plus` 经百炼兼容接口流式返回工具调用，**支持一次返回多个**：第三轮一次给出 `search_literature` + `search_alerts` | `make eval` | `search_literature {'query': 'TRAPPIST-1 e 大气 宜居性', 'target': 'TRAPPIST-1 e'}` / `search_alerts {'target': 'TRAPPIST-1 e', 'radius_arcmin': 3}` |
| 0.4 演示目标告警 | 通过。ALeRCE 在 TRAPPIST-1 周边 3′ 内有真实 ZTF 告警（导入后 178 条检测，按 stamp classifier：小行星 119、bogus 48、变源 8、AGN 2、SN 1）。加演目标用 **TOI-700 d**：赤纬 −65.6°，低于 ZTF 南限（约 −31°），0 命中且原因可解释 | `python -m ingest.alerts` | 见下 |
| 0.5 嵌入模型 | 通过。`text-embedding-v3`，1024 维；`python -m ingest.papers` 导入 272 篇（去重后），30 篇标注到 TRAPPIST-1 e，200 篇标注到宿主星。arXiv 摘要已缓存于 `data/cache/arxiv_*.json`（TRAPPIST-1 200 篇、LHS 1140 43、TOI-700 16、Ross 128 12、GJ 1002 6、Wolf 1069 1） | — | — |

## 其他发现

- `pscomppars` 中比邻星 b 现在**有**半径值（1.02 R⊕，由质量-半径关系推算），任务 1.6 的验证样例需更换。实测 120 光年 + 0.8–1.5 R⊕ 时，因字段缺失排除 32 颗（距离缺失 8、半径缺失 25，其中 1 颗两者都缺）。
- ALeRCE 对连续请求会返回 HTTP 429（空响应体）。导入脚本已改为：每个天体的响应缓存到 `data/cache/alerce/`、429 时指数退避、并发 4、结束时报告失败数；重跑幂等并补齐缺口。
- 演示数据：120 光年 + 地球大小 → 125 颗；收窄到 50 光年并按平衡温度接近地球排序 → 59 颗，前两名 Wolf 1069 b（250.1 K）、TRAPPIST-1 e（249.7 K）。
- TRAPPIST-1 自身在 ZTF 中有重复检测（如 ZTF21accusiv，距星表位置约 3″，被 stamp classifier 标为 bogus），可在第三轮作为“高自行恒星在差分图像中的残差”话题，但回答只陈述工具返回的分类，不做推断。

## 文献检索（2.2、2.3、3.4）

- ES `rrf` retriever（trial）与应用层合并兜底均已实测；本地查询 20–100 ms。
- **对比演示查询定为“潮汐锁定 气候模拟”**（目标 TRAPPIST-1 e）：摘要为英文，纯关键词只能靠行星名命中；混合检索额外召回 1703.05815（3D 气候模型评估宜居性）和 2605.14101（光化学-气候耦合模拟），差异直观。英文查询“atmosphere JWST”两者前 5 条完全相同，不适合做对比。

## Agent 回归（5.4）

- 首轮 `make eval`：9/10 通过。失败的 r3 暴露两个问题，均已修复：
  1. 后端只用上一轮展示的前 N 个候选做名称匹配，TRAPPIST-1 e 不在前 10 → 改为对全量星表做容错正则匹配（启动时预热，单次约 2 ms）。
  2. 模型对“指代不明先反问”过度泛化，且凭记忆给出了数值 → 提示词明确“写出名字就直接查”，并强调需要数值时调用工具而不是估计。
- 修复后复测时，百炼账号返回 `Access denied … overdue-payment`（欠费/额度用尽），回归未能完成，待账号恢复后重跑。

## 模型切换（2026-12-12）

- 百炼账号欠费停用 → 对话改用 DeepSeek `deepseek-chat`；嵌入改用本地 `jinaai/jina-embeddings-v2-base-zh`（768 维）。
- 本地嵌入：模型首次下载约 4 分钟（0.64 GB，缓存于 HuggingFace 目录），之后冷启动 0.7 s，单条查询向量 14 ms；272 篇摘要全量生成约 33 s，向量缓存在 `data/cache/vec_*.json`。
- 用新向量复测对比查询“潮汐锁定 气候模拟”：混合检索前 5 条中 4 条为纯关键词未召回的气候/潮汐论文（2605.06964 能量平衡模型、1703.05815 3D 气候模型、1711.07932 潮汐耗散与宜居性、1809.07498 演化气候），差异比原 1024 维向量更明显，固定为演示查询。
- `parallel_tool_calls` 仅对百炼发送；DeepSeek 的多工具调用待拿到 key 后用 `make eval` 验证。

## M2 验收（DeepSeek，2026-12-12）

- `make eval`：修正检查规则后连续 4 次 10/10。原规则把“不代表/不能理解为该天区从未发生异常”也判为失败，这正是规格要求的说法，已改为只拦截不带否定的断言。
- `python -m eval.demo --runs 3`：四轮 + 加演经 HTTP/SSE 全部实时跑通，3/3；每轮 2–5 s；确认写入 190–550 ms，回查 5–6 ms。第 3 次录制为 `backend/replay/recordings/demo.jsonl`。
- 回放兜底：停掉 ES 后切到回放耗时 47 ms，回放四轮 + 加演（含确认与按 ID 回查）通过。
- 实时模式 ES 宕机：工具返回 `status=error`，回答明确“检索没有成功……不代表没有符合条件的行星”。
- 已知小问题：第 4 轮草稿理由写“平衡温度与地球最接近……位列第 2”，措辞自相矛盾（第 1 是 Wolf 1069 b），非数据捏造。

## M4 视觉（2026-12-12）

用本机 Chrome 无头自动化（playwright-core）跑真实对话并截图验证。

- **3D 星图**（Three.js）：背景为 4840 个已知系外行星系统的宿主星（真实赤经、赤纬、距离，`GET /api/starmap`，并缓存到 `data/cache/starmap.json`，回放时不依赖 ES）；候选高亮，被新条件排除的弱化保留（需求 10.3）；同一系统的行星合并为一个标签（“TRAPPIST-1 e, f”）；`focus` 时镜头飞向目标、画出与太阳的连线；点选候选回传后端设为当前目标。
- **天区影像改用 hips2fits**：先接入了 Aladin Lite 3.9.5，但在浏览器里实测 (1) 初始化或大范围跳转后，已下载的瓦片要等一次视图变化才会画出，(2) 运行时 `setImageSurvey(地址)` 不生效，换 `setBaseImageLayer` 后 Pan-STARRS 仍黑屏，(3) 跳到 Wolf 1069（Dec +58°）时即使拖动也不出图。演示不能依赖这种行为，故改为后端代理 CDS hips2fits 取 DSS2 彩色切图（640×360，TAN，约 1.4 s/张，磁盘缓存），前端用 SVG 按 TAN 投影叠加检索锥形与告警天体。叠加位置与此前 Aladin 截图中的告警分布一致，验证了投影方向与比例。打包体积从约 3 MB 降到 573 KB。`python -m ingest.skyimages` 预取 6 个演示目标的两种视场，回放断网也能显示影像。
- **一致性（4.6）**：连续点选 Wolf 1069 b → TRAPPIST-1 e → GJ 1002 b，顶部“当前目标”、3D 焦点标签、天区影像标题三处每次一致。
- **无 WebGL（4.5）**：以 `--disable-webgl --disable-3d-apis` 启动，3D 标签自动隐藏，默认显示 2D 天区，主流程正常、无报错。
- **离线回放彩排**：停掉 ES 后在浏览器里回放五轮（含确认保存），3D、影像、告警叠加全部来自缓存，零报错。
- **提案证据的存储**：LogsDB 合成 `_source` 会把 `flattened` 字段里的对象数组按字段重组，回查时证据不再逐条对应。`evidence` 改为 `object` + `enabled: false`（原样保存），提案数据流已 rollover；回放已重新录制。

## 光变分析（P1，2026-12-12）

- 数据：MAST 上 TRAPPIST-1（EPIC 200164267）的 K2 C12 长曝光光变曲线可直接下载（lightkurve 的 MAST 检索 600 s 超时，改为固定路径直取）；IRSA ZTF 光变接口返回 207 点（公开数据只到 2020 年初）。TOI-700 不导入，作为“没有光变数据”的如实回答路径。
- 两步 ES|QL 结果与 numpy 逐值一致（K2：MAD 30.555 e-/s = 0.514%，偏离 >5×MAD 的点 47 个）。整个工具约 100 ms。
- 结果：K2 33 个候选时段（增亮 30、变暗 3），最显著为 2017-02-28 10:51 UTC 起 1.5 h、峰值 +210.8×MAD；ZTF-zr 1 个。
- 首次回答有两处措辞问题：开头说“全部为增亮”但实际含 3 个变暗；把 ZTF 稀疏数据“无候选”推断为“非长期活动”。改为由工具给出各段 `sampling_note`，并在提示中要求以 sectors 计数为准、不得从“无候选”推出“无活动”，复测后两处均正确。
- 回归检查的否定识别补充了“等同于/称为/看作”等，并先去掉 Markdown 加粗符号（“**不等同于耀斑**”曾被误判）。
- `make eval` 12/12；`eval.demo` 六轮（四轮 + 两个加演）3/3；停掉 ES 后浏览器回放六轮零报错。
- 图表配色经 dataviz `validate_palette.js` 深色背景校验全部通过（曲线 #3d9be0、增亮 #c08a25、变暗 #a77be3），增亮/变暗另有 ▲/▼ 与文字标签，不单靠颜色。

## 星际跃迁动效（P2，2026-12-12）

- 只在切换当前目标、且镜头需要移动较远时触发（不在候选高亮时触发）：相机坐标系中的光线由远及近，强度按正弦包络淡入淡出，视角同时从 55° 拉宽到约 73° 再收回，与镜头飞行同为 1.4 s。
- 系统开启“减少动态效果”（`prefers-reduced-motion: reduce`）时完全跳过，只保留镜头平移；已用浏览器两种设置分别截图核对，均无报错。

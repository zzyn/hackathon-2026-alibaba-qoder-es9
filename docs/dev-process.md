# 开发过程记录（需求 12）

> 本文件随里程碑补充。区分两类“工具”：**开发期**用来写代码的 Qoder 与 ES Skills；**运行时**由 大模型调用的 5 个产品工具。

## 运行时工具（产品的一部分）

| 工具 | ES 能力 | 代码 |
|---|---|---|
| `search_targets` | `bool.filter` 范围过滤、脚本排序、`msearch` 缺失值计数 | `backend/tools/targets.py` |
| `search_literature` | `rrf` retriever（`standard` + `knn`），应用层合并兜底 | `backend/tools/literature.py` |
| `search_alerts` | `geo_point` 锥形搜索（`geo_distance` + `_geo_distance` 排序）、`date_histogram` | `backend/tools/alerts.py` |
| `save_proposal` | LogsDB 数据流、`refresh=wait_for` 写入、`term` 回查 | `backend/tools/proposal.py` |
| `analyze_lightcurve` | TSDB 时序索引、两步 ES|QL（`MEDIAN`、`MEDIAN_ABSOLUTE_DEVIATION`） | `backend/tools/lightcurve.py` |

## 开发期工具

| 模块 | 由谁生成 / 辅助 | 使用的 ES Skills | 证据 |
|---|---|---|---|
| ES mapping 与 LogsDB 模板 | 待填写 | 待填写 | 截图 / 提交 |
| 导入脚本 | 待填写 | 待填写 | |
| 工具 schema | 待填写 | 待填写 | |

> 待团队补充：Qoder 生成或辅助的模块清单、使用的 11 个 ES Skills、至少 3 处可核查证据（截图、提交记录、录屏）。

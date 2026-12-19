# StarWarp 星跃

基于 Elasticsearch 9.4 与大模型（当前为 DeepSeek，可换任意 OpenAI 兼容接口）的系外行星观测目标调研 Agent：用自然语言筛选候选、检索文献、核查周边天区告警，最后生成一份每条理由都带出处、能按 ID 回查的观测提案。

规划与规格见 [docs/](docs/)：`PLAN.md`、`requirements.md`、`design.md`、`tasks.md`；M0 验证结论见 [docs/m0-results.md](docs/m0-results.md)。

## 快速开始

```bash
cp .env.example .env        # 填 LLM_API_KEY（DeepSeek）；嵌入默认用本地模型，无需 key
make install                # uv sync + pnpm install
make data                   # 启动 ES 9.4（trial 许可证）→ 建索引 → 导入星表 / 告警 / 论文 → 校验
make dev                    # 后端 :8000 + 前端 http://localhost:5173
```

- 首次导入会访问 NASA Exoplanet Archive、ALeRCE、arXiv、CDS hips2fits，响应缓存在 `data/cache/`，之后重跑不依赖外网，且结果幂等。回放模式断网可用的前提是 `data/cache/` 里已有天区影像和星图缓存（`make data` 会生成）。
- `make test`：单元测试 + 真实 ES 上的端到端测试（用脚本化的假模型，不需要密钥）。
- `make eval`：10 条固定对话的回归，断言工具选择和关键参数（需要密钥；每次改系统提示后运行）。

## 演示

| 轮次 | 说 |
|---|---|
| 1 | 帮我找距离地球 120 光年以内、大小接近地球的行星 |
| 2 | 范围缩小到 50 光年以内，按平衡温度接近地球排序 |
| 3 | TRAPPIST-1 e 有哪些相关研究？它附近有异常事件吗？ |
| 4 | 整理一份观测提案并保存 → 先算兴隆站可观测窗口，再出草稿 → 点“确认保存” → 导出 Markdown；点“会话审计”读回调用链 |
| 加演 | TOI-700 d 附近有异常事件吗？（0 命中，如实说明查询范围） |
| 加演 2 | 分析 TRAPPIST-1 e 宿主星的光变，有没有异常的亮度变化？（K2 + ZTF，统计异常候选） |
| 收尾 | 太阳系在银河系的什么位置？太阳是怎么绕银河系转的？（银河系视图 → 跟随太阳 → 地球视角） |

**录制与回放**：打开 `http://localhost:5173/?record=demo` 跑一遍，所有 SSE 事件写入 `backend/replay/recordings/demo.jsonl`。现场断网时按 **Ctrl+Shift+R** 切到回放（不调用模型和 ES，界面显示“回放”标记），或用 `make replay` 直接以回放模式启动。

## 结构

```
backend/   app.py（路由与 SSE）  agent/（循环、提示、会话状态）  tools/（4 个工具）  es/（mapping、模板）  replay/
ingest/    exoplanets.py  alerts.py  papers.py  verify.py
frontend/  Vite + TypeScript：对话、证据面板、3D 星图（Three.js）、天区影像（DSS2 + 告警叠加）、2D 天区、提案草稿卡片
eval/      cases.yaml  run.py
tests/     单元 + 真实 ES 集成
```

## 数据

| 索引 / 数据流 | 来源 | 说明 |
|---|---|---|
| `exoplanets` | NASA Exoplanet Archive `pscomppars` | 全量 6477 颗，一颗一条；`dist_ly` = `sy_dist × 3.26156`；`sky_pos`：lat=Dec，lon=RA（>180 时减 360） |
| `papers` | arXiv | 演示目标相关摘要 + 本地 `jina-embeddings-v2-base-zh` 768 维向量 |
| `lightcurves` | K2 C12（MAST）、ZTF DR（IRSA） | 时序索引（TSDB）；TRAPPIST-1 宿主星光变 |
| `logs-starwarp.alerts-default` | ZTF 公开告警（经 ALeRCE） | LogsDB；以 ZTF candid 去重 |
| `logs-starwarp.proposals-default` | Agent 提案 | 只追加；与真实告警分开存放 |
| `logs-starwarp.trace-default` | 每次工具调用 | 会话、工具、参数、命中数、耗时、模式 |

## 可视化与第三方素材

| 视图 | 内容 | 数据与素材来源 |
|---|---|---|
| 3D 星图 | 4840 个已知系外行星系统的真实位置，按宿主星温度着色；检索半径扫描、跃迁动效 | NASA Exoplanet Archive |
| 地球视角 | 从地球看出去的全天星空、星座连线与黄道十二宫、二十八星宿、观测站地平线与目标高度角 | 全天图：Mellinger 全天彩色巡天（经 [CDS hips2fits](https://alasky.cds.unistra.fr/hips-image-services/hips2fits)）；星座连线：[d3-celestial](https://github.com/ofrohn/d3-celestial)（BSD-3-Clause，见 `frontend/public/data/LICENSE-d3-celestial.txt`）；二十八宿距星坐标：CDS Sesame / SIMBAD |
| 天区影像 | 目标周边 DSS2 彩色影像与告警叠加 | CDS hips2fits |
| 太阳系 | 八大行星此刻位置（Astropy 内置星历）与按真实周期的公转、自转与轴倾角 | 行星贴图：[Solar System Scope](https://www.solarsystemscope.com/textures/)（CC BY 4.0） |
| 银河系 | 太阳在银河系中的位置与公转、跟随太阳的行星螺旋轨迹 | R0 = 8.178 kpc（GRAVITY 2019）、z0 = 20.8 pc（Bennett & Bovy 2019）、vc = 229 km/s（Eilers et al. 2019）；旋臂为程序生成的示意模型 |

距离与大小在太阳系、银河系视图中均经压缩，界面上有说明。

# BeamWeft

[English](README.md) · **简体中文**

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Website](https://img.shields.io/badge/Website-beamweft.com-0ea5e9.svg)](https://beamweft.com/)
[![Agent Toolkit](https://img.shields.io/badge/AI_Agent_Toolkit-MCP_%2F_CLI_%E2%86%97-8b5cf6.svg)](https://github.com/Tundracally/BeamWeft-toolkit)
[![Benchmarks](https://img.shields.io/badge/Benchmarks-beamweft--benchmarks-10b981.svg)](https://github.com/Tundracally/beamweft-benchmarks)

**开源确定性激光与光学系统全链路仿真工作台及 AI Agent 物理引擎（Apache-2.0）。**

### BeamWeft 全家桶一键直达

| 模块 | 简介 | 直达入口 |
| --- | --- | --- |
| **桌面 / 网页工作台** | 自由实验台、多级 `SystemChain` 整机链、64 项物理求解器、曜石暗/陶瓷亮双主题（本仓库） | [免费下载 Windows x64 安装包](https://github.com/Tundracally/BeamWeft/releases/latest) · [官网与在线计算器](https://beamweft.com/) |
| **AI 工具箱（MCP + CLI + Skill）** | 将同一套 64 项求解器与出版级绘图封装为 **13 项对称 MCP/CLI 工具**，免费一键接入 Antigravity / Codex / Claude Code / WorkBuddy / TRAE / DeepSeek | **[直达 `BeamWeft-toolkit` 仓库 →](https://github.com/Tundracally/BeamWeft-toolkit)** · [免费下载 `.pyz`](https://github.com/Tundracally/BeamWeft/releases/latest) · [一键配置页](https://beamweft.com/skills/beamweft-agent-toolkit/) |
| **独立数值基准验证** | 对标 reZonator 2、Manley–Rowe 守恒、被动调 Q 能量平衡、GNLSE 孤子与 12 站位 HeNe 实测的公开复现脚本 | [直达 `beamweft-benchmarks` 仓库 →](https://github.com/Tundracally/beamweft-benchmarks) |

> **快捷跳转**：你也可以直接在上方文件列表中点击 [`toolkit`](https://github.com/Tundracally/BeamWeft-toolkit) 子模块一步跳转至 AI 工具箱仓库；使用 `git clone --recursive https://github.com/Tundracally/BeamWeft.git` 可一次性拉取主工作台与工具箱全部源码。

BeamWeft 将交互式**自由实验台**（单程、驻波腔、共面环形腔，配备 6 大类 27 种商用光学器件可视化面板、双模式连续滑拖参数条、一键旁路/泵浦耦合、可复用自定义组合与曜石暗/陶瓷亮双主题）和多段**全链路整机（`SystemChain`）**统一在 **64 项确定性双精度物理求解器** 与可编辑 `.beamweft` 工程文件之上。

[官网与免费在线计算器](https://beamweft.com/) · [下载免费 Windows x64 安装包](https://github.com/Tundracally/BeamWeft/releases/latest) · [**AI 工具箱仓库 (MCP/CLI) ↗**](https://github.com/Tundracally/BeamWeft-toolkit) · [独立数值基准](https://github.com/Tundracally/beamweft-benchmarks) · [使用指南](docs/GUIDE_V2.md) · [物理模型与边界说明](docs/WORKBENCH.md) · [更新日志](CHANGELOG.md)

## 独立数值基准验证

| 验证项 | 实测数值结果 |
| --- | --- |
| 近轴 ABCD 谐振腔对标 reZonator 2 | 归一化偏差 `<= 8 × 10⁻¹⁶` |
| DFG / OPA 参量过程 Manley–Rowe 光子数守恒 | 最大相对残差 `5.06 × 10⁻¹⁶` |
| 被动调 Q 单周期能量守恒 | 相对残差 `1.44 × 10⁻⁹` |
| GNLSE 一阶光孤子传播一个色散长度 | 最大归一化脉形误差 `7.27 × 10⁻⁷` |
| 38 W 端泵光热固定点（平凹 / 凹平 / V 型折叠腔） | LG 横模基阶加密 `M²` 变化 `< 0.5%` |
| 公开 12 站位 HeNe 实测光束留出验证（4 留出站位） | 均方根半径误差 `7.12 µm` (T) / `8.51 µm` (S) |
| 自动化回归测试（后端 `pytest` + 前端 `node --test`） | 后端/物理 `1,763` 项 + 前端 `274` 项 |

## 快速开始

### 方式 1：直接下载免费预编译 Windows x64 客户端（免配环境）
前往 [GitHub Releases](https://github.com/Tundracally/BeamWeft/releases/latest) 或 [beamweft.com](https://beamweft.com/#downloads) 下载 `BeamWeft-Setup-x64.exe`，双击安装即可本地离线使用全部 64 项求解器，无需许可证或登录。

### 方式 2：免费接入 AI 工具箱（MCP + CLI + Skill）
把全部 64 项求解器与出版级绘图装进 Antigravity、Codex、Claude Code、WorkBuddy、TRAE 或 DeepSeek：
- 查看源码与文档：**[github.com/Tundracally/BeamWeft-toolkit ↗](https://github.com/Tundracally/BeamWeft-toolkit)**
- 从 [Releases](https://github.com/Tundracally/BeamWeft/releases/latest) 下载 `BeamWeft-Agent.pyz` 后一行接入：
  ```powershell
  py -3 .\BeamWeft-Agent.pyz --agent antigravity   # 可选：codex | claude | workbuddy | trae | deepseek | other
  ```

### 方式 3：从源码运行与复现测试
```powershell
# 后端与物理内核（Python 3.11+）
cd backend
python -m venv .venv
.\.venv\Scripts\pip install -r requirements-desktop.txt
.\.venv\Scripts\python -m pytest -q   # 运行物理与后端测试

# 前端界面（Node 20+）
cd ..\frontend
npm install
npm run build
npm test                              # 运行 274 项前端单测
```
依赖安装完成后，在 Windows 上直接运行 `Launch-BeamWeft.bat` 即可启动本地工作台。

| 画布上的 1064 nm 谐振腔 | 选中凹面镜查看参数 |
| --- | --- |
| ![BeamWeft 显示平面镜、自由传播段、凹面镜和计算所得的腔模包络](docs/images/beamweft-1.9-cavity.jpg) | ![凹面镜位于 54.25 mm 处，该位置的切向和弧矢方向腔模半径均为 193.89 µm](docs/images/beamweft-1.9-mirror.jpg) |

## 核心能力与诚实物理边界

- **自由实验台与亮/暗双主题**：6 大类 27 种商用光学器件可视化面板、5 套开箱系统模板、可复用自定义组合、双模式连续滑拖参数条（拖拽/细滑轨/输入）、首镜间距独立调节、一键旁路移出与一键泵浦耦合，以及平衡校准的曜石暗 / 陶瓷亮双主题。
- **全链路（`SystemChain`）与 64 项确定性物理求解器**：串联多段光路布局、非线性/增益/镀膜/衍射求解节点（`StudyNode`）、`ChainEdge` 与 `PhysicalLink`，支持二维空间场与接收面光强快照。覆盖近轴 ABCD（单程/驻波/共面环形）、光热耦合热腔、主被动调 Q、Frantz–Nodvik 脉冲放大、单轴/双轴晶体相位匹配（含单斜晶系 BiBO）、SHG/THG/SFG/DFG/OPO/受激拉曼（含二维走离与衍射）、飞秒光栅 CPA 与 GNLSE、薄膜 TMM 镀膜、二维标量菲涅耳衍射、光线束追迹与实验焦散/功率/图像二阶矩拟合。
- **物理边界说明**：冷腔近轴稳定（`|m| < 1`）不代表实际起振或热稳定；光路画布中的「二向色折转镜（几何）」仅描述几何折转，具体膜系反射/透射谱由独立 TMM 薄膜求解器与功率收支模型分别计算；强截断硬孔热腔在 `M²` 未收敛时会明确保留未收敛状态与加密历史。
- **可选的 AI Agent 协作**：不配置任何大模型也可 100% 离线手工完成全部仿真；需要时可自由接入 OpenAI 兼容 API（OpenAI / DeepSeek / 通义千问 / 智谱 / Kimi）、Anthropic 或本地 Codex CLI。
- **Windows 原生打包链路（`desktop/windows/`）**：WebView2 + NSIS 开源构建脚本，支持 42 个 Cython 原生编译加速模块（`--compile-core`）。

> 安全说明：BeamWeft 不控制真实激光器、电源、位移台、联锁、探测器或任何实验室硬件。所有仿真与 AI 辅助结论均须由具备资质的人员复核后方可指导实验。

![BeamWeft 光路工作台中的两镜谐振腔与计算得到的光束半径](docs/images/beamweft-workbench.png)

[桌面首页实景](docs/images/beamweft-home.webp) · [窄屏首页实景](docs/images/beamweft-home-mobile.webp)

## 解决什么问题

| 问题 | BeamWeft 的做法 |
|---|---|
| 实验知识分散在手册、SOP、笔记和附件里 | 使用两层 RAG 同时检索全局实验室文档和 Case 专属文档 |
| AI 回答难以审计 | 保存 retrieval run、citation、generated artifact、Agent step 和 tool call |
| 排障、计划、报告重复劳动多 | 自动生成结构化 plan、troubleshooting、report,几何参数由确定性物理内核计算 |
| 课题组需要长期协作 | 支持项目、用户、组、权限、知识库治理、prompt/workflow 版本和 Case bundle |

## 核心能力

- **Case-aware Agent chat**：持久化聊天会话，带上绑定 Case、最近对话、RAG 结果、citation 和检索置信度。
- **两层 RAG**：全局实验室知识作为共享依据，Case 附件和生成内容作为当前实验上下文。
- **全局知识库**：支持上传 PDF、TXT、Markdown、CSV、JSON、TSV、log 等共享文档。
- **知识库治理**：支持 source status、version、owner、reviewer、review time 和 reindex。
- **Tool-calling Agent 工作流**：自动路由普通聊天、实验计划、故障排查、实验报告和物理计算模块(谐振腔设计、相位匹配、镀膜评估、元件匹配、功率曲线)。
- **确定性物理内核**(纯 numpy):ABCD/高斯光束腔分析与**腔型设计搜索**(按实测热透镜裕度排序)、薄膜 TMM 镀膜评估、单轴/双轴相位匹配、功率曲线阈值与斜率效率拟合(含 Findlay-Clay / Caird 腔损耗反推)。实验计划里的几何与角度**是算出来的**,不是模型编的。
- **结构化元件库**:导入实验室元件清单(.xlsx),把镀膜/曲率/口径解析成结构化数据,按波长×功能做数据库级筛选,并针对需求逐参数判定(可用 / 需实测 / 淘汰,含非支配前沿)。腔型设计搜索只会推荐库里真有的镜子。
- **借还与损坏台账**:借出只减**可用量**、不动工作簿里的库存数(否则下次重新导入会静默清账);人工标注的损坏与解析出的状态分开存,重新导入冲不掉;借出去的、标损坏的元件不会进匹配结果,并给出显式淘汰理由。
- **文献检索**(三个入口:独立页面 / 案例模块 / Agent 对话):确定性检索免费免注册的 OpenAlex + arXiv,按 DOI/标题去重,状态诚实(查不到就明说,不静默返回空),支持 BibTeX 导出。结果为元数据与摘要——系统不读全文并明确声明;存档进案例的检索结果会成为计划/报告可引用的知识。
- **可打印方案**:腔设计结果带一张横向真实比例的**摆位图**(镜面朝向、晶体位置、冷腔基模包络与束腰),整页 `Ctrl+P` 即可存成 PDF 带进实验室——矢量图,白底黑字,导航与按钮自动隐藏。
- **结构化 AI artifact**：保存 plan、troubleshooting、report、image analysis、物理模块结果等生成内容。
- **Prompt/workflow 版本管理**：维护 active prompt 和 workflow version，支持可复现 AI 运行。
- **工程交接**。保存为 `.beamweft`，在另一套 BeamWeft 中打开原件和历史光路，复核计算后继续编辑并写回工程文件。[打开工程文件](docs/GUIDE_V2.md#在另一台电脑上复核案例)
- **项目级 ACL**：Case、知识检索、附件、生成、Agent task、Case module 和 bundle export 都遵循项目权限。
- **RAG eval 与 benchmark**：提供脚本和 API，评估检索准确率、延迟、索引吞吐和 LLM JSON 可靠性。
- **检索后端**：支持确定性的 `sql_json`、Chroma、pgvector，以及可选 cross-encoder reranking。
- **Provider 支持**：MockProvider、OpenAI-compatible Chat Completions(OpenAI、DeepSeek、通义千问/DashScope、智谱 GLM、Moonshot Kimi)、Anthropic。
- **双语 UI**：支持中英文界面切换。

## 技术架构

```text
React + Vite 前端
  -> FastAPI 后端
      -> Case / attachment / knowledge / generation / agent / collaboration APIs
      -> SQLAlchemy models 和 Alembic migrations
      -> 本地 SQLite 或 Docker PostgreSQL/pgvector
      -> 文件上传和全局知识文档
      -> RAG 文档解析、切块、embedding、检索、citation
      -> 确定性物理内核(ABCD/高斯腔、薄膜 TMM、相位匹配、功率曲线拟合)—— 纯 numpy,不经过 LLM
      -> 结构化元件库(清单解析 + 逐参数评估器)
      -> OpenAI 兼容 / Anthropic / Mock provider
      -> 审计日志、usage、Agent trace、generated artifact
```

## RAG 工作流

```text
全局文档 / Case 附件 / 生成内容
  -> 文本抽取
  -> chunk 切分
  -> embedding
  -> KnowledgeSource + KnowledgeChunk
  -> 查询时检索
  -> RetrievalRun + RetrievalResult
  -> 带 citation 的上下文
  -> chat 或 artifact generation
```

BeamWeft 有两类检索来源：

1. **全局实验室知识**：安全手册、SOP、光学元件目录和实验室规则。所有 Case 都可以检索这类文档。
2. **Case 专属知识**：Case 数据、附件、图像分析、历史报告和生成内容，用于补充当前实验上下文。

## Agent 工作流

```text
用户消息
  -> 创建或找到 chat session
  -> 保存 user message
  -> 判断意图
  -> 根据聊天历史、Case 数据、RAG 结果和 citations 构造上下文
  -> 返回聊天回复或创建正式 Agent task
  -> 保存 assistant message / task / artifact / citations
```

普通聊天时，后端会把结构化上下文交给模型回答。生成 artifact 时，系统会创建 `AgentTask`，生成步骤，调用工具，检索证据，生成内容，保存到 Case，并保留完整执行轨迹。

## 检索选项

默认 RAG 栈是确定性的本地实现：

- tokenization：ASCII 词项，加中文字符、bigram、trigram
- 常见安全和光学术语的 synonym expansion
- 按 `[SAF-PPE]`、`[SAF-SOP]`、`[OPT-MIRROR]` 等标题做 section-aware chunking
- chunk 上保存 section metadata
- 对安全和光学相关查询做轻量 domain boost

生产取向的检索后端也已经接入：

- `sql_json`：基于 JSON embedding 和词法评分的本地 fallback
- `chroma`：带本地持久化 collection 的 dense vector retrieval
- `pgvector`：PostgreSQL/pgvector 检索，SQL metadata 仍然是权威来源
- 可选 `sentence_transformers` cross-encoder reranker，只对有限候选集重排

操作和验收细节见 [docs/RAG_OPERATIONS.md](docs/RAG_OPERATIONS.md)。

## 当前评测证据

下面每个数字都可以用旁边的命令在本仓库复现,配置为**默认本地配置**
(`EMBEDDING_PROVIDER=local`、`RETRIEVAL_BACKEND=sql_json`、`AI_PROVIDER=mock`)。
测量时间 2026-07-26。每条命令都会把 JSON 报告写到 `docs/benchmarks/`,该目录**已 gitignore**
——因为报告可能索引到私有实验室文档,所以请在本地自行重跑生成,而不是依赖仓库里的副本。

检索语料是**合成的**(不是真实实验室制度、设备数据或安全培训材料),而且规模很小
(3 个文档源、5 个分块、10 条带标注的查询)。因此这些检索数字只说明**流程是通的**,
**不是**对生产规模准确率的声明。

| 检查项 | 结果 | 复现命令 |
|---|---|---|
| 后端测试套件 | 390 passed（含 reZonator 2 冷腔双精度对拍、商业授权与桌面会话测试） | `cd backend && py -m pytest -q` |
| 物理内核对拍(解析解/文献值) | 已含在上面（ABCD 腔与 reZonator 2 误差 `<= 8e-16`；TMM 对拍 `tmm`；2D `screen_m2` 与 Fresnel 对拍独立 FFT） | `py -m pytest tests/test_physics_*.py -q` |
| 意图路由用例 | 57 passed | `py -m pytest tests/test_router.py -q` |
| RAG 数据集断言 | 8 passed(37 条查询数据集) | `py -m pytest tests/eval_rag_dataset.py -q` |
| Agent 轨迹完整性 | 7 passed | `py -m pytest tests/eval_agent_trace.py -q` |
| API 鉴权依赖审计 | 80 条 `/api/*` 路由,0 findings | `py scripts/audit_endpoint_acl.py` |
| 前端单元测试与 lint/build | 通过（`beamLight`、`chainBeamProfile`、`chainOpticalGeometry`、`workbenchUx`、`latestRead`、`desktopLicenseNotice`） | `cd frontend && node --test tests/*.test.mjs && npm run lint && npm run build` |

合成语料上的检索质量与延迟
(报告:`docs/benchmarks/resume_metrics_*.json`):

| 指标 | 结果 |
|---|---:|
| Recall@1 | 90.00% |
| Recall@3 | 100.00% |
| Recall@5 | 100.00% |
| MRR | 0.95 |
| 查询延迟 p50 / p95 | 12.7 ms / 14.4 ms |
| 索引吞吐 | 103.9 块/秒 |

复现:`py scripts/benchmark_resume_metrics.py --repeats 3 --skip-llm`
(10 条标注查询 × 3 轮 = 30 次查询,top_k=5)。

结构化生成的输出形状与延迟(MockProvider,
`docs/benchmarks/latest_generation_latency.json`):

| 模式 | 次数 | Schema 通过率 | p50 延迟 |
|---|---:|---:|---:|
| plan | 3 | 100% | 658 ms |
| troubleshooting | 3 | 100% | 47 ms |
| report | 3 | 100% | 46 ms |

复现:`py scripts/benchmark_generation_latency.py --repeats 3`。
这里的延迟是确定性模板路径;接真实模型后延迟由模型主导
(用 `gpt-5` 生成一份实验计划约需 60–120 秒)。

其他 benchmark 脚本:

- `backend/scripts/benchmark_retrieval_backends.py`:配好 pgvector 数据库后,对比 `sql_json`、Chroma、pgvector。
- `backend/scripts/eval_authorized_rag.py`:在授权的私有语料上评测检索。

已知限制:

- 公开语料是合成的且规模很小;引用任何检索数字前请在你自己的语料上重测。
- 本地词法检索不能替代生产级 embedding 或 reranking。
- 上面的生成 benchmark 用的是 MockProvider,衡量的是 schema 形状与链路,不是模型质量。
- 物理结果是确定性的且有单元测试,但**纸面上稳定的腔不等于一定能出光**:泵浦模式重叠、镀膜损耗、对准质量仍然决定成败。

## Windows 快速启动

安装 [Python 3.11 或更高版本](https://www.python.org/downloads/)，勾选「Add python.exe to PATH」。将 Windows ZIP 完整解压到有写入权限的文件夹，再双击下面的启动器。ZIP 已包含构建好的界面。从 Git 仓库运行源码时，还需要安装 [Node.js 22.12 或更高版本](https://nodejs.org/) 来构建界面。

```bat
Launch-BeamWeft.bat
```

首次启动会安装 Python 依赖并打开本机工程库。你可以先手工搭光路、运行仿真，随后按需配置 Agent。[Windows 使用说明](docs/WINDOWS_TRIAL.md)

如果工作台已经打开，再次双击会连接到现有服务。安装或更新后首次打开会构建生产版界面，之后可复用本地构建。若端口由旧版本占用，请先保存工作并结束正在运行的任务，再关闭旧窗口。

启动器提供以下本机入口。

- 后端 API：<http://127.0.0.1:8000>
- 前端：<http://127.0.0.1:5173>
- Agent 工作台：<http://127.0.0.1:5173/agent>
- API 文档：<http://127.0.0.1:8000/docs>

## 手动本地启动

后端：

```powershell
cd backend
py -m pip install -r requirements.txt
py -m alembic upgrade head
py -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

前端：

```powershell
cd frontend
npm install
npm run dev -- --host 127.0.0.1 --port 5173
```

## Docker

默认 Compose 文件面向生产形态：后端不使用 reload，前端构建为静态文件并由 nginx 服务。

```bash
docker compose up -d --build
```

服务地址：

- 前端：<http://localhost:5173>
- 后端 API：<http://localhost:8000>
- API 文档：<http://localhost:8000/docs>

如果需要带热更新的开发模式：

```bash
docker compose -f docker-compose.dev.yml up -d --build
```

停止：

```bash
docker compose down
docker compose -f docker-compose.dev.yml down
```

部署和 release gate 细节见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)，当前验收矩阵见 [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md)。

## 环境变量

创建 `.env` 配置本地 provider 和运行参数。不要提交真实 API key。

```env
AI_PROVIDER=mock
STRICT_PROVIDER=false

OPENAI_API_KEY=
OPENAI_MODEL=gpt-5
OPENAI_BASE_URL=https://api.openai.com/v1

ANTHROPIC_API_KEY=
ANTHROPIC_MODEL=claude-sonnet-4-5

# 国内模型厂商(推荐):AI_PROVIDER 填厂商名 + 对应 key
DEEPSEEK_API_KEY=
DEEPSEEK_MODEL=deepseek-chat
QWEN_API_KEY=
QWEN_MODEL=qwen-plus
ZHIPU_API_KEY=
ZHIPU_MODEL=glm-4-plus
MOONSHOT_API_KEY=
MOONSHOT_MODEL=moonshot-v1-8k

DATABASE_URL=sqlite:///./beamweft.db
UPLOAD_DIR=./uploads
MAX_UPLOAD_SIZE=52428800
AUTO_CREATE_TABLES=true

EMBEDDING_PROVIDER=local
RETRIEVAL_BACKEND=sql_json
VECTOR_STORE_DIR=./vector_store
DOCKER_VECTOR_STORE_DIR=/app/vector_store
PGVECTOR_DIMENSION=384
RERANKER_PROVIDER=none

REQUIRE_AUTH=false
API_KEY=

VITE_API_URL=http://127.0.0.1:8000
```

Provider 模式：

- `mock`：确定性的本地 demo 模式(输出为固定模板,页面顶部会显示演示模式横幅)
- `deepseek` / `qwen` / `zhipu` / `moonshot`：国内模型厂商(DeepSeek、通义千问、智谱 GLM、Kimi),填对应 `*_API_KEY` 即可
- `openai`：OpenAI-compatible Chat Completions provider
- `anthropic`：Anthropic provider

严格评测时建议设置 `STRICT_PROVIDER=true`，这样真实 Provider 不可用时会明确失败，而不是回退到 MockProvider。

## 质量检查

后端测试：

```powershell
cd backend
py -m pytest tests -q
```

后端 lint：

```powershell
py -m pip install -r backend\requirements-dev.txt
py -m ruff check backend
```

前端 lint 和构建：

```powershell
cd frontend
npm ci
npm run lint
npm run build
```

本地一键验收：

```powershell
cd backend
py scripts\acceptance_check.py
```

Hosted CI 和私有 eval 证据可用后，运行最终 release audit：

```powershell
cd backend
py scripts\final_acceptance_audit.py
```

## Benchmark

运行可复现 benchmark：

```powershell
py backend\scripts\benchmark_resume_metrics.py --repeats 10 --top-k 5
```

跳过真实 LLM 调用：

```powershell
py backend\scripts\benchmark_resume_metrics.py --repeats 10 --top-k 5 --skip-llm
```

授权私有文档 eval 使用 `docs/evals/private/` 下的 JSONL 文件，该目录默认不提交到 Git：

```powershell
cd backend
py scripts\index_authorized_docs.py
py scripts\eval_authorized_rag.py --dataset ..\docs\evals\private\rag_eval_authorized_holdout.jsonl --top-k 5 --min-positive-hit-rate 0.85 --min-negative-rejection-rate 0.90
py scripts\tune_retrieval_thresholds.py --dataset ..\docs\evals\private\rag_eval_authorized.jsonl --top-k 5
```

## 主要 API

- `POST /api/cases`
- `GET /api/cases`
- `GET /api/cases/{case_id}`
- `GET /api/cases/{case_id}/bundle`
- `POST /api/cases/{case_id}/attachments`
- `POST /api/cases/{case_id}/generate-plan`
- `POST /api/cases/{case_id}/generate-troubleshooting`
- `POST /api/cases/{case_id}/generate-report`
- `POST /api/knowledge/sources/upload`
- `GET /api/knowledge/sources`
- `PATCH /api/knowledge/sources/{source_id}/governance`
- `POST /api/knowledge/search`
- `POST /api/agent/chat`
- `POST /api/agent/tasks`
- `GET /api/agent/tasks/{task_id}`
- `POST /api/collaboration/users`
- `POST /api/collaboration/groups`
- `POST /api/collaboration/projects`
- `POST /api/versioning/prompts`
- `POST /api/versioning/workflows`
- `POST /api/evals/rag`
- `POST /api/evals/rag/private-dataset`
- `POST /api/cases/{case_id}/modules`
- `POST /api/cases/modules/{module_id}/run`
- `GET /api/cases/{case_id}/components`
- `GET /api/cases/{case_id}/components/procurement.csv`
- `POST /api/inventory/import`
- `GET /api/inventory/items`
- `GET /api/inventory/sources`
- `DELETE /api/inventory/items`
- `POST /api/inventory/match`
- `POST /api/inventory/items/{item_id}/borrow`
- `POST /api/inventory/loans/{loan_id}/return`
- `GET /api/inventory/loans`
- `PATCH /api/inventory/items/{item_id}/condition`
- `POST /api/literature/search`

## 项目结构

```text
<仓库根目录>/
|-- backend/
|   |-- app/
|   |   |-- agent/          # context, routing, planner, orchestrator, tools
|   |   |-- api/            # FastAPI routes
|   |   |-- auth/           # API-key auth, roles, project-level ACL
|   |   |-- evals/          # 检索评测数据集与指标
|   |   |-- inventory/      # 元件清单解析、导入、逐参数评估器
|   |   |-- knowledge/      # 文档解析、切块、embedding、检索
|   |   |-- models/         # SQLAlchemy 模型
|   |   |-- observability/  # 审计与 usage 记账
|   |   |-- physics/        # 确定性物理内核：ABCD/高斯、TMM、相位匹配、热腔、
|   |   |                   #   调 Q、脉冲放大、SHG/SFG/拉曼、菲涅耳衍射、光斑与功率拟合
|   |   |-- workbench/      # 51 项注册物理求解器、SystemChain 与二维空间场快照
|   |   |-- providers/      # Mock、OpenAI 兼容(OpenAI/DeepSeek/通义/智谱/Kimi)、Anthropic
|   |   `-- schemas/
|   |-- alembic/
|   |-- scripts/            # 启动器、验收检查、Ed25519 license_issuer、native_library
|   |-- tests/
|   |-- requirements.txt
|   |-- requirements-desktop.txt
|   `-- requirements-dev.txt
|-- desktop/
|   `-- windows/            # 原生 WebView2 启动壳 (BeamWeft.cs)、NSIS 安装包与 build.py
|-- frontend/
|   |-- src/
|   |   |-- api/
|   |   |-- components/     # SystemChainWorkbench、ChainDock、BeamBenchPlot、ProductLicense 等
|   |   |-- pages/
|   |   |-- LanguageContext.jsx
|   |   `-- i18n.js
|   |-- tests/
|   |-- Dockerfile
|   |-- Dockerfile.dev
|   `-- package.json
|-- docs/                   # 使用指南、架构说明、物理边界、验收矩阵
|-- docker-compose.yml
|-- docker-compose.dev.yml
|-- pyproject.toml
|-- Launch-BeamWeft.bat
|-- README.md
`-- READMEcn.md
```

## 当前限制

- API-key authentication 适合本地和小范围可信部署；多人生产部署应接入更强的身份认证，并由服务端签发用户上下文。
- pgvector 和 Chroma 路径已经实现，但生产规模能力需要按目标部署配置运行文档中的集成检查。
- Cross-encoder reranking 可用，但默认关闭，因为它会增加延迟和模型依赖。
- Benchmark 默认使用 synthetic evaluation documents，除非替换为授权的真实实验室文档。
- AI 生成内容只能作为辅助草稿，不能替代正式安全制度、SOP 或人工判断。

## License

MIT License。详见 [LICENSE](LICENSE)。

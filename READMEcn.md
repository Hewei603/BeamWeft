# BeamWeft 2.0.0

[English](README.md) · **简体中文**

一套开源的光学仿真工作台。可以只算一个谐振腔，也可以从泵浦一路搭到接收面。在 3D 实验台上布置元件，切到 2D 检查光束半径，或让 Weft Agent 根据项目资料调用同一套物理引擎。手工建模和物理计算可离线完成，无需配置 AI。

[下载 Windows x64 安装包](https://github.com/Tundracally/BeamWeft/releases/latest/download/BeamWeft-Setup-x64.exe) · [发行说明与校验值](https://github.com/Tundracally/BeamWeft/releases/latest) · [官网](https://beamweft.com/?lang=zh) · [快速上手](docs/GUIDE_V2.md) · [在线手册](https://beamweft.com/docs/?lang=zh) · [外部 Agent 接入](docs/MCP.md)

**安装一次，三种操作方式**　打开示例即可手动仿真。右侧 Weft Agent 使用你配置的模型 API。Codex 和 Claude Code 通过随附的 MCP 入口访问同一份已保存工程。三种方式共用本地光学引擎。

## 一套整机，两种观察方式

在 **3D 实验台**上核对光源、镜片、增益介质和观察面的空间关系。下面的例子用 940 nm 光源泵浦 Yb:YAG，沿着折叠光路追踪 1030 nm 输出。

![3D 实验台上的 Yb:YAG 激光系统与输出光路](docs/images/2.0/system-3d.png)

切到 **2D 光路**，沿同一套系统逐段检查光束包络。选中元件查看参数，把观察面放到关心的位置读取数值。多级整机会记录下一级计算采用了上游的哪一项输出。

![同一套多级整机的 2D 光路与计算结果](docs/images/2.0/system-2d.png)

[下载这套 Yb:YAG 整机工程](examples/v2/Yb-YAG-1030.beamweft) · 示例用 35 W 光源和双透镜耦合，模拟连续输出约 3.58 W。图中顶部的 3.58 nJ 为 1 ns 窗内积分能量，不能当作单脉冲能量。

比较近场与 4f 中继像面，两处的切向与弧矢二阶矩半径（D4σ/2）分别约为 417 µm 和 444 µm。

2D 和 3D 都可在整机与区段间切换，光路连接保持不变。拖动观察探针只改变取样位置，拖动传播终点会改动模型。修改末段时，求解器会尽量复用未受影响的上游结果。需要独立核对时，选择 **全量复算**。

## 只研究一个谐振腔

用腔镜、镜间距和工作波长就能检查冷腔稳定性与本征模尺寸。改变曲率半径，或扫描镜间距，查看稳定区和调节余量。此时可以不建泵浦段。要进一步判断起振阈值或输出功率，还需给出增益和损耗等条件。

![独立谐振腔及其计算得到的腔模包络](docs/images/2.0/cavity.png)

[下载 800 nm 钛宝石四镜 Z 形腔](examples/v2/Ti-Sapphire-800.beamweft) · 在该冷腔模型中，切向与弧矢方向的最小束腰半径分别约为 31.87 µm 和 31.44 µm，两处束腰的轴向位置略有差别。

## 让 Weft Agent 参与同一个实验

直接说想做什么。点 **＋** 上传附件或引用归档资料，点旁边的 **本轮设置** 可以限制操作权限或单独设定本轮的 token 预算。默认按需读取历史记录并统计用量。展开任务可查看执行过程和用量。

在本机桌面版打开右侧的 **Weft Agent → ＋ → 工作区**。将测量数据、实验笔记或元件库快照放进项目文件夹，交代实验目标。Agent 可以查找资料、运行计算、保存报告，答复中的链接可以打开计算记录和已归档的成果。

> 帮我跑一下，看看光过了后面这两片镜子，光斑变大了还是变小了？

![Weft Agent 右侧对话与光学工程](docs/images/2.0/weft-agent.png)

在这个示例中，可以对照中继入口和第二片透镜后 100 mm 处的观察面核验答复。两处的切向半径都是 0.4171 mm，弧矢半径都是 0.4438 mm，光斑大小基本不变。

- **途中补充要求**　任务执行时选择“补充本轮”，Agent 会在原有权限内根据新信息继续决策。
- **复核计算依据**　展开记录核对输入、单位和未满足的条件，必要时手动接管光路或另存设计方案。
- **带走实验工程**　先把需要带走的文件归档，再导出 `.beamweft`。工作区目录与本机的绑定保留在原电脑。

使用 Weft Agent 前请配置 [模型 API](docs/MODEL_API.md)。模型服务方可能收到任务内容与引用的材料。

## 通过 MCP 接入外部 Agent

![MCP 修改第二片透镜的焦距，3D 实验台定位了变更的元件](docs/images/2.0/shared-mcp.png)

画布标出元件、改动前后的参数和本次求解状态。打开「跟拍」自动定位改动，手动移动视角即可接管。MCP 操作已保存的版本，本地草稿仍由你决定是否切换。外部 Agent 的模型用量由宿主管理。

Windows 安装包已包含本机 MCP 入口。外部助手使用宿主自己的模型，能与桌面共用同一份已保存工程。宿主可能把工程内容发给模型，请只连接可信的宿主。

1. 在宿主的 MCP 设置中添加 `stdio` 服务，选择安装目录下的 `BeamWeft-MCP.exe`，参数留空。默认目录为 `%LOCALAPPDATA%\Programs\BeamWeft`。运行该文件时可用 `--config` 查看配置，也可用 `--register codex` 或 `--register claude` 通过对应宿主的命令行工具注册。
2. 请助手调用 `beamweft_workspaces`，确认返回 `mode=live`，再用 `beamweft_cases` 列出工程。资料库和独立文档中的工程可能同号，选择时要同时核对工作区和工程。
3. 用 `beamweft_case` 读取已保存版本，再用 `beamweft_tools` 查看可用操作。计算和独立试算用 `beamweft_try`，获准修改主工程后用 `beamweft_call`。画布上尚未保存的草稿留在编辑器里。资料库会自动保存变更，写回已打开的 `.beamweft` 文件需要单独调用 `beamweft_save_document`。

从源码接入时，先在 PowerShell 中设置 `$env:BEAMWEFT_MCP_ENABLED = '1'` 再启动工作台。在宿主中选择 `backend\.venv\Scripts\python.exe` 的完整路径作为命令，唯一参数为 `backend\scripts\beamweft_mcp.py` 的完整路径。确保两边使用同一数据目录。

[配置示例与冲突恢复](docs/MCP.md) · [批处理、参数扫描与出图](docs/MCP.md#batch)

## 物理计算与验证

工作台提供 65 项已注册的物理研究方法。[求解器手册](https://beamweft.com/docs/solvers/?lang=zh) 列出了输入字段、默认值与单位。

| 想回答的问题 | 可用模型与计算 |
| --- | --- |
| 光束怎样传播？ | 高斯光束 ABCD 传播、驻波腔与环形腔、像差及失调分析 |
| 泵浦怎样影响腔模？ | 泵浦成像、热透镜、热腔自洽求解 |
| 模型能预测怎样的输出？ | 连续波增益饱和、主动与被动调 Q、Frantz–Nodvik 脉冲放大 |
| 光谱和光斑怎样变化？ | 晶体相位匹配、非线性频率转换、色散、薄膜与菲涅耳衍射 |
| 计算和实测相差多少？ | 焦散拟合、相机二阶矩、功率曲线和留出测点验证 |

[模型假设与适用范围](docs/WORKBENCH.md) · [可复现的数值基准](https://github.com/Tundracally/beamweft-benchmarks) · [验收记录](docs/ACCEPTANCE.md)

## 从源码运行

[源码地图与执行流程](docs/ARCHITECTURE.md) · [测试入口](backend/tests/README.md)

Windows 下安装 Python 3.11+ 与 Node.js 22.12+，在有写入权限的目录中运行启动器。首次启动需要联网安装依赖。

```powershell
git clone https://github.com/Tundracally/BeamWeft.git
cd BeamWeft
.\Launch-BeamWeft.bat
```

在仓库根目录打开 PowerShell，用独立的 Python 环境运行测试。

```powershell
cd backend
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest tests -q
cd ..\frontend
npm ci
npm test
npm run lint
npm run build
```

[系统架构](docs/ARCHITECTURE.md) · [部署与 Docker](docs/DEPLOYMENT.md) · [检索与索引](docs/RAG_OPERATIONS.md) · [参与贡献](CONTRIBUTING.md) · [安全问题](SECURITY.md) · [更新日志](CHANGELOG.md)

本项目采用 [Apache License 2.0](LICENSE)，署名信息见 [NOTICE](NOTICE)。

# BeamWeft 2.0.1

[English](README.md) · **简体中文**

开源的通用激光与光学仿真平台——把谐振腔 ABCD 光束传播、端泵热透镜（含键合复合晶体端帽热机械边界）、连续/主动与被动调 Q/MOPA 速率方程、非线性晶体相位匹配与倍频/和频/差频/拉曼级联（含二维空间走离光斑）以及高精度多层薄膜 TMM 校核，统一在同一套纯物理内核与 **3D/2D 光学实验台** 上。

[下载 Windows x64 安装包](https://github.com/Tundracally/BeamWeft/releases/latest/download/BeamWeft-Setup-x64.exe) · [PyPI（`pip install beamweft`）](https://pypi.org/project/beamweft/) · [发行说明与 SHA-256](https://github.com/Tundracally/BeamWeft/releases/latest) · [官网](https://beamweft.com/?lang=zh) · [在线文档](https://beamweft.com/docs/?lang=zh)

**一套纯物理内核（`beamweft-core`），两种最顺手的运行方式：**
1. **Headless CLI + 15 工具 MCP + 实时 3D/2D 画布**（Windows / macOS / Linux，Python 3.11+，2.39 MB 自包含 Wheel，仅 5 个核心依赖 `numpy / scipy / pydantic / mpmath / mcp`）。专为 **Claude Code / Antigravity / Cursor / Windsurf** 与 Python 科研/自动化脚本设计。
2. **桌面端工作台**（Windows x64 `BeamWeft-Setup-x64.exe`、Docker 或源码启动）。提供完整的离线 3D/2D 交互式实验台、内置 Weft Agent、元件库存管理、`.beamweft` 便携工程与随附的 `BeamWeft-MCP.exe`。

---

## 方式 A · Headless 命令行、15 工具 MCP 与实时 3D/2D 画布（跨平台推荐）

仅需 Python 3.11+（无需 Node.js、无需数据库、无需装完整桌面端）：

```bash
# 从 PyPI 一键安装（2.39 MB 自包含包，已内置 3D/2D Live Viewer 前端与 355 nm 演示激光器）
pip install beamweft
# 或免全局安装直接体验：
# uvx beamweft viewer --demo

# 1) 检查安装环境
beamweft --version
beamweft info

# 2) 一键体验：自动求解内置 355 nm 复合晶体主动调Q三倍频激光器，并弹出实时 3D/2D 光学实验台
beamweft viewer --demo

# 3) 一键安全接入本机 AI 客户端（Antigravity / Claude Code / Cursor / Windsurf）
#    自动检测客户端并先生成 .bak 备份，遇到语法损坏的 JSON 拒绝覆盖
beamweft mcp status
beamweft mcp install --viewer

# 4) 纯命令行 / 服务器离线求解并一键导出工程交付物（w(z) CSV / BOM / 报告）
beamweft solve my_laser.beamweft.json --out summary.json
beamweft export my_laser.beamweft.json --profile wz.csv --bom bom.csv --report report.html
beamweft mcp config                  # 输出通用 JSON / Codex TOML 配置片段（适配任意 Agent）
```

接通后，您在 Claude Code / Antigravity / Codex / WorkBuddy / DeepSeek Harness / Cursor 里直接用自然语言让 AI 建腔、加折镜/晶体或扫参，无边框暗房 **Live 3D/2D Viewer**（默认 `http://127.0.0.1:8765`）会通过 SSE **免刷新实时更新**——呈现悬浮在深空银河背景上的阳极氧化黑铝光学台、AI 操作时的 3D 级联激光点火波与顶部相干扫光线、终端玻璃接收板上的实时发光 2D 光斑、左下角逐行操作字幕、右下角多轮寻优收敛折线、2D 稳定区图示波器，以及一键论文白底矢量图 `SVG`、`2× PNG`、`w(z) CSV`、`BOM CSV` 与可打印 `HTML/PDF` 报告导出。

详细工具说明、Python API 与 `--dry-run` 演练见 **[MCP 与 Headless 指南](docs/MCP.md)**。

---

## 方式 B · 桌面端工作台（Windows x64 / 源码 / Docker）

### Windows x64 原生安装版

1. 下载 [`BeamWeft-Setup-x64.exe`](https://github.com/Tundracally/BeamWeft/releases/latest/download/BeamWeft-Setup-x64.exe)，并对照 [`SHA256SUMS.txt`](https://github.com/Tundracally/BeamWeft/releases/latest) 核验哈希：
   ```powershell
   Get-FileHash -Algorithm SHA256 .\BeamWeft-Setup-x64.exe
   ```
2. 运行安装程序，从开始菜单启动 **BeamWeft**。所有手动建模和物理引擎均可完全离线运行，无需配置任何模型 API。
3. 如需将外部 AI 客户端连到桌面端共享工程库，可在工作台 **设置 → 外部 Agent · MCP** 一键配置，或在 PowerShell 运行：
   ```powershell
   & "$env:LOCALAPPDATA\Programs\BeamWeft\BeamWeft-MCP.exe" --config
   & "$env:LOCALAPPDATA\Programs\BeamWeft\BeamWeft-MCP.exe" --register claude   # 或 --register codex
   ```

### 唯一「光学实验台」：3D 布局 + 2D 包络 + 实时物理读数

在 **3D 实验台** 上核对端泵耦合、镜架、键合复合晶体、折叠臂和观察面空间关系：

![3D 实验台上的 Yb:YAG 激光系统与输出光路](docs/images/2.0/system-3d.png)

切到 **2D 光路**，沿同一套系统逐段检查切向/弧矢光束包络、在独立比例与同比例纵轴之间自由切换，并查看接收面二维走离光斑：

![同一套多级整机的 2D 光路与计算结果](docs/images/2.0/system-2d.png)

[下载 Yb:YAG 整机工程](examples/v2/Yb-YAG-1030.beamweft) · [下载 800 nm 钛宝石四镜 Z 形腔](examples/v2/Ti-Sapphire-800.beamweft)

### 内置 Weft Agent（可选）

打开右侧 **Weft Agent**，配置 [模型 API](docs/MODEL_API.md) 并挂载本地实验文件夹（`＋ → 工作区`），即可让助手基于实测数据与同一套物理求解器协同完成建模、对比与复算。

![Weft Agent 右侧对话与光学工程](docs/images/2.0/weft-agent.png)

---

## 物理能力覆盖与诚实边界

| 领域 | BeamWeft 2.0 内置物理模型 |
| --- | --- |
| **谐振腔与光束传播** | 驻波腔 / 环形腔 / 单程 ABCD 传播、斜入射 T/S 像散、1D/2D 稳区扫描、腔镜倾斜与偏心失调灵敏度 |
| **端泵热腔自洽耦合** | 光纤芯径/NA 等效 $M^2$ 泵浦耦合、径向与轴向热传导、**键合复合晶体无掺杂端帽热机械边界（自动抑制自由端面热鼓包）**、热透镜自洽迭代、模式重叠与输出 $M^2$ 估计 |
| **激光动力学与超快** | 连续波（四能级/准三能级）、主动调 Q、被动调 Q（可饱和吸收体）、Frantz–Nodvik 脉冲放大、光栅/棱镜/啁啾镜 GDD/TOD 色散压缩 |
| **非线性光学与二维空间场** | Sellmeier 温变色散库（KTP / LBO / BBO / BiBO / KDP / DKDP / MgO:PPLN / KGW / ZGP 等）、SHG/SFG/THG/4HG/DFG/OPA/OPO/拉曼相位匹配与多级串联、**2D 分步走离场与接收面光强热图** |
| **薄膜镀膜与实验拟合** | 80 位精度 `mpmath` 多层膜 TMM（任意入射角与 `s/p/avg` 偏振、`R/T/A/GD/GDD/TOD`）、实测曲线插值、ISO 11146 $M^2$ 焦散拟合、相机光斑二阶矩与光纤注入耦合 |

*能力边界*：BeamWeft 专注激光谐振腔、非线性频率转换与近轴/标量场整机设计；**不是**宽视场多片成像镜头像差优化软件（Zemax/CODE V）、通用三维异形有限元应力软件（COMSOL/ANSYS）、多层膜自动逆向配方软件（TFCalc/OptiLayer）或微纳光子 FDTD 仿真软件。

[模型假设与适用范围](docs/WORKBENCH.md) · [在线求解器手册](https://beamweft.com/docs/solvers/?lang=zh) · [独立数值基准](https://github.com/Tundracally/beamweft-benchmarks)

---

## 部署指南（源码 / Headless / Docker）

完整的部署、鉴权、数据迁移、备份与发布门禁见 **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**。

### 1. 跨平台源码安装 Headless 核心（Windows / macOS / Linux）

```bash
git clone https://github.com/Tundracally/BeamWeft.git
cd BeamWeft
pip install -e .
beamweft viewer --demo
```

### 2. Windows 源码一键启动完整桌面工作台

安装 Python 3.11+ 与 Node.js 22.12+ 后运行：

```powershell
git clone https://github.com/Tundracally/BeamWeft.git
cd BeamWeft
.\Launch-BeamWeft.bat
```

### 3. Docker Compose 团队/服务器部署

```bash
docker compose up -d --build
# 前端页面：http://127.0.0.1:5173  |  后端 API：http://127.0.0.1:8000/docs
```

### 4. 本地测试与自包含 Wheel 构建

```powershell
# 后端代码检查与测试
cd backend
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m ruff check .
.\.venv\Scripts\python.exe -m pytest tests -q

# 前端代码检查、单元测试与双入口构建（index.html + viewer.html）
cd ..\frontend
npm ci
npm run lint
npm test
npm run build

# 构建自包含 Headless Wheel（自动打包 viewer.html + 静态资源 + 物理数据库）
cd ..
.\backend\.venv\Scripts\python.exe scripts\build_wheel.py --out dist
```

[工程架构与源码地图](docs/ARCHITECTURE.md) · [完整部署手册](docs/DEPLOYMENT.md) · [MCP 与 Headless 指南](docs/MCP.md) · [桌面使用指南](docs/GUIDE_V2.md) · [参与贡献](CONTRIBUTING.md) · [安全说明](SECURITY.md) · [更新日志](CHANGELOG.md)

本项目采用 [Apache License 2.0](LICENSE)，署名信息见 [NOTICE](NOTICE)。

# BeamWeft 2.0 MCP 与 Headless 使用指南

BeamWeft 2.0 提供两种互补的 MCP 接入方式，均基于同一套纯物理引擎（`beamweft-core`），同时支持 `mcp` SDK 1.x 与 2.x：

| 模式 | 适用场景 | 入口命令 | 依赖要求 |
| :--- | :--- | :--- | :--- |
| **模式 A · Headless 15 工具 MCP + Live 3D/2D Viewer**（跨平台推荐） | Claude Code / Antigravity / Cursor / Windsurf、macOS/Linux/Windows、快速对话搭腔与实时看 3D/2D | `beamweft mcp install --viewer` / `beamweft mcp serve` | 仅 Python 3.11+（5 个纯数值依赖，零数据库/Web 框架） |
| **模式 B · 桌面端共享工作台 MCP** | 与正在运行的 Windows 桌面工作台共享 SQLite 资料库、元件库存与 `.beamweft` 文档 | `BeamWeft-MCP.exe`（或 `backend/scripts/beamweft_mcp.py`） | Windows 安装包或完整源码环境 |

> 安全提示：外部 AI 宿主会将其调用 MCP 获取到的工程数据发往您在该宿主中配置的模型服务，请仅连接您信任的宿主。

---

## 一、模式 A：Headless 15 工具 MCP + 实时 3D/2D 画布（推荐）

### 1. 安装（Windows / macOS / Linux）

```bash
pip install beamweft
# 或使用 uv：uv tool install beamweft
# 从源码仓库开发安装：pip install -e .
```

验证安装与内置资源路径：

```bash
beamweft --version
beamweft info
```

### 2. 一键接入本机 AI 客户端

先查看本机已检测到的宿主（只读）：

```bash
beamweft mcp status
```

演练写入（`--dry-run` 不修改任何文件）或正式写入（加 `--viewer` 可在 MCP 启动时自动弹出实时 3D/2D 画布）：

```bash
# 仅预览变更
beamweft mcp install --viewer --dry-run

# 自动写入所有已检测到的客户端（Antigravity / Claude Code / Cursor / Windsurf）
beamweft mcp install --viewer

# 或只接入指定客户端
beamweft mcp install --client claude-code --viewer
beamweft mcp install --client cursor --viewer
beamweft mcp install --client antigravity --viewer
```

安全保护机制：
- 写入前自动在原配置文件旁创建 `.bak` 备份；
- 严格保留您原有的其他 `mcpServers` 条目；
- 如果目标 JSON 文件本身存在语法错误，直接报错并**拒绝覆盖**；
- 随时可用 `beamweft mcp uninstall` 干净卸载 `beamweft` 条目。

### 3. 弹出实时 3D/2D 光学实验台（SSE 自动同步）

您可以先手动打开实时画布，也可以让 MCP 的 `viewer_open` / `--viewer` 自动唤起：

```bash
# 秒开内置 355 nm 复合晶体主动调Q三倍频演示
beamweft viewer --demo

# 或打开空白实时画布，等待 AI 客户端推送
beamweft viewer --port 8765
```

当外部 AI 客户端调用 `bench_create` / `bench_add_stage` / `bench_solve` 时，MCP 会自动发现本地 `~/.beamweft/viewer.json` 中正在运行的 Viewer，并通过 SSE **免刷新推送** 3D 面包板、2D 光路包络与 2D 接收面光斑热图。

### 4. Headless 15 个物理原子工具一览

所有工具均返回紧凑摘要（避免向大模型上下文倾倒数十 KB 原始数组），并支持相关性排序的多词 OR 检索：

| 分类 | 工具名 | 功能说明 |
| :--- | :--- | :--- |
| **统一光路台** | `bench_create` | 创建/重置连续光学实验台（标题、主波长、可选直接打开 Viewer） |
| | `bench_inspect` | 查看处方级编号 `stage_uids`、布局 `sections`、波长与求解摘要。一个处方级可展开为多个布局 |
| | `bench_set_elements` | 自由放置/替换任意一级上的光学元件（镜片、透镜、晶体、空气段、光阑等） |
| | `bench_add_stage` | 省略 `uid` 时自动编号。替换时使用返回的 `stage_uids` 中的编号 |
| | `bench_remove_stage` | 传入处方级的 `uid` 移除该级 |
| | `bench_solve` | 耦合求解全链路（热腔、调 Q、非线性转换与可选 2D 空间走离）并同步至 Viewer |
| | `bench_save_load` | 读写 `.beamweft.json` 便携文件，或导出 `w(z)` 原始数据 CSV (`export_profile`)、BOM CSV (`export_bom`) 与可打印工程报告 (`export_report`) |
| **物理专项与诊断** | `solve_thermal_cavity` | 端泵热腔扫描（支持 `front_endcap_mm` / `rear_endcap_mm` 键合复合晶体端帽边界） |
| | `solve_nonlinear_crystal` | 非线性晶体相位匹配角 $(\theta,\phi)$、$d_{\text{eff}}$、走离角与接收带宽 |
| | `probe_bench` | 探针读取指定 $z$ 处光斑（$w_T, w_S, d_{1/e^2}, d_{\text{FWHM}}, d_{90}$）、泵浦模式重叠与峰值光强。每次最多 12 个截面，逐点读数见 `cold_paraxial.probes`。密集曲线用 `export_profile` |
| | `scan_parameter` | 对任意元件参数执行快速 1D 扫描或双参数 2D 稳定区图扫描。长数组在 MCP 响应中精简，完整扫描同步至 Live Viewer |
| | `analyze_misalignment` | 腔镜倾斜（µrad）与透镜偏心（µm）闭光线失调灵敏度分析 |
| | `analyze_coating` | 80 位精度多层薄膜 TMM（`exact_stack` / `vendor_curve` / `archetype`） |
| | `lookup_material` | 多词 OR 检索光学材料 Sellmeier 折射率 $n(\lambda, T)$、增益介质卡片与非线性晶体 |
| **可视化联动** | `viewer_open` | 启动或连接本地实时 3D/2D 光学实验台画布并立即同步状态 |

### 5. 离线命令行求解（无界面 / CI）

```bash
# 求解保存的 .beamweft.json 并输出结构化指标
beamweft solve my_laser.beamweft.json --out summary.json

# 仅跑快速 1D 物理求解（跳过 2D 空间走离网格）
beamweft solve my_laser.beamweft.json --no-spatial
```

---

## 二、模式 B：连接 Windows 桌面安装版（共享资料库与独立文档）

Windows 桌面安装包（`BeamWeft-Setup-x64.exe`）随附原生启动器 `BeamWeft-MCP.exe`，默认位于 `%LOCALAPPDATA%\Programs\BeamWeft\BeamWeft-MCP.exe`。外部助手可与桌面界面实时共享同一个已保存工程。

### 1. 查看配置或一键注册

```powershell
$bridge = Join-Path $env:LOCALAPPDATA 'Programs\BeamWeft\BeamWeft-MCP.exe'

# 打印 mcpServers 配置片段（只读）
& $bridge --config

# 自动注册到 Codex CLI 或 Claude Code
& $bridge --register codex
& $bridge --register claude
```

手动添加 `stdio` 服务示例：

```json
{
  "mcpServers": {
    "beamweft-workbench": {
      "command": "C:\\Users\\YOUR_NAME\\AppData\\Local\\Programs\\BeamWeft\\BeamWeft-MCP.exe",
      "args": []
    }
  }
}
```

> 也可直接在桌面端界面 **设置 → 外部 Agent · MCP** 一键查看状态与复制配置。

### 2. 桌面共享 MCP 操作顺序

| 步骤 | 工具 | 关键行为 |
| --- | --- | --- |
| 选择工作区 | `beamweft_workspaces` | `library` 为资料库，`document` 为已打开的独立 `.beamweft` 文档。首次无窗口调用可按需后台拉起资料库。 |
| 定位工程 | `beamweft_cases`、`beamweft_case` | 同一 `workspace_id` 下查找 `case_id`，读取 `version`、光路 `revision_id` 与整机 `chain_id`。 |
| 创建工程 | `beamweft_create_case` | 仅在 `library` 中创建持久工程。 |
| 查找操作 | `beamweft_tools` | 支持多词相关性 `query` 搜索与 `name` 参数 Schema 查验。 |
| 试算与方案对比 | `beamweft_try` | 运行只读查询、物理计算或保存候选方案，不改正式主版本。 |
| 正式写入 | `beamweft_call` | 提交正式修改（带 `version` / `base_revision_id` 乐观锁防覆盖）。 |
| 翻页读取 | `beamweft_page` | 按 `page_id` + `offset` 或 `path` 分段读取大结果。 |
| 写回独立文件 | `beamweft_save_document` | 仅在用户明确要求时将变更写回已打开的 `.beamweft` 文件。 |

### 3. 冲突恢复与源码接入

- **遇到 `409` 冲突**：重新调用 `beamweft_case` 读取最新 `version`，合并双方改动后再提交，不要盲目覆盖版本号。
- **源码模式接入桌面 MCP**：设置 `$env:BEAMWEFT_MCP_ENABLED = '1'` 启动桌面工作台，宿主命令填 `backend\.venv\Scripts\python.exe`，参数填 `backend\scripts\beamweft_mcp.py`，并保证两侧使用相同的 `BEAMWEFT_DATA_DIR`。
- **停用本机 MCP**：设置环境变量 `BEAMWEFT_MCP_ENABLED=0` 后重启即可。

<a id="batch"></a>

### 4. 通过桌面安装包直接调用 Headless CLI（无需另装 Python）

Windows 桌面安装包内已捆绑完整 Headless 运行时，可直接通过 `--offline` 转发到 `beamweft` CLI：

```powershell
$bridge = Join-Path $env:LOCALAPPDATA 'Programs\BeamWeft\BeamWeft-MCP.exe'

& $bridge --offline info
& $bridge --offline viewer --demo
& $bridge --offline solve .\my_laser.beamweft.json --out .\summary.json
& $bridge --offline mcp serve
```

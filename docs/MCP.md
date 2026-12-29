# 用外部 Agent 操作 BeamWeft 工程

Windows 安装包内含本机 MCP 服务入口。外部 Agent 可以读取已保存的工程、运行工作台计算并保存结果。模型由所选宿主提供，无需先配置工作台内置的模型服务。宿主可能把读取到的工程内容发给它所使用的模型，请仅连接可信的宿主。

## 连接桌面安装版

在 PowerShell 中查找安装版入口并查看配置。`--config` 只打印配置片段。若安装时换了目录，请用实际安装路径。

```powershell
$bridge = Join-Path $env:LOCALAPPDATA 'Programs\BeamWeft\BeamWeft-MCP.exe'
& $bridge --config
```

**使用 Codex CLI 或 Claude Code** 时，确认宿主命令行工具可用，按需运行下面的其中一条命令注册服务。注册会修改所选宿主的用户配置。服务名为 `beamweft-workbench`。若同名服务已配置，请先核对宿主中的现有设置。

```powershell
& $bridge --register codex
& $bridge --register claude
```

**手动接入** 时，在宿主的 MCP 设置中添加本机 `stdio` 服务，选择上述 `BeamWeft-MCP.exe`，参数留空。若宿主支持 `mcpServers`，可将 `--config` 输出的服务条目合并到现有配置。示例如下。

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

重新加载宿主，确认可以调用 `beamweft_workspaces` 且返回 `mode=live`。首次查找可能需要数秒来启动本机工程库。仅列出 MCP 工具不会打开工程。

可以先请 Agent 做一次只读核对。

> 列出 BeamWeft 已打开的工作区和其中的工程标题。告诉我每个工程属于资料库还是独立文档。先不要运行仿真、创建工程或写入文件。

## 操作顺序

| 步骤 | 工具 | 关键行为 |
| --- | --- | --- |
| 选择工作区 | `beamweft_workspaces` | `library` 为资料库，`document` 为已打开的独立工程。若只列出了文档，传 `open_library=true` 打开资料库。`headless=true` 表示由后台进程提供服务。 |
| 定位工程 | `beamweft_cases`、`beamweft_case` | 先用 `workspace_id` 列表，再用同一工作区的 `case_id` 读取工程。不同工作区可以有同号工程。记录返回的 `version`、光路 `revision_id`、整机 `chain_id` 和最近操作。 |
| 创建工程 | `beamweft_create_case` | 仅在资料库中使用，传入 `workspace_id` 和 `title`。创建后即持久保存。 |
| 查找操作 | `beamweft_tools` | 不带筛选参数时按 `read`、`compute`、`write` 分组。用 `query` 搜索描述，或用 `name` 查看参数。嵌套类型可加 `definition`，例如 `EditableElement`。完整 JSON Schema 用 `full=true`。 |
| 读取、计算或保存候选方案 | `beamweft_try` | 允许 `read`、`compute`、`save_optical_variant` 和 `begin_optical_study`，会按操作追加结果与记录，保留主光路和整机版本。 |
| 修改主光路或整机 | `beamweft_call` | 可执行有写入权限的工作台操作。涉及正式修改时，按宿主的权限提示核对目标和参数。 |
| 继续读取 | `beamweft_page` | 大结果按页返回。传 `page_id` 和 `offset=next_offset`，依次拼接 `text`，直到 `next_offset` 为 `null`。也可直接传 `path` 读取字段，如 `["result","revision_id"]`。 |
| 写回独立文件 | `beamweft_save_document` | 仅在用户明确要求写回已打开的独立文档时调用。资料库已自动持久化。 |

`beamweft_try` 和 `beamweft_call` 都要传 `workspace_id`、`case_id`、上次读取的 `version`、操作 `name` 和 `arguments`。`beamweft_tools` 返回的 `preferred_tool` 指明推荐入口。宿主可以为不同入口设置审批。试算仍会追加记录，服务端会拒绝通过试算入口修改正式工程或写回文档。若宿主没有授权正式写入，可先保存候选方案，等用户在工作台核对。

工作台与外部 Agent 共享已保存版本。画布里尚未保存的改动只存在于当前编辑器。希望 Agent 接着编辑草稿时，先在工作台保存该版本。只想探索替代方案时，可用 `save_optical_variant` 保存候选方案。正式修改用 `save_optical_project` 并传准确的 `base_revision_id`。修改已有整机要传 `parent_id`，计算整机使用 `run_system_chain` 和明确的 `chain_id`。

### 在新工程里验证计算

> 在资料库新建名为「单程验证」的工程。用 beamweft_tools 查询 save_optical_project，把它的 example_arguments 原样用于这个空工程。回读工程并报告使用的波长、传播长度和新版本编号。再查询 save_system_chain，在同一工程保存其示例整机，按返回的整机编号调用 run_system_chain，报告各节点的实际计算状态。不要改动别的工程。

示例参数仅用于验证接入。处理用户已有工程时，应从保存的工程读取参数、元件身份和连接关系。

## 冲突与恢复

- 收到 `409` 时重新读取工程，核对用户刚保存的版本和操作记录。保留双方修改，避免给旧输入直接换上最新版本号。
- `beamweft_try` 与 `beamweft_call` 自动生成 `request_id`。预计操作较长时，可预先提供 UUID。若宿主超时，先读取工程记录，完全相同的请求才可复用原 UUID。成功的写入请求重放返回已保存的操作回执。新建工程与文件写回没有这个重放机制，重试前先核对状态。
- 分页内容仅保留在当前会话的内存中。过期后应重新读取已保存的记录，避免为翻页而重复执行写入。
- 独立文档关闭后，先重新打开原文件再定位其工作区。没有桌面窗口时，资料库可按需在后台启动，默认空闲 10 分钟退出。再次调用会重连。

## 源码开发与隔离计算

源码模式使用安装了 `backend/requirements-desktop.txt` 的 Python 运行 `backend/scripts/beamweft_mcp.py`，无参数启动共享工作台的 stdio 服务。`Launch-BeamWeft.bat` 默认启用本机连接。可在模型设置的「外部 Agent · MCP」复制适合本机路径的配置。确保桌面与宿主给服务传入相同的 `BEAMWEFT_DATA_DIR`。如显式设置 `BEAMWEFT_MCP_DIR`，两边应指向同一本机用户私有目录。此目录含临时连接凭据，避免放入同步目录、共享目录或提交到版本库。

如需关闭本机接入，请为桌面与宿主进程设置 `BEAMWEFT_MCP_ENABLED=0` 并重启。直接托管的 Web API 默认不注册本机连接。启用身份验证的多人服务器不支持本机 MCP 接入。

<a id="batch"></a>

## 文件批处理与绘图 / File-only batch processing

同一安装包支持不接触工程库的本地文件计算。需要在工作台看到修改时，使用上面的默认连接。需要用脚本导出多套独立结果时，在可写目录打开 PowerShell，运行以下命令。

```powershell
$bridge = Join-Path $env:LOCALAPPDATA 'Programs\BeamWeft\BeamWeft-MCP.exe'
& $bridge --offline capabilities
& $bridge --offline example --output .\results
& $bridge --offline schema optical_scan_1d
& $bridge --offline schema study_matrix
```

使用 `run`、`scan`、`study`、`matrix`、`chain` 和 `render` 处理设计、扫描、复合计算和制图。命令后加 `--help` 查看输入格式。`--offline mcp` 提供仅处理文件的 stdio 接口。源码入口是 `python backend/scripts/beamweft_mcp.py --offline`，与桌面共用引擎版本。导出的 `project.beamweft` 可以由桌面打开。批处理不会将修改推送到正在打开的实验台。

For scripts, use `BeamWeft-MCP.exe --offline` with one of the commands above. This interface reads and exports files. For a live project, start the same executable without arguments and select a workspace and case. No Python installation is required on Windows.

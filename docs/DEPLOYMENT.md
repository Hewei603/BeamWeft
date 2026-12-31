# BeamWeft 2.0 部署与验收指南

本文档面向个人研究者、实验室团队与运维人员，覆盖 BeamWeft 2.0 的 **4 种官方部署方式**、鉴权配置、数据备份与发布前验收流程。

---

## 一、部署方式总览（按场景选择）

| 部署方式 | 适合人群 | 平台支持 | 所需环境 | 启动耗时 |
| :--- | :--- | :--- | :--- | :--- |
| **1. Headless CLI + MCP + Live Viewer** | AI Agent 用户（Claude Code / Antigravity / Cursor）、Python 科研脚本、CI 服务器 | Windows / macOS / Linux | Python 3.11+（仅 5 个轻量依赖） | ~30 秒 |
| **2. Windows 原生桌面安装包** | 实验室单机交互式建模、离线使用、双击打开 `.beamweft` | Windows 10/11 x64 | 零额外依赖（内置 Python + WebView2） | ~1 分钟 |
| **3. 本地源码部署** | 二次开发、定制物理研究插件、调试前后端 | Windows / macOS / Linux | Python 3.11+、Node.js 22.12+ | ~3 分钟 |
| **4. Docker Compose 服务部署** | 课题组共享服务器、PostgreSQL + pgvector 文献检索与团队协作 | Linux / macOS / Windows | Docker Desktop / Docker Engine | ~5 分钟 |

---

## 二、方式 1：Headless CLI + MCP + Live 3D/2D Viewer（跨平台）

### 从 PyPI 安装（推荐）

```bash
pip install beamweft
# 或使用 uv：
# uv tool install beamweft
# uvx beamweft viewer --demo
```

离线 / 内网机器也可从 [GitHub Releases](https://github.com/Tundracally/BeamWeft/releases/latest) 下载 `beamweft-2.0.1-py3-none-any.whl` 后本地 `pip install ./beamweft-2.0.1-py3-none-any.whl`。

### 从源码可编辑安装

```bash
git clone https://github.com/Tundracally/BeamWeft.git
cd BeamWeft
pip install -e .
```

### 验证与接入

```bash
beamweft --version
beamweft info                      # 检查 core 状态与内置 viewer_assets 路径
beamweft viewer --demo             # 启动内置 355 nm 激光器实时 3D/2D 画布
beamweft mcp status                # 探测本机 AI 客户端
beamweft mcp install --viewer      # 一键安全写入 MCP 配置（自动生成 .bak 备份）
beamweft mcp config                # 打印通用 JSON / Codex TOML 配置片段
beamweft solve bench.beamweft.json --out summary.json
beamweft export bench.beamweft.json --profile wz.csv --bom bom.csv --report report.html
```

> Headless 运行时零依赖 FastAPI、SQLAlchemy、Pillow、OpenPyXL 或 Node.js，可在无图形界面的 Linux 计算节点上直接跑 `beamweft solve` 或通过 Python `import beamweft.core` / `from beamweft.bench import OpticalBench` 批量计算。

---

## 三、方式 2：Windows x64 桌面安装包部署

1. 从 [GitHub Releases](https://github.com/Tundracally/BeamWeft/releases/latest) 下载 `BeamWeft-Setup-x64.exe` 与 `SHA256SUMS.txt`。
2. 在 PowerShell 核对 SHA-256：
   ```powershell
   Get-FileHash -Algorithm SHA256 .\BeamWeft-Setup-x64.exe
   ```
3. 运行安装器（按当前用户安装至 `%LOCALAPPDATA%\Programs\BeamWeft`，卸载保留用户工程库）。
4. **静默隔离验收安装**（不写开始菜单、不改注册表文件关联，适合自动化测试）：
   ```powershell
   Start-Process -FilePath .\BeamWeft-Setup-x64.exe -ArgumentList "/S /ISOLATED /D=C:\Temp\BeamWeft-Test" -Wait
   # 卸载隔离副本：
   Start-Process -FilePath "C:\Temp\BeamWeft-Test\Uninstall.exe" -ArgumentList "/S" -Wait
   ```
5. 桌面安装目录内同时提供 `BeamWeft-MCP.exe`：
   - 无参数运行：作为桌面共享 MCP stdio 服务；
   - `--register claude` / `--register codex` / `--config`：注册或查看宿主配置；
   - `--offline info|viewer|solve|mcp`：直接调用随包 Headless CLI。

---

## 四、方式 3：本地源码部署与更新

### Windows 一键启动与更新（写给实验室同学）

1. 安装 Python 3.11+ 与 Node.js 22.12+。
2. 克隆仓库并双击 **`Launch-BeamWeft.bat`**（首次启动会自动创建 `.venv`、安装依赖、构建前端并打开浏览器）。
3. 日常升级只需双击 **`Update-BeamWeft.bat`**（自动停旧进程 → `git pull` → 重启）。
4. 实验数据默认保存在源码目录外的 `%USERPROFILE%\BeamWeft-Data`（含 `beamweft.db`、`uploads\`、`vector_store\`），重装或切换源码目录不会覆盖个人资料库。

### macOS / Linux / 手动双进程启动

```bash
# 终端 1：启动后端 API
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000

# 终端 2：启动前端工作台
cd frontend
npm ci
npm run dev -- --host 127.0.0.1 --port 5173
```

---

## 五、方式 4：Docker Compose 生产部署

确保 Docker Engine / Docker Desktop 已运行。默认 `docker-compose.yml` 面向生产：后端关闭热重载、前端由 Nginx 托管静态资源、数据库使用 PostgreSQL + pgvector。

```bash
docker compose up -d --build
docker compose ps
```

预期启动 3 个服务：`db`、`backend`、`frontend`。健康检查：

```bash
curl http://127.0.0.1:8000/health
curl http://127.0.0.1:8000/docs
```

停止服务：`docker compose down`；开发热重载模式：`docker compose -f docker-compose.dev.yml up -d --build`。

> 升级已有 Compose 部署时，请保留原 Compose 项目名以及 `.env` 中建库时的 `POSTGRES_USER`、`POSTGRES_PASSWORD`、`POSTGRES_DB`，避免创建出新的空白卷。

### 鉴权与项目级权限（共享服务器必配）

本机单人演示可设 `REQUIRE_AUTH=false`；共享服务器请启用：

```env
REQUIRE_AUTH=true
API_KEY=replace-with-a-strong-secret
```

客户端请求需携带：

```text
X-BeamWeft-API-Key: replace-with-a-strong-secret
X-User-Id: <user id>
X-User-Role: user|reviewer|admin
```

共享生产环境建议置于反向代理（Nginx / Caddy / Cloudflare Access）与统一身份认证之后。

### 数据备份

- **本机 SQLite**：备份资料库目录下的 `beamweft.db` 与 `uploads/`。
- **Docker PostgreSQL**：
  ```bash
  docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > beamweft-backup.sql
  ```
  同时备份 Docker 卷 `backend_uploads` 与 `backend_vector_store`。

---

## 六、发布前本地验收与自包含打包门禁

```powershell
# 1) 后端检查、全量测试、迁移与 ACL 路由审计
cd backend
.\.venv\Scripts\python.exe -m ruff check .
.\.venv\Scripts\python.exe -m pytest tests -q
.\.venv\Scripts\python.exe scripts\acceptance_check.py --skip-tests --skip-frontend --skip-lint

# 2) 前端检查、单元测试与双入口构建（index.html + viewer.html）
cd ..\frontend
npm ci
npm run lint
npm test
npm run build

# 3) 构建并自动审计 Headless 自包含 Wheel（2.39 MB）
cd ..
.\backend\.venv\Scripts\python.exe scripts\build_wheel.py --out dist

# 4) 构建 Windows x64 原生安装器（详见 desktop/windows/README.md）
.\backend\.venv\Scripts\python.exe desktop\windows\build.py `
  --webview-sdk <path-to-Microsoft.Web.WebView2.1.0.3537.50.nupkg> `
  --webview-offline <path-to-MicrosoftEdgeWebView2RuntimeInstallerX64.exe> `
  --makensis <path-to-makensis.exe> `
  --output <fresh-output-dir>
```

# BeamWeft 测试导航

从[架构地图](../../docs/ARCHITECTURE.md)找到要改的模块。下表路径相对于 `backend/`。先跑对应一组，再跑完整回归。Windows 使用已有虚拟环境，开发依赖见 [requirements-dev.txt](../requirements-dev.txt)。

| 改动 | 先读的测试 | pytest 目标 |
|---|---|---|
| 内置助手、模型、工具和中断恢复 | [入口与打包边界](agent/test_architecture.py) · [设计会话](agent/test_design_harness.py) · [执行轨迹](agent/test_trace.py) | `tests/agent` |
| 实时 MCP 与外部客户端 | [本机连接](mcp/test_mcp_local.py) · [工作台操作](mcp/test_external_workbench.py) · [stdio](mcp/test_mcp_stdio.py) | `tests/mcp` |
| 工作台、研究和整机 | [工作台](test_workbench.py) · [研究](test_scientific_studies.py) · [端口](test_study_connections.py) | `tests -k "workbench or study or chain"` |
| 数值计算 | [光束](test_physics_beam.py) · [薄膜独立参考](test_physics_tmm_oracle.py) · [材料](test_physics_materials.py) | `tests -k "physics or thermal or nonlinear"` |
| 旧工程、记录与桌面包 | [读写回环](test_package_roundtrip_all_modes.py) · [回执](test_solver_receipt.py) · [构建清单](test_desktop_manifest.py) | `tests -k "package or receipt or desktop or migration"` |
| 独立文件计算 | [数值一致性](../batch/test_scientific_integrity.py) · [批处理接口](../batch/test_toolkit.py) | `batch` |

## 在 backend 目录运行

```powershell
$py = '.\.venv\Scripts\python.exe'
& $py -m pytest tests/agent tests/mcp -q
& $py -m pytest tests -q -rs
& $py -m pytest batch -q
```

[一键验收](../scripts/acceptance_check.py) 会运行 Ruff、后端与批处理测试、SQLite 迁移、路由权限检查、前端 lint、测试和构建。已跑过两套后端测试时可省略它们。

```powershell
& $py scripts/acceptance_check.py
& $py scripts/acceptance_check.py --skip-tests --skip-frontend
```

只验前端可在 [frontend/](../../frontend/) 依次运行 `npm run lint`、`npm test` 和 `npm run build`。官网和桌面安装测试分别见 [CI](../../.github/workflows/ci.yml) 和 [安装包检查](../../.github/workflows/installer.yml)。

## 隔离与复现

- [conftest.py](conftest.py) 在应用导入前关闭开发环境配置和旧库自动迁移，使用临时数据库、模拟模型与独立附件目录。共用 Harness 用例构造器在 [support/harness.py](support/harness.py)。测试私有数据留在临时目录。
- [pgvector 集成测试](integration/test_pgvector_retrieval.py) 需要独立、已完成迁移的 PostgreSQL 测试库。默认跳过。可单独设置 `PGVECTOR_TEST_DATABASE_URL`，具体服务和依赖见 CI。切勿指定实际资料库。
- Rezonator 参考实现默认位于仓库根目录 `rezonator2-master/`，也可指定 `REZONATOR_REFERENCE_DIR`。设置 `REQUIRE_REZONATOR_REFERENCE=1` 时缺少基准会报错。
- 计算改动需要记录输入、单位、算法版本和容差，核对完整输出及保存后重算。上表的快速筛选只覆盖部分用例。

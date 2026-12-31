# BeamWeft 工程架构

先从用户操作定位源码。应用只有一套内置 Agent 执行循环。手动操作不依赖模型，实时 MCP 使用宿主的模型，离线 CLI 在独立上下文计算。

## 入口与职责

| 要检查的行为 | 首先打开 | 接着追踪 |
|---|---|---|
| 应用启动和路由 | [主程序](../backend/app/main.py) | [本地启动器](../backend/scripts/desktop_launcher.py) · [Windows 壳](../desktop/windows/BeamWeft.cs) |
| 用户打开工程 | [页面路由](../frontend/src/App.jsx) | [工程页](../frontend/src/pages/CaseDetail.jsx) · [统一工作台](../frontend/src/components/ExperimentWorkbench.jsx) |
| 手动保存与运行 | [工程 API](../backend/app/api/workbench.py) | [光路与版本](../backend/app/workbench/projects.py) · [光学传播](../backend/app/workbench/optics.py) |
| 新建任务、追加指令、停止和事件流 | [任务 API](../backend/app/api/workbench_runs.py) | [前端请求](../frontend/src/api/workbench.js) · [任务归属](../backend/app/run_ownership.py) |
| 模型循环和最终答复 | [Harness 主循环](../backend/app/agent/service.py) | [工具分发](../backend/app/agent/tools.py) · [设计会话](../backend/app/agent/design_harness.py) · [模型协议](../backend/app/providers/tool_calling.py) |
| 实时 MCP（桌面共享） | [stdio 桥接](../backend/scripts/beamweft_mcp.py) | [连接](../backend/app/mcp/local.py) · [本机 API](../backend/app/api/mcp_workbench.py) · [允许的操作](../backend/app/mcp/external.py) |
| Headless CLI、15 工具 MCP 与实时 Viewer | [统一 CLI](../backend/beamweft/cli.py) | [无数据库光路台](../backend/beamweft/bench.py) · [15 工具 MCP](../backend/beamweft/mcp_server.py) · [SSE 3D/2D Viewer](../backend/beamweft/viewer.py) · [安全注册](../backend/beamweft/mcp_install.py) |
| 物理公式、输入、单位及输出端口 | [纯物理内核](../backend/beamweft/core.py) | [科学接口](../backend/app/study_api.py) · [研究目录与执行](../backend/app/workbench/studies.py) · [物理模块](../backend/app/physics/) |
| 整机节点、依赖和传播 | [图执行](../backend/app/workbench/chain_graph.py) | [端口](../backend/app/workbench/chain_ports.py) · [空间场](../backend/app/workbench/chain_spatial.py) |
| 计算记录与工程文件 | [计算回执](../backend/app/solver_receipt.py) | [导出](../backend/app/case_package.py) · [恢复](../backend/app/open_case.py) · [原生文件](../backend/app/native_document.py) |
| 维护与验证 | [工作台手册](WORKBENCH.md) | [测试导航](../backend/tests/README.md) · [扩展实例](../examples/) · [验收](ACCEPTANCE.md) |

```mermaid
flowchart TD
  GUI[工作台手动操作] --> API[api/workbench]
  Weft[内置 Weft Agent] --> Runs[api/workbench_runs] --> Loop[agent/service]
  Loop <--> Provider[模型 API]
  Loop --> Review[agent/design_harness]
  Loop --> Tools[agent/tools]
  Other[外部助手] --> Stdio[stdio 桥接] --> Local[本机 MCP API] --> External[mcp/external]
  External --> Tools
  External -->|保存独立方案| Project[光路与工程版本]
  API --> Project
  API --> Study[科学计算 Study]
  API --> Graph[整机 SystemChain]
  Tools --> Project
  Tools --> Study
  Tools --> Graph
  Graph --> Project
  Graph --> Study
  Project --> Physics[物理内核]
  Study --> Physics
  Files[离线文件和批处理] --> Isolated[独立计算上下文]
  Isolated --> Study
  Isolated --> Graph
  Project --> Store[所在工程的版本与计算记录]
  Study --> Store
  Graph --> Store
```

## 一次内置任务如何执行

```mermaid
sequenceDiagram
    participant UI as 工程工作台
    participant API as 任务 API
    participant A as Weft Harness
    participant P as 模型提供方
    participant T as 工具与求解器
    participant DB as 工程数据库
    UI->>API: POST /api/cases/{id}/workbench/runs
    API->>DB: 校验工程引用，登记任务与请求
    API-->>UI: 202 和任务编号
    API->>A: execute_run
    loop 有预算且仍需计算
        A->>P: 当前目标、上下文、允许的工具
        P-->>A: 工具请求或 finish
        alt 请求工具
            A->>T: 校验参数、操作范围与基线
            T-->>A: 计算结果或可修正错误
            A->>DB: 保存调用和证据
        else 请求完成
            A->>A: 校验结果引用、数值和设计审核
        end
    end
    A->>DB: 写入结果或中断交接
    UI->>API: 订阅进度或重读任务
    API-->>UI: 真实状态、结果和可追溯记录
```

工具按需发现。执行边界由 [task_scope.py](../backend/app/agent/task_scope.py) 和各工具输入模型共同约束。
[turn_context.py](../backend/app/agent/turn_context.py) 整理模型输入，[continuation.py](../backend/app/agent/continuation.py) 根据已提交的进展判断是否续行。
[claims.py](../backend/app/agent/claims.py) 校验答复引用的数值，[handoff.py](../backend/app/agent/handoff.py) 组织中断交接。
当前预算以 [service.py](../backend/app/agent/service.py) 的 MAX_ROUNDS、MAX_CALLS 和 MAX_AUTO_CONTINUATIONS 为准，另外受 [模型预算](../backend/app/providers/task_budget.py) 约束。

工程任务复用已有会话、步骤、工具调用和结果表。旧聊天的摘要与记忆仅保留 [数据库结构](../backend/app/models/archived_chat.py)，不进入模型上下文。旧聊天和旧固定任务端点已移除。打开 /agent 可选择工程进入工作台。专用设计记录、历史光路、旧工程格式和实际测量数据仍可按各自的读取规则使用。

## 当前主工作流

### 一个工程的三个入口

手动画布、Weft Agent 和外部助手共享工作台的工程版本、求解器、元件、工作区与计算记录。手动操作独立运行。Weft Agent 通过[模型 API](MODEL_API.md)决定下一步操作。外部助手通过[本机 MCP](MCP.md)提交结构化命令，独立负责自己的模型和对话。

| 环节 | 约束与实现 |
|---|---|
| 本机连接 | `app/mcp/local.py` 按资料库或打开文件发现正在运行的本机服务。桌面窗口与 stdio 入口使用各自的授权。无窗口时可以按需启动资料库 |
| 目标和版本 | `app/api/mcp_workbench.py` 区分资料库与独立文档。`mcp/external.py` 将工作区、工程身份、已保存的光路和整机版本绑定。未提交的画布草稿留在前端 |
| 能力和执行 | `agent/tools.py` 注册工具并调用工程服务。外部接口只开放明确选出的操作及已注册的科学计算。试算允许计算和保存独立方案。正式写入另行校验基线、整机父版本及硬件锁 |
| 结果和回放 | 写入前登记请求与执行进程。同一请求重试返回原有记录编号。工程文件包含已结束的操作记录，排除进程身份信息。独立文件通过原有文件锁和变更检查显式写回 |
| 界面交接 | `ExternalActivity.jsx` 订阅工程级操作，断线重连时重读记录。用户正在编辑的草稿与历史版本优先保留。模型只能将实际求解的结果作为本轮计算证据 |

### 工作台主要契约

`ExperimentWorkbench` 是统一入口。目标、资料、当前光路、分析结果和执行记录围绕同一案例组织，元件编辑只是工程对象操作。主要契约如下：

| 对象／职责 | 实现 |
|---|---|
| 用户选择的工程、元件、库存、附件与结果引用 | `agent/context.py` 的 `ContextRefs`；提交时校验归属，历史引用不自动恢复当前硬件 |
| 迭代 Agent、实际工具记录及结论 | `agent/service.py`、`tools.py`、`contracts.py`；各模型 API 共用同一调度器 |
| 有身份和约束的通用工程对象、版本与保存复算 | `workbench/projects.py`；单程、驻波和共面环形模型共用 `workbench/optics.py` |
| 库存新增／修订与不确定信息 | `inventory/service.py`；前端和 Agent 共用，库存修订不改写工程历史 |
| 库存到计算模型的物理适配 | `inventory/crystals.py` 与 `projects.py`；参数来自记录而非案例常数，尚无适配器的对象明确要求完整模型 |
| 参数扫描和模型来源 | `workbench/analyses.py`；前端与 Agent 同一持久化路径，保存工程版本或明确标为探索模型 |
| 可独立调用的科学计算 | 扩展接口 `app/study_api.py` 描述输入、求解函数、模型范围和输出视图。工作台、Agent 与 HTTP 客户端共用注册和执行路径 |
| 统一结果展示 | `OpticalProject`、`OpticalFieldView`、`OpticalScanView`；按所选模型展示曲线、截面、位置与假设 |

常规实验变化通过数据和工具调用完成。新增物理能力通过模型与工具契约扩展。可用模型包括近轴 ABCD、热腔、速率方程、波形变频和横向场计算。每项结果的适用范围由对应求解器声明。多个模型分别收敛仍需逐项核对它们的交接条件。

### 自由实验台、物理引擎与 Weft Agent

| 层 | 负责的数据 | 执行边界 |
|---|---|---|
| 工作台 | 物件身份、几何、输入截面、主光路与入射支路、观察面 | 允许先放无源元件。放置单独光源时只建立输入和传播区间。模板必须主动选择。2D、3D 和参数面板编辑同一份工程 |
| 物理引擎 | 模型输入、冻结版本、带单位和通道的端口、数值检查及失败原因 | 只按已安装模型求解。光束传播、冷腔稳定、起振、功率和脉冲需要各自的输入。局部计算可以独立存在 |
| Weft Agent | 目标、用户约束、候选版本、实际运行编号、比较与复核记录 | 通过工程与研究接口保存和执行。模型提出改动，工作台从求解器记录计算指标。未执行、未验证和模型未覆盖的要求保留为未完成项 |

前端的 `opticPrescription.js` 从模型参数与器件处方生成编辑字段。`sourcePlacement.js` 区分已有路径的输入、新支路、单独光源和从自由台创建的注入级。没有给定输入时保留无源布局。带有独立功率波形的整机通过波形节点调功率，避免编辑两份互相矛盾的输入。快捷组合保留在组合库内。三维位置受所选光路模型和几何约束限制，支架、外壳与伪彩只用于辨认物件。

`chain_builder.py` 将物理级编译为可编辑的光路、研究节点和连接。`chain_graph.py` 保存冻结版本和执行记录。新增求解能力应能经这条路径与手工编排的图互通。采样问题由错误类型和代码驱动有限次重试。改变窗口后重新做成对网格检查，未通过时不发布光斑。对于同一接收面、通道、波长、记录时刻，`chain_spatial.py` 同时列出横向场积分功率和标量波形功率。两种模型可以给出不同结果。禁止将两者拼接推算瞬时峰值强度。

自主迭代由 `design_harness.py` 维护本轮状态。工程、运行和工具调用各有独立编号。

1. `design_plan` 记录目标和约束。简单计算可直接调用工具。
2. `save_system_chain` 保存候选版本，窄范围改动可指定父版本和已有参数路径。所有改动重新走工程校验。每个版本由 `run_system_chain` 实际执行。续接旧运行须同时选择系统和归属该系统的运行记录，经 `resume_design` 回读。
3. `design_metrics.py` 从有类型的输出端口和核验过的接收场提取指标。`compare_designs` 核对单位、量纲、物理条件、重复版本和已声明的固定参数。固定路径引用编译后的节点，候选中缺项或数值改变即排除。未结构化的自然语言约束仍需评审核对。
4. `design_proofs.py` 按工程和运行编号回读求解报告。两路独立模型会话各自只读同一份原始请求、物理图、实算比较、收敛和波形积分记录。它们没有工程写权限，无法看到对方的结论。评审结论绑定所选版本，后续更版使旧结论失效。评审服务缺失时标为证据有限。
5. `claims.py` 对答复中可识别的显式物理量核对来源与单位。未核实内容按条隐藏，保留原始调用记录。数值核对、版本评审和最终任务状态分别存储。任一项通过都不能替代其余检查。

新增模型的回归应同时覆盖不同起点和失败路径。可用无源镜片先入场、独立椭圆光源、非默认通道名、固定参数被篡改、仅部分节点成功以及旧复核失效检查跨层行为。

下文保留已有子系统与兼容路径的详细索引；旧模块接口不代表主工作流。

### 将计算网格与仪器原件配准

相干传播、端口探测和相机原件处理可以发布同一种横向光强图。每张图声明两组以毫米计的单元边界、每格积分信号的单位、坐标轴和取得这些数值的依据。仿真的面密度先乘物方单元面积，相机的同一分箱直接累加净读数。这也适用于尺寸不等的边缘分箱。已保存的相干出射场可以在自己的参考面重新取样，每边最多 512 格。工程随动预览只传绘制屏幕所需的密度图，保存时才构造交换网格。

比较使用实验者给出的变换，将观测坐标先按需要镜像，再转动和平移到参考平面。正交网格按横纵区间的交长积分。任意转角使用凸多边形裁切，按每个交叠区的面积累加参考信号。观测格须完整落在参考图内才能取得可比的积分，共有窗口以外的像素保留为空。参考图的分箱决定可解析的最细结构。这种积分量与面密度的区分，以及按像素交叠面积重投影的原理，也可在天文图像处理文献中核对。[Montage 重投影原理](https://irsa.ipac.caltech.edu/Montage/docs/algorithms.html) · [Astropy Reproject 关于通量与面亮度的说明](https://docs.astropy.org/projects/reproject/en/latest/explanation/algorithms.html)

同窗归一化的带符号残差用于检验形状，质心位移反映配准后仍存在的偏移。用户提供独立标定系数和依据后，可同时比较共有区域的积分幅值。当前对单元内响应采用均匀近似，比较结果中保留各图的数值收敛、背景和饱和警告。

### 换一个实验需要改哪里

| 实验变化 | 目前由谁完成 | 实际边界 |
|---|---|---|
| 更换一个由现有模型描述的器件 | 实验者调整工程数据。无焦组件可以提供两个方向的实测或设计 ABCD 矩阵，多个光学面也可以保存成一个实物组合。 | 矩阵用于一阶传播。它没有给出衍射图、孔径损耗或真实像素强度。 |
| 增加一种独立分析或数据处理 | 扩展作者在自己的包中登记输入、计算和输出。工作台读取表单及绘图声明，Agent 从同一登记项取得工具。 | 复杂对象目前可能需要手填 JSON。一个工具能够被发现，并不能证明实验者容易上手。 |
| 把新的器件模型放进光路 | 作者为包中的计算声明 `Study.element_law`。安装后，手工画布和 Agent 从同一元件目录取得参数、模型及端口。使用者可以把同一模型的多份实例放在不同工程，分别调参。 | 已有两种交接约定，分别支持独立 T/S 近轴传递与单色被动多端口散射。 |
| 引入现有求解器无法表达的状态 | 为新状态定义坐标、归一化、可观测量和传播定律，并用独立结果验证与已有求解器的交接。 | 例如任意二维复振幅经过硬边孔径后出现的衍射，单凭两个光束半径或各端口的总功率无法重建。 |

Agent 的公共说明负责工程版本、实验依据和任务决策。实验的拓扑、参数口径和求解范围由相应的模型与求解器声明。近轴计算返回的 `intensity_model` 告诉读图者能从哪些量重建截面。理想高斯模型支持绘制归一化强度。等效 M² 模型只发布宽度时，图中两条标尺分别表示切向和弧矢尺寸。具有相同二阶矩的光斑可以有不同的像素分布。[光束宽度定义与二阶矩](https://laserbeamsize.readthedocs.io/en/latest/01-Definitions.html)

### 怎样从实验目的找到模型

如果起点是手里的工程，点击光路图左上角“使用已存工程 #… 的数据”。选中完整光路或其中已发布的量（例如元件长度、波长或某个端口的功率），工作台就会查找能接收它的计算。单程、支路和端口网络共用这一入口。正在编辑草稿时，链接仍指向标签上写出的已存版本。研究者可保留草稿做基线比较，也可以先保存新版本，再引用修改后的参数。

打开“分析记录 → 运行独立计算”，可以输入物理量、计算方法、标识符或提供方。目录逐页显示结果，选择一个方法后才读取它的完整参数。修改搜索词或翻页可以保留正在编辑的输入。从工程中的物理量进入时，候选方法还必须有兼容的物理量、形状与单位约定。研究者仍需核对波长、参考面和具体工况。旧工程包可以单独查看原计算结果。

Agent 和手工界面使用同一份本地目录。每轮任务开始时加载八项用于查找能力、读取工程和证据、开始试算以及结束任务的工具。Agent 可以用 `search_capabilities` 查当前安装的工程操作或科学方法，匹配的方法进入接下来可调用的工具集合。已知名称时可用 `inspect_tool` 直接取得说明和完整参数。对于参数化器件，说明还包括实际可用的版本及初始参数。近期取出的工具最多保留二十项，可以再次按名称调出。每个案例任务独立维护这个集合，安装的全部方法仍可随时检索。按需加载工具的设计也见 [Anthropic 的工具检索研究](https://www.anthropic.com/research/advanced-tool-use)。

索引使用方法名称、标题、供应方、适用条件、输入字段、输出指标及声明的物理量。扩展作者可以在 `Study.keywords` 提供术语、别名及其他语言的对应说法。按词检索支持大小写及全角归一化、中文相邻字组合和精确标识优先。它能在离线环境工作。缺少词汇对应时，搜索可能漏掉适用方法，可以换词或分页浏览。搜索排名不能作为两个物理模型等价的依据。

脚本可以向 `POST /api/cases/{id}/capabilities/search` 提交 `query`、`kind`、`limit` 和 `offset`。结果提供方法名、总数和下一页位置。`GET /api/cases/{id}/studies/catalog/{name}` 返回一个方法的完整定义，原全目录接口继续支持需要一次导出所有定义的客户端。模型 API 的原生工具接口接收本轮所选工具各自的 JSON Schema。

### 物理器件与光路元素

实验者可以直接编辑参数、提供自定义矩阵，或把一组光学面存进元件库。实验室若已有随波长或设置变化的器件模型，可以独立安装它。作者在 `beamweft.studies.v1` 包入口登记计算，并声明其返回值如何参加传播。工程编辑器和 Agent 共用这份说明，主程序无需按型号分支。所有参数的单位、轴向、适用范围及版本都由作者声明。安装示例的命令为 `backend\.venv\Scripts\python.exe -m pip install ./examples/device-extension`，在项目根目录运行，随后重启后端。[示例包入口](../examples/device-extension/pyproject.toml) · [模型和字段](../examples/device-extension/laboratory_optics.py)

| 约定 | 求解器接收什么 | 用户可以从结果知道什么 |
|---|---|---|
| `ray_matrix` | 工作台注入所在光路的真空波长（nm）和可选的入口到出口距离（mm）。作者返回实数 ABCD 系数，作用于光线高度（mm）与折合倾角 nθ，T/S 可各自指定，两平面各要求 AD−BC=1。驻波腔按互易传递计算返程。 | 入口与出口的一阶光线及束参量。对于只给出整体传递矩阵的有限长度器件，图在两个参考面之间断开。若研究内部束腰，须提供具有内部传播信息的模型。 |
| `scattering` | 端口标识与顺序由模型固定。作者返回功率归一化的复矩阵，每行对应一个出射模式，每列一个入射模式，复数用实部和虚部表示。工作台按实际波长重算并检查被动性。 | 在声明的端口基底和相干条件下可以读出各端口功率。用 H/V 表示偏振时，应注明两侧采用的坐标和公共相位。几何光斑与端口模式之间的投影需要单独的空间重叠依据。[Jones 矩阵的基底和旋转](https://pypolar.readthedocs.io/en/latest/04-Jones-Matrices.html) |

工程保存模型来源、版本、具体参数和计算所用的数值传递矩阵。接收者能查看工程包中的历史读数。如果环境里缺少那个版本，新算请求会指出所需实现。无法求解的独立端口组保留自己的诊断，其他有充分输入的端口组继续计算。顺序光路中的元件输入彼此依赖，中间传递未知时不能据此推算下游。改变模型假设时，扩展作者须发布新的计算版本。

工程的 `assemblies` 是实物清单。每条记录有独立标识、名称、所属光路及有序的 `element_uids`。一件实物可以跨越多个连续传播元素，包含内部空气；未列入组合的元素各自独立。同一个库存编号可以供给多个安装位置。画布平移、对象浏览、库存计数、库存替换和模型库插入都使用这些边界。光学计算继续逐个传播元素，组装和解除操作本身不会改变求解结果。沿轴移动需要使用相邻的自由间距。关于如何界定共同运动的一组光学面，可参阅 [Ansys 的镜组整体运动示例](https://optics.ansys.com/hc/en-us/articles/43071115642259-How-can-I-pivot-a-lens-group-around-any-points-in-space)。

新客户端用空数组声明所有元件独立。缺少该字段的旧工程从冻结的分段标识恢复边界，其余沿用旧版相邻晶体规则并标记 `legacy_inferred`。旧客户端编辑已有工程且省略该字段时，服务端沿用所编辑版本的边界。若布局与已有成员关系冲突，返回校验反馈。工程版本和试算均保存实际采用的清单。模型库跨工程放置时，只复制所选范围中完整的实物；每次放置都会为实物及其成员分配新的标识。

## 增加一种可供实验者和 Agent 使用的计算

v1 接口适合输入明确、结果可复算的确定性求解器。扩展作者定义一个继承 `app.study_api.StrictInput` 的输入模型，编写接收该模型并返回 JSON 对象的函数，再导出一个 `Study`。字段标题应包含物理量和单位。选项、默认值和合法区间由输入模型声明。求解器作者负责适用条件与物理验证。

把定义登记在扩展包自己的 `pyproject.toml` 中。安装到后端的 Python 环境并重启服务后，手工界面会读取字段生成表单，Agent 获得相同的工具名、参数模式和校验，脚本可以调用同一 HTTP 接口。下例对应仓库里的 [可独立安装的示例包](../examples/study-extension/pyproject.toml)。发现机制使用 Python 的包元数据。[PyPA 插件发现说明](https://packaging.python.org/en/latest/guides/creating-and-discovering-plugins/)

```toml
[project.entry-points."beamweft.studies.v1"]
linear_analyzer_power = "bench_polarimetry:analyzer"
```

新扩展使用入口组 `beamweft.studies.v1`。早期安装的扩展仍可加载。若两个包占用同名方法，或两个组为同名方法指定不同的导入路径，目录会报告名称冲突。存档中的第三方提供方标识取自发行包名称和版本，内置计算使用 `BeamWeft`。

`Study` 包含稳定名称、面向用户的标题、计算版本、适用说明、输入类与求解函数。输出可以提供具名指标、表格和曲线。每个指标用点分字段路径定位值，例如 `solutions.0.lambda3_nm`。表格声明来源数组及列，曲线声明横纵轴标题、数据路径与绘制方式。例如 `planes.tangential.samples.*.z_mm` 会依次读取每个采样点的坐标。界面同时保留完整输出。适合校验格式的条件写进输入模型，涉及模型成立与否的条件在求解函数中检查。[完整计算示例](../examples/study-extension/bench_polarimetry.py)

脚本可用 `GET /api/cases/{id}/studies/catalog` 发现可用计算，将能力声明中的 `provider`、`version` 和自己的 `inputs` 提交到 `POST /api/cases/{id}/studies/run/{name}`。计算使用案例编辑权限。结果中的 `study_record.id` 可用于回读 `GET /api/cases/{id}/studies/runs/{run_id}`。读历史使用案例查看权限。相同输入和实现版本复用已存记录，算法或物理假设变化时作者应更新版本。

工程包携带运算时的输入、结果、来源版本与展示定义。在另一台电脑上，历史记录可直接打开。重新计算需要相应的已安装实现。插件属于本机安装的软件，案例附件只作为数据。插件重名或载入失败会在能力列表中说明原因，其余能力仍然可用。需要改动实物库存、提交工程版本、绑定项目状态或触发外部任务的操作继续使用各自的权限和事务契约。

### 引用一次已存计算

实验者在“分析记录 → 运行独立计算”里选择一个计算方法。只要本案例已有兼容的结果，对应输入就可以切换来源。选定记录后照常运行。新记录保存实际输入、上游记录号和输出字段。点击“输入来源”可回看上游条件。引用固定在当时的版本。Agent 的 `run_connected_study` 和脚本共用相同的解析与校验。

扩展作者在 `Study.input_ports` 登记输入字段，在 `output_ports` 登记输出路径。双方声明同一物理量标识及数据形状。标量和数列还需声明单位与换算到约定单位的正比例因子，例如光功率 `optics.power` 的约定单位是 W。仿射单位、坐标变换和插值需要专门的转换模型。正比例单位转换不适用于这些情况。光束状态的标识包括坐标约定及版本。例子中的双平面状态要求空气参考面重合、前进方向及 T/S 轴一致，复制两轴复 q、真空波长和等效 M²。

多个状态依赖同一份坐标或采集条件说明时，接收方法可声明 `Study.registration_inputs={"reference":"registration_basis","observed":"registration_basis"}`。`registration_basis` 为该方法中由实验者填写的文本输入。一项说明可以应用于两个来源，每条引用分别保存采用的文本以及文本来自哪个输入。为个别来源填写 `registration` 可以覆盖共用说明。换来源复算时，实验者重新确认两份数据如何对应，之前单独登记过的依据也会单列。

实验决定输出行数时，可以在 `Study.row_outputs` 中按表声明物理量。例如下面的扩展对每个采集通道提供峰峰值。运行后，工作台和 Agent 都可以从那次计算里选择某个通道的值，交给接受同一物理量的方法。

```python
from app.study_api import Port, RowOutputs

row_outputs = {
    "readings": RowOutputs(
        columns={"vpp": Port(quantity="electrical.peak-to-peak-voltage", label="峰峰值", unit="V", scale=1)},
        coordinates={"channel": "通道"},
    )
}
```

将上述字典作为 `Study(..., row_outputs=row_outputs)` 的参数。提供者返回的 `readings` 是一组带 `channel` 和 `vpp` 的记录。选择结果时，界面显示通道和行号，引用保存为运行编号及该次输出的路径（例如 `readings.1.vpp`）。下一次运行可以换名称、顺序和行数。已有记录始终指向原值。缺失或形状不符的单元格不会成为可用输入。默认只发布已完成计算的输出。如果求解器能够保证部分完成时返回的每一行都已独立求解，可在该表声明 `available_on_partial=True`。升级扩展版本后，旧记录仍依照当时保存的接口读取。

对于可以独立计算的固定输出，方法可声明 `output_requirements={"voltage": ("counts", "volts_per_count")}`。这里的键对应一个输出端口，元组中的名称是经过校验的输入字段。需要支持缺资料运行的字段应允许为空。缺少换算系数时，求解器省略 `voltage` 或返回空值。宿主在记录中列出缺少的字段及其含义，其他有依据的结果仍可在下一次计算中引用。数值零是已知值。

如果字段齐全，但测量质量或模型适用范围不足，求解器可以返回 `output_limits={"voltage": "仪器在该区间已饱和。"}`，并保留有助于检查的估计值。宿主将其标为 `limited`，只发布满足声明且数值形式正确的输出。每项判断、计算版本与结果一起归档。求解器给出缺少依据的数值或遗漏应有的结果时，工作台报告方法名称和版本，该次求解不生成记录。

同一张结果表中，各行也可能有不同的适用范围。可在 `RowOutputs` 中声明布尔字段匹配条件，例如 `where={"extrapolated": False}`。插值和外推都能显示在原表中，只有标记为区间内的行能用于自动连接。缺少标记的行留在原表供复核。

工程版本也可以提供物理量。用 `GET /api/cases/{id}/studies/project-outputs?revision_id=…` 或 Agent 的 `read_project_outputs` 发现该版可引用的量。把返回的键原样放入 `{"revision_id": 12, "port": "…"}`，就能替换任意一个兼容的手填输入。当前来源包括路径波长、元件长度、单程出射功率和已归因的体吸收功率。后两项还携带对应支路、波长、能量参数和上游待补信息。工程只有相对功率时也可以保存，绝对瓦数会等到具备依据时再提供。

工程与独立求解器都通过 `PublishedPort` 发布每个值可无损使用的形状 `connects_as`。一个数可以给区间输入提供相同的上下限。反向传递需要上下限严格相等。两个样本即使取值相同也仍是数列。接收端根据冻结值再次检查形状、物理含义和单位，随后才做换算。单值继承上游给定的精度与假设，仪器不确定度需要另行建模。扩展作者只需声明原生形状。项目不用为不同的接收器复制结果。

### 用新来源复算既有分析

在一条已存计算下展开“计算依赖与换来源复算”，可以查看它实际引用的上游步骤和工程版本。选择另一个已存工程，或用另一笔已存计算替换上游结果，工作台会先列出受影响的步骤。执行后，每一步仍使用原来记录的求解器和版本。无关分支沿用旧结果，原件列和手填条件保留在原有输入位置。带有参考系或跨工况说明的输入会展示原说明，供实验者针对这次组合重新核对。出现中断时，成功的独立步骤已有各自的记录号，可用于恢复。原结果和新结果可以按指标对照；曲线使用各自归档的横坐标。这个交互借鉴了从已保存的分析历史恢复工作流的做法。[Galaxy 的历史工作流](https://galaxyproject.org/learn/advanced-workflow/extract/)

手工操作和 Agent 的 `replay_study` 都使用 `workbench/study_replay.py`。脚本可向 `POST /api/cases/{id}/studies/replay` 提交 `{"run_id": 40}` 查阅依赖，在同一请求中加入 `source_id` 与 `replacement_id` 查看预览，设置 `execute: true` 后保存新计算。涉及工况的说明在 `registrations` 中按原计算编号及输入字段给出。检查或重试使用同一组固定的记录号。

扩展若允许跨运行引用表中某一行，可在 `RowOutputs.identity_fields` 声明稳定的物理坐标，例如 `("component", "port")`。输入最初指向已存记录中的行，复算时会用这些字段在前后两份记录中寻找唯一对应项。缺失、重复或已失去物理有效性的项会给出原因。作者可以只提供行的显示名称，用户仍可在该次冻结记录内正常引用。

### 当前组合能力的边界

在单向模型中，已知入射场到某个定点的传播只需要到该面为止的处方。OpticStudio 的物理光学传播同样指定起止面。谐振腔本征模则满足往返后的自洽条件，未知的后镜可能改变上游的腔模。这两类问题决定了 BeamWeft 如何界定局部计算的有效范围。[Ansys 的起止面与物理光学传播示例](https://optics.ansys.com/hc/en-us/articles/42661948624019-How-to-model-laser-beam-propagation-in-OpticStudio-Part-3-Using-Physical-Optics-Propagation-to-model-Gaussian-beams) · [reZonator 的谐振腔计算说明](https://rezonator.orion-project.org/help/matrix_optics.html)

完整工程可以发布具名光束从自身源面到某个观察面的顺序处方。工作台预览和 Agent 连接计算共用这一投影。它保留支路波长下的元件顺序、折射率来源、入口孔径，以及输出面在原工程中的位置。片段内的坐标从自身光源起算。版本比较分别核对实际输入、工程坐标和参数归属，所以补齐无关下游元件后，可以看出旧计算仍使用了相同的局部模型。改变定位方式或将折射率改由另一处提供时，数值即使恰好相等，记录也会指出两者的区别。

工程同时支持顺序光路与端口连接图。主路与入射支路描述近轴传播、介质段、光斑和腔模。可选的 `network` 描述器件的具名端口、双向连接和外部入射。独立端口工程只需在 `system` 给出波长和空的单程元件列表。顺序模型也可将某一参考面上的精确出射功率送入网络；这一接口止于前向功率，回波仍在网络的驱动端口读出。上游提供范围或波长不符合时，关联子网列出待补输入。每条顺序路径可驱动一次，分流由网络中的物理元件承担。

端口模型以功率归一化复振幅描述同一偏振和横模。每个器件给出 `b = S a`，矩阵行代表出射、列代表入射。每条双向连接给出含衰减与光程相位的传递系数。对每个相干组分别求解 `(I − P S) a = d`，再将各组在探测端口的功率相加。自定义矩阵的最大奇异值应不大于 1（数值容差 10⁻¹²），给出标定波长后会复核其适用性。开口采用匹配端接。每个连通子网独立检查稳态方程的一范数条件数和外部功率收支，其余子网可在局部信息不足时给出结果。闭环内部的双向循环功率与外部出射功率分别报告。[Finesse 模型图](https://finesse.ifosim.org/docs/latest/getting_started/model_graph.html) · [Ansys 被动散射矩阵说明](https://optics.ansys.com/hc/en-us/articles/360059772393-S-parameter-passive-workflow-guide)

图面排布坐标仅用于显示。连接长度、折射率、附加相位、散射矩阵和光源相干关系决定计算结果。已存端口出射可通过 `read_project_outputs` 连接后续方法，引用同时保留版本、元件与端口。独立脚本和 Agent 也可用同一网络契约调用 `solve_port_network`。目前模型假设端口空间模式完全匹配。自由空间的倾斜、偏振旋转、部分相干与散射角分布，以及回波对上游激光器的影响，仍需相应的传播和反馈模型。

顺序路径保留为简单实验的编辑方式。OpticStudio 的混合模式可以在已知顺序路径的局部使用非顺序追迹。BeamWeft 当前的顺序光路与端口网络组合保留了这一层次区别，但端口连接由实验者明确给出，物体几何还不能自动发现新的光路。[Ansys 混合顺序与非顺序模型](https://optics.ansys.com/hc/en-us/articles/42661747249043-How-to-model-a-mixed-sequential-non-sequential-system)

检验新能力时可以改变一项原本被当作前提的条件。去掉谐振腔，检查单程传播和元件操作；去掉整个光路，检查原件和计算插件能否独立组成分析；撤掉已知的吸收系数，检查表现是否退回有依据的量。前两项检验重用，最后一项检验科学边界。界面、脚本和 Agent 均应能回到同一版来源。

```json
{
  "version": "2", "provider": "bench-polarimetry-example 0.1.0",
  "inputs": {"angle_deg": 45},
  "connections": {"incident_w": {"run_id": 1, "port": "output_w"}}
}
```

这个请求提交给偏振扩展的运行接口。记录号由实际案例决定。接收者使用上游冻结的能力声明和数值，卸载来源插件后仍然可以引用已有结果。首次加入输出契约时要提升计算版本，旧记录继续按原声明读取。在传递功率时，用户仍需核对波长、偏振态、参考位置和本次工况是否符合接收模型；标量本身不能证明这些条件。共面近轴光束的物理约定见 [reZonator 文档](https://rezonator.orion-project.org/help/gauss.html)。

---

### 把原件列作为数列输入

数列端口可以声明额外输入单位及其换算到约定单位的比例。通过同一个运行入口提交 `connections`，每个字段可引用先前运行的输出，也可引用案例原件的具体列。文件引用包含 `inspect_measurement_table` 返回的明确选区（工作表、分隔符、小数标记、行区间与横轴条件）、源文件 SHA-256、从 1 开始的列号和数据单位。若有线性校准，保存增益、偏移及依据，并在单位换算前应用。已注册的第三方计算也能使用这些输入。

同一原件、行区间及横轴条件的多个输入在一次遍历中读取。横轴过滤保留采集次序，反向扫描和重复位置各自保留。同组任一所用列缺失时，默认反馈原始行列；只有明确选择排除时才一起跳过该行。未参与计算的预览纵轴不决定行的去留。求解器可以用 `paired_inputs` 声明需要逐点配对的输入字段，混用不同文件、计算结果或手录数据时，文件引用需说明测点如何对应。记录中冻结解析后的数组、每个来源的纳入与排除行号和原件校验值。原件绑定不使用图表抽样数据。

若结果表的某一行来自输入序列中的特定测点，方法可声明 `table_input_rows={"radius_mm": "input_index"}`。该行的 `input_index` 是解析后的半径序列中从 1 开始的序号。来源回执中的 `row_numbers` 将该序号映射到选择的工作表或文本记录，即使原表带标题、缺行或被筛选，实验者仍能回查准确的原始记录。手填序列保留输入序号。多个输入来自不同原件时，分别使用各自的来源回执。

普通字符串序列（例如样本编号）也可从原表取列。研究目录在 `text_column_inputs` 中公布从输入模型读取的标签与长度限制。文本沿用 `connections` 的选区、列号和文件校验值，保留原字串。物理数列另外登记单位与校准。在同一选区配对的列共用实际行号和缺失行处理。跨原件配对时保留对应依据；手填标签仍按照输入顺序对应读数。

Agent 用 `attachment_id` 搜索时，目录对候选表格列出 `table_column_inputs`，标明可从列填入的数值或文本字段。能否分析这份数据，仍取决于实际的列、单位和选区。查询显式指定 `original_files=true` 时只查能直接读取整份原件的方法。

需要提供高分辨率数值平面的研究可以声明 `Study.native_grid` 并在计算回执中存入 `native_grid_sha256`。原生回调从已保存的全部参数和已校验原件产生毫米坐标边界、单元积分、信号单位。指纹涵盖形状、规范化为小端 float64 的两个坐标轴和所有单元，以及单位。下载、原生视区和 Agent 复核使用同一校验。视区按单元面积聚合密度，共用完整网格的色阶，外界区域单独标示无数据。结果若声明 `RasterView.native_density`，前端可以把这幅图与原生密度关联。其他栅格可独立展示相位或像素读数。工程包保留输入、方法版本、原件与已保存的结果，单独导出的 NPZ 可直接在外部程序打开。

### 跨截面传递光束与光场

在介质截面交接近轴光束时，工程记录真空波长和该截面所在侧的折射率。用户看到当地的曲率半径 R 和物理指向角 θ。传播矩阵内部使用位置与 nθ，复光束参数按 q/n 传播。均匀介质中实际传播 d 对应矩阵的 B = d/n。这样在垂轴平界面上，即使两侧的物理指向角和曲率半径不同，横向束心和宽度也保持连续。已知部分轴向信息时，历史记录仍可保存未解条件。共轴近轴介质模型的边界与相关矩阵推导见 [Massey 与 Siegman 的高斯光束界面研究](https://opg.optica.org/ao/abstract.cfm?uri=ao-8-5-975)。

有限孔径会改变出射场。相干传播 v2 归档起始复高斯包络及已求值的传播段、孔径和二次相位面。接收端可以按新网格重建横向相位，在每次计算中重新评估采样误差。模型假设单色、相干、标量、近轴，在展开的 T/S 坐标上对齐；各段省略的公共载波相位不能用来确定独立光源间的绝对相位。本项目用圆孔通过率解析解及独立径向积分检验这条链路。关于菲涅耳传播采样误差的研究见 [Voelz 与 Roggemann](https://opg.optica.org/ao/abstract.cfm?uri=ao-48-32-6132)。

### 计算版本与引用读取

计算方法升级后可以通过 `Study.accepts_inputs_from` 明确接受同名历史方法的输入。每项声明使用精确的提供者标识和方法版本。声明表示作者已核对旧字段的物理含义、单位与参考面。工作台和 Agent 在同一工程中传入 `reuse_inputs_from`。后端重新读取原输入与冻结引用，校验新模型解析出的每个旧字段，随后将新结果和来源 `input_origin` 一同归档。未声明兼容、原件校验失败或输入值发生漂移时，用户可以查看旧结果和失败原因。

每次归档的研究计算都保存 `solver_receipt`，其中包括方法版本、实际入口与输入输出契约的指纹、BeamWeft 构建、数值运行环境，以及输入中使用的器件模型。读取历史结果时，`installed_solver_receipt` 描述本机当前能找到的同名方法。早期工程缺失的环境信息保持未知。版本号相同的两个实现可以产生不同结果，使用旧输入发起计算时会按当前实现核对。调用返回的 `execution` 表明这次请求实际计算了结果（`computed`），或取回了已有记录（`reused`）。参数搜索中的每个成功运行都关联自己的环境指纹。

全分辨率下载另行校验坐标、全部单元值和单位。原方法或明确接受其输入的后继版本生成相同网格时，导出 NPZ 的 `provenance_json` 同时记录原计算环境和本次复核环境。若后继版本引入了额外的默认输入，`verification_inputs` 给出实际用于复核的完整参数。单独保存该 NPZ 后，可直接在其他数值软件中读取网格。

读取单一已发布结果可用 `GET /api/cases/{id}/studies/runs/{run_id}/output?port=…`。接口按冻结记录校验已发布的物理量和数据形状，可在原扩展已卸载时使用。含大型栅格的计算只向浏览器发送所选结果；完整记录仍可独立读取。

## 维护边界

- **物理与算法** 放在 [physics](../backend/app/physics/) 或现有的科学计算实现。修改模型时保留单位、精度、求解条件和对应验证。结果回执中的应用源码摘要会随源码变化，不能以强制重用缓存来掩盖差异。
- **工作台** 负责光路、元件、整机、测量、分析与工程版本。科学输入留在 [workbench/contracts.py](../backend/app/workbench/contracts.py)，应答与工具参数放在 [agent/contracts.py](../backend/app/agent/contracts.py)。
- **内置助手与外部助手** 共享工具执行和工程计算。实时 MCP 另有操作白名单、版本检查和显式保存规则。试算可以创建独立方案，详情见 [MCP](MCP.md)。
- **实验资料** 由 [knowledge](../backend/app/knowledge/)、[inventory](../backend/app/inventory/) 和 [literature](../backend/app/literature/) 提供。报告使用 [已保存工程的上下文](../backend/app/workbench/report_context.py)。
- **服务端管理** 由 [管理与用量](../backend/app/api/admin.py)、[协作](../backend/app/api/collaboration.py)、[提示词与工作流版本](../backend/app/api/versioning.py) 和 [检索评测](../backend/app/api/evals.py) 提供。工程本身的版本在工作台管理。
- **验证** 先读 [测试地图](../backend/tests/README.md)。真实模型接入另见 [模型配置](MODEL_API.md)，发生中断时按 [任务恢复](AGENT_FAILURES.md) 检查记录。

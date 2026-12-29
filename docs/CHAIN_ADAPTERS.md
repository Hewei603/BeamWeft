# 全链路的物理量适配接口

所有入口都是普通Study，DAG与手工界面共用schema、端口、冻结输入和run回执。没有加入特定波长或某条演示光路的分支。

## 泵浦预算 → 工作点

`pump_budget_operating_points`的`budget`输入采用`laser.pump-budget-sample.v1`状态。工程现在发布：

`v1/<path_uid>/<scope>/<element_uid>/pump_budget`

该状态在同一冻结段内携带外侧入射功率区间、实际体吸收功率、按该段登记体吸收定律得到的局部吸收份额、波长、实体长度和工程版本。局部吸收包括入面保留率；净损耗或出面损耗不会被误认成体吸收。另发布同一段`incoming`功率端口，原`outgoing`和`bulk_absorption`保持可用。

```json
{
  "inputs": {
    "relative_factors": [0.5, 1, 1.5],
    "scan_basis": "在该扫描范围内采用同一吸收率与横向热源形状的明确假设"
  },
  "connections": {
    "budget": {
      "revision_id": 1,
      "port": "v1/pump/host/rod/pump_budget",
      "registration": "同一增益棒外侧入面"
    }
  }
}
```

单值预算直接取名义功率；区间预算必须提供区间内`nominal_power_w`和`nominal_basis`，不自动取中点。预算尚无绝对标定时也可明确提供名义值及依据，输出保留上游缺失项。无法确定体吸收份额时拒绝计算。

可选`beam`是介质内光束状态（`optics.paraxial-beam.ts-medium.v3`），同时要求`beam_registration`说明取样面、晶体热源及轴向近似。默认`beam_radius_model="strict_gaussian"`只接受已知圆对称Gaussian 1/e²宽度；M²等效或二阶矩宽度需要显式选择`calibrated_gaussian_equivalent`，并填写`equivalent_radius_basis`，其模型近似进入输出记录。椭圆或未知宽度不会被自动平均为圆斑。

输出端口：

| 字段 | 物理量/用途 |
| --- | --- |
| `pump` | `laser.pump-operating-points.v1`完整状态，包含版本、增益段身份、工作点和假设 |
| `pump_power_w` | 单值`optics.power`，条件波长为`pump_nm`；接四能级CW/调Q研究 |
| `pump_powers_w` | `optics.power`数列，接光热扫描 |
| `pump_nm` | 真空波长 |
| `absorption_fraction` | 入射泵浦体吸收份额，接上述研究同名字段 |
| `pump_radius_mm` | 有证据/显式等效校准时才发布Gaussian泵热源半径 |

泵浦半径不等于激光增益模面积，适配器不会把它写入动力学`area_mm2`。

## 泵浦状态 + 实际腔几何 → 光热计算

`scan_bound_thermal_cavity`：

```json
{
  "inputs": {
    "gain_uid": "rod",
    "conditions": {"operation": "active_q"},
    "fallback_pump_radius_mm": 0.3,
    "fallback_radius_basis": "仅在泵浦状态没有光斑证据时使用的明确工况假设"
  },
  "connections": {
    "layout": {"revision_id": 1, "port": "v1/layout", "registration": "同一冻结谐振腔"},
    "pump": {"run_id": 2, "port": "pump", "registration": "同一增益晶体、泵浦入口和版本"}
  }
}
```

有泵浦半径证据时省略fallback两项。`conditions`沿用已保存腔研究的工况约束，但不能再填写`pump_powers_w`、`pump_nm`、`absorption_fraction`或`pump_radius_mm`，避免旧手抄值覆盖上游。适配器检查主腔增益段身份与长度，之后调用既有`scan_saved_thermal_cavity`解析和计算。来源版本冲突遵循既有显式跨工况引用规则并进入假设记录；DAG应绑定同一当前工程修订。

结果保留原光热输出、`resolved_geometry`，新增`resolved_conditions`和`pump_source`。原求解器未修改。

## 指定通道波形 → 实际接收面

`waveform_receiver_readout`输入：`waveform`、唯一`channel_uid`、`wavelength_nm`、`registration`；通常再连接`layout=v1/layout`并填写`plane_uid`与`path_uid`。同波长不同偏振或空间通道不自动相加，路径波长必须相符。

`transfer`有两个选择：

- `at_receiver`：输入波形已经位于接收面，读取该面，不再次扣除光路损耗。
- `passive_path`：输入波形在所选路径源面，显式应用该路径实际登记预算到观察面的无源保留率。它读取各自入射支路的预算，不借用主路其他波长的保留率。预算未知或仍为区间时拒绝给出确定读数；登记为1的理想保留率和0吸收均有效。

实际平面位置、取样侧、深度与路径来自冻结工程，而不是自由文本重命名。未连接工程的独立读数必须给出`receiver_label`；不能借独立标签宣称传播完成。

输出`time_ns`、`power_w`、`energy_j`、`peak_power_w`、`window_mean_power_w`、接收位置、保留率及移出支路的能量。只有`full_period_ns`与完整输入窗口相符时，才发布`average_power_w`周期平均端口。被移出的光能不自动算作沉积热。默认不发布下游波形。显式开启 `publish_waveform` 时，只传递所选通道。就地读取保留输入相位，无源功率预算没有相位信息，转移到接收面后清空相位。

接收峰值功率描述波形最大值。端口以 `power_basis=peak` 标记，经过光纤耦合等瞬时计算后仍是峰值工况。连续波形、连续波激光及主动调 Q 模型的稳态功率输入拒绝这种连接。请重新核对旧工程中使用接收峰值的工况和已保存的历史结果，尤其是经过光纤耦合再用作泵浦的链路。

## 几何厚度连接

`crystal_directional_conversion.length_mm`新增`geometry.length`输入端口，可从`v1/<path_uid>/element/<uid>/length`绑定实际晶体厚度；重新运行图时随工程修订改变。方向、材料和横截面仍须满足该研究原有物理契约。

验证见`backend/tests/test_chain_adapters.py`：区间/名义处理、入口体吸收与出口损耗区别、0吸收、光斑依据/等效校准、增益段身份与重复输入拒绝、实际观察面、独立通道、不同波长拒绝、无源预算和普通API保存记录连接。

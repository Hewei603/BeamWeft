# 单程非线性与脉冲级联

工作台研究目录和 Agent 共享以下确定性研究：

| 研究 | 输入与输出 |
| --- | --- |
| `single_pass_shg` | 单一基频模式与可选倍频种子；输出耗尽后的两波功率、吸收、净生成与净效率。 |
| `single_pass_sfg` | 两个独立输入模式及可选和频种子；可表示同频不同偏振的 Type-II 倍频，输入功率分别填写。 |
| `single_pass_raman` | 显式泵浦、Stokes种子、拉曼位移和该工况增益；分别输出吸收和声子热。 |
| `nonlinear_waveform_cascade` | 沿原始时间网格逐时刻传播多个晶体，传递各通道实际剩余功率与慢变相位，积分每级能量。 |
| `lookup_nonlinear_crystal` | 下拉选择有出处的KTP、Ba(NO₃)₂、KGW工况参考；缺失条件保持未知。 |

功率是晶体内部端面的W数值。长度用mm、有效面积用mm²、功率吸收系数用mm⁻¹。输入介质折射率必须对应实际偏振、切向、温度和波长。材料名称不会自动补齐数据。`valid_temperature_c`、`valid_wavelength_nm`是所填参数来源的有效范围，不能把材料透明范围当作系数准确性范围。QPM倒格矢按 `Δk=k_out−Σk_in−K` 定义，d_eff必须包含其傅里叶因子。

SHG采用 `d=χ²/2` 约定，功率复振幅 `|a|²=P`。耦合常数平方为 `2ω²d_eff²/(ε0 c³ nω² n2ω A)`；两独立模式SFG使用输出角频率ω₃，三个方程系数按ω₁/ω₃、ω₂/ω₃分配，满足Manley–Rowe光子关系。种子相位会改变能流方向，可能产生反转换。Raman按 `dPs/dz=gR Pp Ps/A`、`dPp/dz=−(νp/νs)gR Pp Ps/A` 加入各波吸收；差频声子能量单独累积。

“末端目标频率份额”包含传入种子；`conversion_efficiency`保留为此份额的兼容字段。真正的净生成是 `P目标出射+P目标吸收−P种子入射`；`net_conversion_efficiency`以可转换输入功率为分母，可为负，分母为零时为null。零耦合但有种子不代表已经发生转换。

三个单程研究发布`total_heat_w=absorbed_power_w+phonon_heat_w`，其端口类型为`thermal.deposited-power`，可直接连接接收已沉积热功率的热光研究。级联记录各级与总`total_heat_j`，这是输入时间窗口的热能；波形不包含重复率时不擅自换算平均热功率。

每次传播都进行第二次积分：容差缩小10倍、最大轴向步长减半，同时核查复振幅、功率、吸收与能量残差。达到求值上限或不能收敛时返回错误，不发布“完成”效率。级联的收敛声明只针对轴向积分；上游连续时间采样的独立收敛不由这里保证，输出明确记录这一点。

这些研究采用共线、窄带、固定横向有效面积和恒定材料参数。未传播衍射、横向走离、群延迟或热反馈。脉冲级联要求填写准连续依据：包络变化远慢于群速度走离和材料响应。不能用于飞秒非线性或瞬态声子动力学。Raman只包含单阶受激Stokes，没有自发噪声；零种子给出零受激Stokes，不自动添加虚构种子。多个Raman级可以显式串联，每级种子仍须有依据。

## 从调Q研究继续

`active_q_switch`输出端口`power_waveform`与级联的输入`waveform`都采用 `laser.power-waveform` 状态。选择已有研究记录即可连接，无须重抄数据。连接注明时间、模式和晶体入口如何对应：

```json
{
  "connections": {
    "waveform": {
      "run_id": 123,
      "port": "power_waveform",
      "registration": "上游输出直接进入晶体，保留时间和fundamental通道，无额外延迟与损耗。"
    }
  }
}
```

状态包含 `time_ns` 与 `channels=[{uid,wavelength_nm,power_w,phase_rad?}]`；每个通道共享同一时间网格，允许负时间。级联`stages`逐项给出`model`（process为shg/sfg/raman及其材料几何参数）和`ports`。SHG端口顺序为基频/倍频，SFG为第一/第二/和频，Raman为泵浦/Stokes。最后一个不存在的输出通道以零种子创建；其余输入必须存在。每级结果保留未参与通道，再传递真实剩余功率和相位。缺失相位取零会单独记录为假设。

不得把调Q平均功率直接接入连续非线性功率公式。相同平均功率下，脉冲的 `∫P(t)²dt` 与 `Pavg²×周期` 不相等。现有测试验证Gaussian样本的这一差异，也验证真实调Q记录经数据库端口连接后保持全部原始时间点。

## 参数来源与验证

- [MIT 6.453 Lecture 20](https://ocw.mit.edu/courses/6-453-quantum-optical-communication-fall-2016/9ce9bc2348c03d846497f16999109059_MIT6_453F16_Lect20_Notes.pdf)：经典三波耦合与Manley–Rowe关系。
- [RP Photonics Raman Gain](https://www.rp-photonics.com/raman_gain.html)：受激Stokes、泵浦耗尽与声子热方程。
- [EKSMA KTP-402](https://www.eksmaoptics.com/v/ktp-402/808)：1064 nm Type-II切角、张量投影及走离条件。工具明确区分张量值、投影公式与符号假设，不把d₃₃当作所有切向的有效系数。
- [Optogama Raman白皮书](https://4lasers.com/storage/app/media/ItemGroups/KGW/Raman%20Crystals%20White%20Papaer%20Optogama%204Lasers_(2025).pdf)：Ba(NO₃)₂的532 nm稳态工况与KGW的分支/偏振/瞬态参考。KGW表中的瞬态增益不能直接充当准连续模型的稳态增益。未给出的温度范围与测量偏振不会自动补成事实。

`backend/tests/test_nonlinear_power.py`覆盖耗尽SHG的tanh解析解、弱转换sinc²与平方律、SFG独立光子账本、两模退简并因子、Raman logistic解析解/声子热、种子与反转换、吸收、异常输入、波形积分和保存记录连接。解析和数值验证不等于真实晶体效率已经做过实验标定。

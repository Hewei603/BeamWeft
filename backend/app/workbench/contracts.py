"""Stable scientific study inputs and saved optical design selections."""
from typing import Annotated, Literal

from pydantic import Field, model_validator

from ..study_api import OriginalFile
from .optics import StrictInput


class CsvTableFile(OriginalFile):
    """Archived delimited CSV/TSV table with an explicit header row."""

    @classmethod
    def recognizes(cls, prefix: bytes, *, complete: bool) -> bool | None:
        # Desktop /capabilities/search routes CSV/TSV files to column-mapped studies via table_columns;
        # standalone toolkit local_files / data_file binds CsvTableFile directly at run time.
        return False


class PowerCurve(StrictInput):
    pump_w: list[float] | None = Field(default=None, title="泵浦功率 / W", min_length=3, max_length=3000)
    output_w: list[float] | None = Field(default=None, title="输出功率 / W", min_length=3, max_length=3000)
    data_file: CsvTableFile | None = Field(
        default=None,
        title="本地 CSV/TSV 测量文件",
        description="可通过 local_files={'data_file': PATH} 或直接传本地路径字符串读取，按表头列名读取并忽略 index 列。",
    )
    pump_column: str | None = Field(default=None, title="泵浦功率列名（可选，表头有歧义时必填）")
    output_column: str | None = Field(default=None, title="输出功率列名（可选，表头有歧义时必填）")
    pump_unit: Literal["W", "mW", "uW", "µW", "μW", "kW"] | None = Field(default=None, title="泵浦功率单位（留空按表头后缀如 _W/_mW 识别）")
    output_unit: Literal["W", "mW", "uW", "µW", "μW", "kW"] | None = Field(default=None, title="输出功率单位（留空按表头后缀如 _W/_mW 识别）")
    pump_basis: Literal["incident", "absorbed", "diode_nominal"] = Field(title="泵浦功率口径", description="incident 指入射功率，absorbed 指吸收功率，diode_nominal 指二极管标称功率。")
    data_source: str = Field(default="", title="数据来源", description="填写测量来源。使用合成数据时请注明。")

    @model_validator(mode="after")
    def require_series_or_file(self):
        has_arrays = self.pump_w is not None or self.output_w is not None
        if self.data_file is not None and has_arrays:
            raise ValueError("请提供内联数组 (pump_w/output_w) 或 CSV 文件 (data_file)，不要同时提供。")
        if self.data_file is None and (self.pump_w is None or self.output_w is None):
            raise ValueError("请提供 pump_w 与 output_w 数组，或提供带表头的 CSV 文件 data_file。")
        if self.data_file is None and (self.pump_column or self.output_column or
                                      self.pump_unit not in (None, "W") or self.output_unit not in (None, "W")):
            raise ValueError("pump_w 和 output_w 数组须以 W 提供。列名及其他单位仅适用于 CSV 文件 data_file。")
        return self


class CausticPlaneRegistration(StrictInput):
    z_mm: float = Field(title="参考面在实测坐标中的位置 / mm")
    axis: Literal["tangential", "sagittal"] = Field(title="实测横轴对应的模型轴")
    width_basis: Literal["second_moment", "equivalent"] = Field(title="实测半径口径",
        description="second_moment 表示二阶矩半径 2σ；其他按等效高斯解释的宽度选 equivalent。")
    note: str = Field(default="", max_length=500, title="坐标与介质依据",
        description="说明宽度口径、光束横轴、轴向正方向和到参考面为止的连续均匀介质。")


class CausticData(StrictInput):
    loss: Literal["radius", "squared_radius"] = Field(default="radius", title="拟合误差口径", description="radius 按半径差拟合，各位置等权。squared_radius 按半径平方差拟合，可用于复核采用该口径的旧分析。")
    z_mm: list[float] | None = Field(default=None, title="轴向位置 / mm", min_length=1, max_length=3000)
    radius_mm: list[float] | None = Field(default=None, title="光束半径 / mm", min_length=1, max_length=3000)
    data_file: CsvTableFile | None = Field(
        default=None,
        title="本地 CSV/TSV 焦散文件",
        description="按表头列名读取位置与半径/直径列，自动换算单位到 mm。",
    )
    z_column: str | None = Field(default=None, title="轴向位置列名")
    radius_column: str | None = Field(default=None, title="光束半径/直径列名")
    z_unit: Literal["m", "cm", "mm", "um", "µm", "μm", "nm"] | None = Field(default=None, title="z 列单位")
    radius_unit: Literal["m", "cm", "mm", "um", "µm", "μm", "nm"] | None = Field(default=None, title="光束宽度列单位")
    width_kind: Literal["radius", "diameter"] | None = Field(
        default=None, title="CSV 光束宽度口径（留空按表头识别半径或直径）",
        description="diameter 直径自动除以 2。未指定且表头无明确口径时按半径处理并提示核对。数组 radius_mm 须直接给半径。")
    holdout_positions_mm: list[float] | None = Field(default=None, min_length=1, max_length=3000,
        title="留作检验的位置 / mm", description="这些测点只用来检查预测误差。相同位置的重复读数一起留出。")
    acquisition_ids: list[Annotated[str, Field(min_length=1, max_length=500)]] | None = Field(
        default=None, min_length=1, max_length=3000, title="每条读数的采集标识",
        description="若多条记录来自同一次采集，依输入顺序填写对应标识。留出时同一次采集的记录一起分组。")
    wavelength_nm: float | None = Field(default=None, title="波长 / nm", gt=0, description="真空波长，用于换算 M²。")
    medium_n: float | None = Field(default=None, title="介质折射率", gt=0, description="求 M² 时填写该波长下的折射率。若本次按空气近似，填 1。")
    data_source: str = Field(default="", title="数据来源及宽度口径")
    register_plane: CausticPlaneRegistration | None = Field(default=None, title="用于后续传播的参考面",
        description="需要将这次实测用于后续光路时，登记一个同介质截面和测量方向。")

    @model_validator(mode="after")
    def paired_observations(self):
        has_arrays = self.z_mm is not None or self.radius_mm is not None
        if self.data_file is not None and has_arrays:
            raise ValueError("请提供内联数组 (z_mm/radius_mm) 或 CSV 文件 (data_file)，不要同时提供。")
        if self.data_file is None:
            if self.z_mm is None or self.radius_mm is None:
                raise ValueError("请提供 z_mm 与 radius_mm 数组，或提供带表头的 CSV 文件 data_file。")
            if (self.z_column or self.radius_column or self.width_kind == "diameter" or
                    self.z_unit not in (None, "mm") or self.radius_unit not in (None, "mm")):
                raise ValueError("z_mm 和 radius_mm 数组须直接提供毫米位置与毫米半径。列名、直径及其他单位仅适用于 CSV 文件 data_file。")
            if len(self.z_mm) != len(self.radius_mm) or (self.acquisition_ids is not None and len(self.acquisition_ids) != len(self.z_mm)):
                raise ValueError("轴向位置、半径以及已填写的采集标识须逐条对应。")
            if any(radius <= 0 for radius in self.radius_mm):
                raise ValueError("每条半径都须大于零，请核对输入以及直径到半径的换算。")
        return self


class DesignSelection(StrictInput):
    target: Literal["cold_cavity", "pump_path", "coupled_layout"] = Field(default="cold_cavity",
        description="Editable model to open. pump_path opens the recorded single-pass pump. coupled_layout registers it on the selected cold cavity. cold_cavity also opens historical cavity candidates.")
    candidate: int = Field(default=1, ge=1, description="One-based saved candidate or cold-cavity row. The independent evidence-only pump has one path.")


class ImportDesignProject(DesignSelection):
    content_id: int = Field(gt=0)
    base_revision_id: int | None = None


class PhaseMatch(StrictInput):
    dispersion_basis: Literal["catalogue"] | None = Field(default=None,title="对照库存切角采用目录色散数据")
    crystal: str = Field(title="非线性晶体")
    lambda1_nm: float = Field(title="第一束波长 / nm", gt=0)
    lambda2_nm: float | None = Field(title="第二束波长 / nm", default=None, gt=0, description="倍频留空，和频填写第二束波长。")
    pm_type: Literal["I", "II"] = Field(default="I", title="匹配类型")
    temperature_c: float = Field(default=20.,gt=-273.15)
    temperature_range_c: tuple[float,float] | None = None
    angle_deg: float | None = Field(default=None,ge=0,le=90)
    phi_deg: float | None = Field(default=None,description="单轴晶体切向方位角")
    plane: Literal["xy","yz","xz","qpm"] | None = None
    length_mm: float = Field(default=10.,gt=0)
    poling_period_um: float | None = Field(default=None,gt=0)
    tensor: list[list[float]] | None = None


class CoatingIndex(StrictInput):
    n: float | str | None = None
    k: float | None = None


class CoatingLayer(CoatingIndex):
    thickness_nm: float | None = None
    material: str | None = None


class CoatingStack(StrictInput):
    incident: str | float | CoatingIndex | None = None
    substrate: str | float | CoatingIndex | None = None
    layers: list[CoatingLayer] | None = None


class CoatingCurve(StrictInput):
    wl_nm: list[float] = Field(default_factory=list)
    R: list[float] | None = None
    T: list[float] | None = None


class CoatingArchetype(StrictInput):
    design_wavelength_nm: float
    function: str = "HR"
    high: str = "ta2o5_film"
    low: str = "sio2_film"
    substrate: str = "fused_silica"
    target_R: float = 0.995


class CoatingConfig(StrictInput):
    mode: Literal["auto", "exact_stack", "vendor_curve", "archetype"] = "auto"
    query_wavelengths_nm: list[float] = Field(default_factory=list)
    aoi_deg: float = 0
    polarization: Literal["avg", "s", "p"] = "avg"
    stack: CoatingStack | None = None
    vendor_curve: CoatingCurve | None = None
    archetype: CoatingArchetype | None = None
    nominal: CoatingArchetype | None = None


class Coating(StrictInput):
    config: CoatingConfig


Positive = Annotated[float, Field(gt=0)]
Nonnegative = Annotated[float, Field(ge=0)]
Share = Annotated[float, Field(ge=0, le=1)]


class RadialHeating(StrictInput):
    absorbed_w: tuple[Nonnegative, Nonnegative] = Field(title="介质体吸收功率 / W", description="本次热源覆盖的介质及光路。区间按下限、上限排列。")
    heat_fraction: tuple[Share, Share] = Field(title="吸收功率的热转化比例", description="填写该工况下的比例或上下限，范围 0–1。")
    length_mm: Positive | None = Field(default=None, title="受热圆柱长度 / mm")
    radius_mm: Positive | None = Field(default=None, title="圆柱外半径 / mm")
    conductivity: Positive | None = Field(default=None, title="径向热导率 / (W·m⁻¹·K⁻¹)")
    zone_edges_mm: list[Positive] | None = Field(default=None, min_length=1, max_length=256, title="各热源环区外半径 / mm",
        description="从轴心向外依次填写。均匀圆斑只需一个半径；最外环至侧壁之间按无热源计算。")
    relative_density: list[Nonnegative] | None = Field(default=None, min_length=1, max_length=256, title="各环区相对热源密度",
        description="与外半径逐项对应，填沿长度平均的单位体积热源相对值。例如空心环可填 0 和 1。求解器按环面积归一化。")
    side_conductance: Positive | None = Field(default=None, title="侧壁换热系数 / (W·m⁻²·K⁻¹)",
        description="已知时同时给出相对均温热沉的温升；留空仍可求出相对侧壁的温差。")
    basis: str = Field(default="", max_length=1600,title="工况与参数依据",
        description="说明热转化比例、热源剖面、热导率和冷却条件的来源或试算假设。")

    @model_validator(mode="after")
    def physical(self):
        if self.absorbed_w[0] > self.absorbed_w[1] or self.heat_fraction[0] > self.heat_fraction[1]:
            raise ValueError("功率与热转化比例的下限须小于或等于上限。")
        if (self.relative_density is not None and not any(self.relative_density)) or (
                self.zone_edges_mm is not None and self.relative_density is not None and len(self.zone_edges_mm) != len(self.relative_density)):
            raise ValueError("请为每个环区提供相对热源密度，且至少有一个正值。")
        if self.zone_edges_mm and (any(a >= b for a,b in zip(self.zone_edges_mm,self.zone_edges_mm[1:]))
                                   or self.radius_mm is not None and self.zone_edges_mm[-1] > self.radius_mm):
            raise ValueError("环区外半径须严格递增，且不能超过圆柱外半径。")
        return self

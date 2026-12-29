"""Nonreciprocal transmission, Gaussian fiber injection and ideal transverse cavity modes."""
import math
from fractions import Fraction

import numpy as np
from pydantic import Field, model_validator
from scipy.special import eval_hermite

from ..study_api import ElementLaw, RasterView, StrictInput, Study
from .observation import OpticalLayout
from .optics import analyze_system
from .project_outputs import LAYOUT, OUTGOING_POWER, WAVELENGTH, at_wavelength
from .standard_devices import _PORTS


class Isolator(StrictInput):
    wavelength_nm: float = Field(default=1064, gt=0, title="标定真空波长 / nm")
    rotation_deg: float = Field(default=45, title="法拉第旋转角 / °")
    analyzer_deg: float = Field(default=45, title="出射检偏器相对入口偏振轴 / °")
    extinction_ratio_db: float = Field(default=40, ge=0, le=140, title="单个偏振器消光比 / dB")
    transmission: float = Field(default=.95, ge=0, le=1, title="匹配偏振时组件的附加功率透过率")


def faraday_isolator(p):
    def rotation(angle):
        t = math.radians(math.remainder(angle, 360))
        return np.array([[math.cos(t), -math.sin(t)], [math.sin(t), math.cos(t)]])
    pol = np.diag([1., 10**(-p.extinction_ratio_db/20)])
    axis = rotation(p.analyzer_deg)
    analyzer = axis @ pol @ axis.T
    faraday = rotation(p.rotation_deg)
    forward = math.sqrt(p.transmission)*analyzer @ faraday @ pol
    reverse = math.sqrt(p.transmission)*pol @ faraday @ analyzer
    zero = np.zeros((2, 2))
    matrix = np.block([[zero, reverse], [forward, zero]])
    return {"status": "completed", "transfer": {"ports": list(_PORTS), "matrix": [[[float(v), 0.] for v in row] for row in matrix]},
            "forward_fraction": float(np.sum(forward[:, 0]**2)),
            "reverse_fraction": float(np.sum((reverse @ axis[:, 0])**2))}


class FiberInjection(StrictInput):
    wavelength_nm: float = Field(default=1064, gt=0, title="真空波长 / nm")
    incident_w: float = Field(ge=0, title="端面前入射功率 / W")
    incident_radius_um: float = Field(gt=0, title="入射高斯强度 1/e² 半径 / µm")
    mode_field_diameter_um: float = Field(gt=0, title="该波长光纤基模的高斯模场直径 / µm")
    medium_n: float = Field(default=1, ge=1, title="入射介质折射率")
    incident_vergence_per_mm: float = Field(default=0, title="端面处入射波前曲率倒数 / mm⁻¹")
    offset_x_um: float = Field(default=0, title="水平偏移 / µm")
    offset_y_um: float = Field(default=0, title="垂直偏移 / µm")
    tilt_x_mrad: float = Field(default=0, ge=-100, le=100, title="水平近轴倾角 / mrad")
    tilt_y_mrad: float = Field(default=0, ge=-100, le=100, title="垂直近轴倾角 / mrad")
    polarization_overlap: float = Field(default=1, ge=0, le=1, title="偏振功率重叠")
    facet_transmission: float = Field(default=1, ge=0, le=1, title="端面功率透过率")


class GateSnapshot(StrictInput):
    wavelength_nm: float = Field(default=1064, gt=0, title="开关工作波长 / nm")
    time_ns: float = Field(default=20, title="相对开门时刻 / ns")
    repetition_rate_hz: float = Field(default=10000,gt=0,title="重复频率 / Hz")
    q_open_loss: float = Field(default=.01,ge=0,lt=1,title="开启时往返功率损耗")
    q_closed_loss: float = Field(default=.99,gt=0,lt=1,title="关闭时往返功率损耗")
    q_opening_ns: float = Field(default=5,gt=0,title="开门用时 / ns")
    q_hold_open_ns: float = Field(default=450,gt=0,title="低损耗持续 / ns")
    q_closing_ns: float = Field(default=5,gt=0,title="关门用时 / ns")
    passes: int = Field(default=2,ge=1,le=2,title="每往返穿过开关次数")

    @model_validator(mode="after")
    def gate_order(self):
        duration = Fraction(self.q_opening_ns) + Fraction(self.q_hold_open_ns) + Fraction(self.q_closing_ns)
        if self.q_closed_loss <= self.q_open_loss or duration * Fraction(self.repetition_rate_hz) >= 10**9:
            raise ValueError("开关的时序应短于周期，且闭态往返损耗应高于开态。")
        return self


def time_gate(p):
    # Rounding a nonintegral period in ns accumulates a phase error over
    # many cycles. Reduce the supplied time exactly before evaluating the ramp.
    t = Fraction(p.time_ns) % (10**9 / Fraction(p.repetition_rate_hz))
    opening = Fraction(p.q_opening_ns)
    end = opening + Fraction(p.q_hold_open_ns)
    closing = Fraction(p.q_closing_ns)
    if t < opening:
        openness = .5 - .5 * math.cos(math.pi * float(t / opening))
    elif t < end:
        openness = 1
    elif t < end + closing:
        openness = .5 + .5 * math.cos(math.pi * float((t - end) / closing))
    else:
        openness = 0
    log_t = openness*math.log1p(-p.q_open_loss)+(1-openness)*math.log1p(-p.q_closed_loss)
    transmission = math.exp(log_t/p.passes)
    a = math.sqrt(transmission)
    return {"status": "completed", "transmission":transmission, "roundtrip_loss":-math.expm1(log_t),
            "transfer":{"ports":["L","R"],"matrix":[[[0.,0.],[a,0.]],[[a,0.],[0.,0.]]]}}


def fiber_injection(p):
    try:
        return _gaussian_overlap(p)
    except ArithmeticError as exc:
        raise ValueError("光纤耦合超出数值范围，请核对波长、介质折射率、束宽和模场直径的单位。") from exc


def _gaussian_overlap(p):
    w, v = p.incident_radius_um, p.mode_field_diameter_um / 2
    k = math.tau*p.medium_n/(p.wavelength_nm*1e-3)
    vergence = p.incident_vergence_per_mm*1e-3
    c = complex(1/w**2 + 1/v**2, -k*vergence/2)
    if not (math.isfinite(k) and math.isfinite(abs(c)) and 0 < w*v*abs(c) < math.inf):
        raise ArithmeticError("Non-finite Gaussian scale")
    curvature_offset = -w*w/(w*w+v*v)*vergence
    def coupling(x):
        gx = k*(p.tilt_x_mrad*1e-3+x*curvature_offset)
        gy = k*(p.tilt_y_mrad*1e-3+p.offset_y_um*curvature_offset)
        displacement = x**2 + p.offset_y_um**2
        # Nondimensionalize before squaring. A finite tilt loss can otherwise
        # become exp(-inf) and be stored as zero coupling.
        width = math.sqrt((1/c).real)
        gradient = math.hypot(gx * width, gy * width)
        exponent = -2*displacement/(w*w+v*v) - gradient**2/2
        if not math.isfinite(exponent):
            raise ArithmeticError("Non-finite overlap exponent")
        # Check before bounding: min(1., NaN) would publish perfect coupling.
        overlap = (2/(w*v*abs(c)))**2 * math.exp(exponent)
        if not math.isfinite(overlap):
            raise ArithmeticError("Non-finite overlap")
        return min(1., overlap)
    offsets = [p.offset_x_um + (i / 25 - 2) * max(w, v) for i in range(101)]
    spatial = coupling(p.offset_x_um)
    fraction = spatial*p.polarization_overlap*p.facet_transmission
    return {"status": "completed", "offset_um": offsets, "coupling": [coupling(x)*p.polarization_overlap*p.facet_transmission for x in offsets],
            "wavelength_nm":p.wavelength_nm, "spatial_overlap":spatial, "efficiency":fraction,
            "guided_w":p.incident_w*fraction, "unguided_or_reflected_w":p.incident_w*(1-fraction)}


class HermiteGaussian(StrictInput):
    layout: OpticalLayout = Field(title="当前谐振腔工程")
    m: int = Field(default=1, ge=0, le=12, title="切向阶数 m")
    n: int = Field(default=0, ge=0, le=12, title="弧矢阶数 n")
    element_index: int = Field(default=0, ge=0, title="取样面（从零起的顺序元件序号，出射面）")


def transverse_mode(p):
    system = p.layout.system
    if system.mode == "single_pass":
        raise ValueError("请选择谐振腔工程以求解自再现横模。")
    if p.element_index >= len(system.elements):
        raise ValueError("选定的元件序号超出当前光路。")
    solved = analyze_system(system, profile=False, stamp=False)
    if not solved.get("stable_both_planes"):
        return {"status":"unstable", "message":"至少一轴失稳或临界，无法给出受限 Hermite–Gaussian 横模。"}
    wx, wy = [solved["planes"][axis]["elements"][p.element_index]["radius_mm"] for axis in ("tangential","sagittal")]
    def modal_axis(w, order):
        x = np.linspace(-w*(math.sqrt(order+1)+3), w*(math.sqrt(order+1)+3), 151)
        u = math.sqrt(2)*x/w
        density = math.sqrt(2/math.pi)/w/(2**order*math.factorial(order))*eval_hermite(order,u)**2*np.exp(-u*u)
        return x.tolist(), density
    x, ix = modal_axis(wx, p.m)
    y, iy = modal_axis(wy, p.n)
    return {"status":"completed", "tem":f"TEM({p.m},{p.n})", "m2_x":2*p.m+1, "m2_y":2*p.n+1,
            "radius_x_mm":wx, "radius_y_mm":wy, "width_4sigma_x_mm":2*wx*math.sqrt(2*p.m+1),
            "width_4sigma_y_mm":2*wy*math.sqrt(2*p.n+1), "x_mm":x, "y_mm":y,
            "intensity_per_mm2":np.outer(iy, ix).tolist(),
            "assumptions":["理想无截断可分离近轴腔；图中为归一化横向强度。模式竞争和起振选择须有增益与损耗模型。"],
            "warnings":solved.get("model_warnings", [])}


RESONATOR_DEVICES = (
    Study("active_q_gate_transmission", "主动调 Q 开关", "1",
          "指定开关相位的双向单模透射与往返损耗；开闭段采用与速率方程相同的余弦型对数损耗过渡。",
          GateSnapshot,time_gate,metrics={"transmission":"单程功率透过率","roundtrip_loss":"当前往返损耗"},
          element_law=ElementLaw(representation="scattering",wavelength_input="wavelength_nm",output="transfer",ports=("L","R"))),
    Study("faraday_isolator", "法拉第隔离器", "1", "固定实验室 H/V 基底，两个有限消光比偏振器和同向法拉第旋转；双向复振幅端口。",
          Isolator, faraday_isolator, metrics={"forward_fraction":"匹配正向功率透过率", "reverse_fraction":"匹配反向功率漏过率"},
          element_law=ElementLaw(representation="scattering", wavelength_input="wavelength_nm", output="transfer", ports=_PORTS)),
    Study("gaussian_fiber_injection", "单模光纤端面耦合", "1",
          "平端面圆对称高斯近似基模，与带偏移、倾斜和波前曲率的入射相干高斯场进行归一化投影。",
          FiberInjection, fiber_injection, chart=("横向偏移 / µm", "耦合效率", [("效率", "offset_um", "coupling", "lines")]), metrics={"guided_w":"耦入基模 / W","efficiency":"总耦合效率","spatial_overlap":"空间功率重叠"},
          input_ports={"wavelength_nm":WAVELENGTH,"incident_w":at_wavelength(OUTGOING_POWER)},
          output_ports={"wavelength_nm":WAVELENGTH,"guided_w":at_wavelength(OUTGOING_POWER)}),
    Study("hermite_gaussian_cavity_mode", "谐振腔高阶横模", "1",
          "冷腔往返矩阵确定切向与弧矢 q，计算自选元件出射面的 Hermite–Gaussian 场强、二阶矩及模指数。",
          HermiteGaussian, transverse_mode, metrics={"tem":"横模","m2_x":"切向 M²","m2_y":"弧矢 M²"},
          input_ports={"layout":LAYOUT}, raster=RasterView(x="x_mm",y="y_mm",z="intensity_per_mm2",
             label="归一化横模强度 / mm⁻²", x_label="切向 / mm",y_label="弧矢 / mm",equal_scale=True,power_db=True),
          keywords=("TEM01","TEM10","横模","高阶模","HG")),
)

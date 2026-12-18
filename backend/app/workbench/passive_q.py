from pydantic import Field, model_validator
from ..physics.passive_q import passive_q_switch
from ..study_api import StrictInput, Study
from .laser_dynamics_studies import SaturatedCW, LASER_DYNAMICS_STUDIES, _attach_default_audit


def run_passive_q_switch(args):
    return _attach_default_audit(args, passive_q_switch(args))


class AbsorberConditions(StrictInput):
    initial_transmission: float = Field(default=.80, gt=0, le=1)
    maximum_transmission: float = Field(default=.995, gt=0, le=1)
    ground_absorption_cm2: float = Field(default=4.3e-18, gt=0)
    excited_absorption_cm2: float = Field(default=8.2e-19, ge=0)
    absorber_area_mm2: float = Field(default=.12, gt=0)
    absorber_lifetime_us: float = Field(default=3.4, gt=0)
    spontaneous_beta: float = Field(default=1e-9, gt=0, le=1)
    max_periods: int = Field(default=20, ge=1, le=100)
    periodic_tolerance: float = Field(default=1e-5, gt=0, le=.01)

    @model_validator(mode="after")
    def transmission_order(self):
        if self.initial_transmission > self.maximum_transmission:
            raise ValueError("饱和透过率须大于等于初始透过率。")
        return self


class PassiveQSwitch(SaturatedCW,AbsorberConditions):
    pass


PASSIVE_Q = Study("passive_q_switch","被动调Q周期","1",
    "耦合增益反转、腔内光子与可饱和吸收体，积分至相邻周期能量和间隔收敛。",
    PassiveQSwitch,run_passive_q_switch,input_ports=LASER_DYNAMICS_STUDIES[-1].input_ports,
    output_ports=LASER_DYNAMICS_STUDIES[-1].output_ports,
    metrics={"repetition_rate_hz":"脉冲重复率 / Hz","pulse_energy_j":"单脉冲能量 / J","fwhm_ns":"脉宽 / ns"},
    chart=("时间 / ns","功率 / W",[("输出","profile.time_ns","profile.power_w","lines")]))

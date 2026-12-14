from pydantic import Field
from ..study_api import StrictInput, Study, Port
from ..physics.gain_medium import lookup_medium


class GainMedium(StrictInput):
    signal_absorption_cm2: float = Field(default=0., ge=0)
    lower_level_thermal_fraction: float = Field(default=0., ge=0, le=1)
    lower_level_energy_cm1: float = Field(default=0., ge=0)
    temperature_k: float = Field(default=293.15, gt=0)
    reference_temperature_k: float = Field(default=293.15, gt=0)
    pump_absorption_cm2: float = Field(default=0., ge=0)
    pump_emission_cm2: float = Field(default=0., ge=0)

class LaserLookup(StrictInput):
    material: str = "Nd:YAG"


LOOKUP_MEDIUM = Study("lookup_laser_medium","激光介质参数卡","1","在材料卡的参考波长与偏振读取泵浦吸收、受激发射、寿命与热物性。",
    LaserLookup,lookup_medium,metrics={"emission_cm2":"发射截面 / cm²","lifetime_us":"上能级寿命 / µs","quantum_defect":"单泵浦光子量子亏损"},
    output_ports={"emission_cm2":Port(quantity="laser.emission-cross-section",label="受激发射截面",unit="cm²",scale=1),
                  "lifetime_us":Port(quantity="laser.upper-state-lifetime",label="上能级寿命",unit="µs",scale=1)},
    chart=("参考波长 / nm","有效截面 / cm²",[("跃迁","transitions.*.wavelength_nm","transitions.*.cross_section_cm2","markers")]),
    table=("properties",{"name":"参数","value":"参考值"}))

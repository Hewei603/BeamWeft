from typing import ClassVar

from pydantic import Field, PrivateAttr, model_validator
from ..study_api import StrictInput, Study, Port
from ..physics.gain_medium import PRESET_TO_THERMAL_FIELDS, apply_medium_preset_to_input, lookup_medium


class MediumPresetInput(StrictInput):
    """Keep resolved values in the snapshot and only authored values in a handoff."""
    _preset_map: ClassVar = PRESET_TO_THERMAL_FIELDS
    _preset_meta: dict | None = PrivateAttr(default=None)

    @model_validator(mode="wrap")
    @classmethod
    def _apply_preset(cls, data, handler):
        if not isinstance(data, dict) or not data.get("medium_preset"):
            return handler(data)
        updated, meta = apply_medium_preset_to_input(data, cls._preset_map, set(cls.model_fields))
        obj = handler(updated)
        obj._preset_meta = meta
        # The Agent forwards exclude_unset=True. Injected values must not turn
        # into user overrides on the second validation or when changing cards.
        obj.model_fields_set.difference_update(meta["fields_applied"])
        return obj

    def configured_fields(self):
        return self.model_fields_set | set((self._preset_meta or {}).get("fields_applied", ()))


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

"""Physical state contracts shared by chain adapters and frozen project outputs."""
import math
from typing import Annotated, Literal

from pydantic import Field

from ..study_api import Condition, Port, StrictInput
from ..study_compat import MODEL_REVISION

Note = Annotated[str, Field(min_length=1, max_length=2000, pattern=r"\S")]
Power = Annotated[float, Field(ge=0, le=1e5)]
Fraction = Annotated[float, Field(ge=0, le=1)]
Bounds = tuple[Annotated[float, Field(ge=0)], Annotated[float, Field(ge=0)]]
PUMP_BUDGET = Port(quantity="laser.pump-budget-sample.v1", label="增益段冻结泵浦预算", unit="pump-budget.v1", scale=1,
    shape="state", registration_label="预算支路、增益段外侧入面与本次泵浦工况的对应关系")
PUMP_STATE = Port(quantity="laser.pump-operating-points.v1", label="有依据的泵浦工况", unit="W-nm-mm.v1", scale=1,
    shape="state", registration_label="同一增益晶体、泵浦入口与工作点的对应关系",
    conditions={MODEL_REVISION:Condition(path="revision",label="泵浦来源工程版本",value_type="text")})
ABSORPTION_FRACTION = Port(quantity="optics.incident-absorbed-fraction",label="入射泵浦的体吸收份额",unit="1",scale=1)
PUMP_RADIUS = Port(quantity="laser.gaussian-pump-radius",label="泵浦Gaussian 1/e²半径",unit="mm",scale=.001)


class PumpBudgetSample(StrictInput):
    revision: Note
    path_uid: Note
    scope: Literal["arm","host"]
    element_uid: Note
    wavelength_nm: float = Field(gt=0)
    length_mm: float = Field(ge=0)
    incident_w: Bounds | None = None
    absorbed_w: Bounds | None = None
    local_absorbed_fraction: tuple[Fraction,Fraction] | None = None
    incomplete: list[str] = Field(default_factory=list)
    reference_plane: Literal["element_external_entrance"] = "element_external_entrance"


class PumpOperatingPoints(StrictInput):
    revision: Note
    path_uid: Note
    scope: Literal["arm","host"]
    element_uid: Note
    length_mm: float = Field(ge=0)
    pump_nm: float = Field(gt=0)
    pump_power_w: Power
    pump_powers_w: list[Power] = Field(min_length=1,max_length=81)
    absorption_fraction: Fraction
    pump_radius_mm: float | None = Field(default=None,gt=0)
    radius_basis: str | None = None
    assumptions: list[str]


def frozen_pump_sample(budget, stage, revision, incomplete):
    """Local absorption ratio from the registered law, preserving input uncertainty."""
    from .path_power import BulkLoss, optical_depth_bounds
    local = None
    law = stage.get("law") or {}
    if law.get("mode") == "bulk":
        parsed=BulkLoss.model_validate(law)
        depth=optical_depth_bounds(parsed,stage["length_mm"])
        if depth is not None and (parsed.alpha_per_mm is not None or parsed.internal_loss_is_absorption):
            entry=parsed.entry.bounds() if parsed.entry else (0.,1.)
            local=[entry[0]*-math.expm1(-depth[0]),entry[1]*-math.expm1(-depth[1])]
    return PumpBudgetSample(revision=f"#{revision}",path_uid=budget["path_uid"],scope=stage["scope"],
        element_uid=stage["uid"],wavelength_nm=budget["wavelength_nm"],length_mm=stage["length_mm"],
        incident_w=(stage.get("incoming") or {}).get("watts"),
        absorbed_w=(stage.get("bulk_absorption") or {}).get("watts"),local_absorbed_fraction=local,
        incomplete=list(incomplete)).model_dump(mode="json")

"""Effective cross sections, transparency and calibrated laser-medium presets."""
import json
import math
from pathlib import Path
import re
import unicodedata


_MEDIA_PATH = Path(__file__).parent / "data" / "laser_media.json"

# Mapping from laser_media.json keys -> study input field names.
PRESET_TO_THERMAL_FIELDS = {
    "pump_nm": "pump_nm",
    "signal_nm": "signal_nm",
    "crystal_index": "crystal_index",
    "group_index": "group_index",
    "k_w_mk": "conductivity_w_mk",
    "dn_dt_per_k": "dn_dt_per_k",
    "expansion_per_k": "expansion_per_k",
    "emission_cm2": "emission_cm2",
    "lifetime_us": "lifetime_us",
    "ion_density_cm3": "ion_density_cm3",
}

PRESET_TO_RATE_FIELDS = {
    "pump_nm": "pump_nm",
    "signal_nm": "signal_nm",
    "emission_cm2": "emission_cm2",
    "lifetime_us": "lifetime_us",
    "ion_density_cm3": "ion_density_cm3",
}


def load_laser_media() -> dict[str, dict]:
    with _MEDIA_PATH.open(encoding="utf-8") as source:
        return json.load(source)


def _normalize_medium_key(name: str) -> str:
    text = unicodedata.normalize("NFKC", str(name)).casefold()
    text = text.replace("π", "pi").replace("σ", "sigma").replace("∥", "parallel")
    return re.sub(r"[^a-z0-9]+", "", text)


def available_medium_presets() -> list[str]:
    return list(load_laser_media().keys())


def resolve_medium_preset(name: str) -> tuple[str, dict]:
    """Resolve a gain medium preset by canonical name or alias (case/punctuation/Greek insensitive)."""
    cards = load_laser_media()
    target = _normalize_medium_key(name)
    for canonical, card in cards.items():
        if _normalize_medium_key(canonical) == target:
            return canonical, card
        for alias in card.get("aliases", ()):
            if _normalize_medium_key(alias) == target:
                return canonical, card
    raise ValueError(
        f"Unknown laser medium preset '{name}'. Available presets: {', '.join(cards.keys())}."
    )


def apply_medium_preset_to_input(data: dict, field_map: dict[str, str], allowed_fields: set[str]) -> tuple[dict, dict | None]:
    """Fill omitted study fields from medium_preset without overriding explicit user values."""
    if not isinstance(data, dict):
        return data, None
    preset_name = data.get("medium_preset")
    if not preset_name:
        return data, None
    canonical, card = resolve_medium_preset(str(preset_name))
    updated = dict(data)
    applied = []
    overridden = []
    for card_key, model_field in field_map.items():
        if model_field not in allowed_fields:
            continue
        if model_field in updated and updated[model_field] is not None:
            overridden.append(model_field)
            continue
        if card.get(card_key) is not None:
            updated[model_field] = card[card_key]
            applied.append(model_field)
    meta = {
        "requested": str(preset_name),
        "preset": canonical,
        "basis": card.get("basis", ""),
        "fields_applied": applied,
        "fields_overridden": overridden,
        "reference_signal_nm": card.get("signal_nm"),
        "sources": list(card.get("sources") or []),
    }
    return updated, meta


MATERIAL_AUDIT_FIELDS = (
    "pump_nm",
    "signal_nm",
    "crystal_index",
    "group_index",
    "conductivity_w_mk",
    "dn_dt_per_k",
    "expansion_per_k",
    "stress_optic_per_k",
    "emission_cm2",
    "lifetime_us",
    "ion_density_cm3",
)


def build_resolved_material(p, preset_meta: dict | None = None) -> tuple[str | None, dict, dict | None]:
    """Build complete provenance record (canonical preset name, resolved constants, enriched preset_meta)."""
    constants: dict[str, float] = {}
    for field in MATERIAL_AUDIT_FIELDS:
        val = getattr(p, field, None)
        if isinstance(val, (int, float)):
            constants[field] = float(val)
    if all(k in constants for k in ("dn_dt_per_k", "crystal_index", "expansion_per_k")):
        stress = constants.get("stress_optic_per_k", 0.0)
        constants["effective_thermo_optic_per_k"] = (
            constants["dn_dt_per_k"]
            + (constants["crystal_index"] - 1.0) * constants["expansion_per_k"]
            + stress
        )
    canonical = None
    enriched_meta = None
    if preset_meta:
        canonical = preset_meta.get("preset")
        enriched_meta = {**preset_meta, "constants_used": dict(constants)}
    elif getattr(p, "medium_preset", None):
        canonical, card = resolve_medium_preset(p.medium_preset)
        enriched_meta = {
            "requested": p.medium_preset,
            "preset": canonical,
            "basis": card.get("basis", ""),
            "sources": list(card.get("sources") or []),
            "constants_used": dict(constants),
        }
    explicit = getattr(p, "model_fields_set", set())
    applied = set((enriched_meta or {}).get("fields_applied", ())) - explicit
    resolved = {
        "preset": canonical,
        "requested_preset": getattr(p, "medium_preset", None),
        "constants_used": constants,
        "field_sources": {
            key: "derived" if key == "effective_thermo_optic_per_k" else
                 "preset" if key in applied else "explicit" if key in explicit else "default"
            for key in constants
        },
        "basis": (enriched_meta or {}).get("basis") or getattr(p, "basis", ""),
        "sources": list((enriched_meta or {}).get("sources") or []),
    }
    reference = (enriched_meta or {}).get("reference_signal_nm")
    if (reference and "emission_cm2" in applied and "signal_nm" in constants
            and not math.isclose(constants["signal_nm"], reference, rel_tol=1e-12)):
        resolved["signal_warning"] = (
            f"信号波长 {constants['signal_nm']:g} nm 与 {canonical} 材料卡的 {reference:g} nm 不同。"
            "本次试算仍使用参考波长的发射截面，请提供工作波长对应的 emission_cm2。"
        )
    return canonical, resolved, enriched_meta


def signal_absorption(p):
    # The lower-state fraction is specified at the reference temperature. Scale
    # its Boltzmann odds to T, keeping the two-manifold population normalized.
    fraction = p.lower_level_thermal_fraction
    inverse_temperature = 1/p.temperature_k - 1/p.reference_temperature_k
    boltzmann = math.exp(-1.438776877 * p.lower_level_energy_cm1 * inverse_temperature)
    thermal_fraction = fraction*boltzmann/(1-fraction+fraction*boltzmann)
    if p.signal_absorption_cm2:
        # A measured effective absorption already includes the lower-state occupation.
        scale = thermal_fraction/fraction if fraction else boltzmann
        return p.signal_absorption_cm2 * scale
    return p.emission_cm2 * thermal_fraction


def pump_bleaching(p):
    # A supplied pump cross-section activates population-dependent net absorption.
    if p.pump_absorption_cm2:
        return 1 + p.pump_emission_cm2/p.pump_absorption_cm2
    return 0.


def lookup_medium(args):
    canonical, card = resolve_medium_preset(args.material)
    transitions = [{"transition": label, "wavelength_nm": card[wl], "cross_section_cm2": card[key]}
                   for label, wl, key in (("泵浦吸收", "pump_nm", "pump_absorption_cm2"),
                                          ("信号发射", "signal_nm", "emission_cm2"))
                   if card.get(wl) is not None and card.get(key) is not None]
    return {"status": "completed", "material": canonical, **card, "transitions": transitions,
            "available_presets": available_medium_presets(),
            "quantum_defect": 1 - card["pump_nm"] / card["signal_nm"],
            "properties": [{"name": k, "value": v} for k, v in card.items() if isinstance(v, (int, float))]}

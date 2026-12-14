"""Effective cross sections and transparency for a thermalized lower manifold."""
import math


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
    import json
    import unicodedata
    from pathlib import Path

    with (Path(__file__).parent/"data"/"laser_media.json").open(encoding="utf-8") as source:
        cards = json.load(source)
    def key(name):
        return unicodedata.normalize("NFKC",name).casefold().replace(" ","").replace("_",":")
    name = next((name for name in cards if key(name)==key(args.material)),None)
    if name is None:
        raise ValueError("可查询的激光材料为 " + "、".join(cards))
    card = cards[name]
    transitions = [{"transition": label, "wavelength_nm": card[wl], "cross_section_cm2": card[key]}
                   for label, wl, key in (("泵浦吸收", "pump_nm", "pump_absorption_cm2"),
                                          ("信号发射", "signal_nm", "emission_cm2"))
                   if card.get(wl) is not None and card.get(key) is not None]
    return {"status":"completed","material":name,**card,"transitions":transitions,
            "quantum_defect":1-card["pump_nm"]/card["signal_nm"],
            "properties":[{"name":k,"value":v} for k,v in card.items() if isinstance(v,(int,float))]}

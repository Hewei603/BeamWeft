"""Runnable, synthetic inputs for the workbench study form."""
import json
from functools import cache
from io import BytesIO
from pathlib import Path


@cache
def _builtins():
    return json.loads(Path(__file__).with_name("study_examples.json").read_text(encoding="utf-8"))


def example_inputs(study, provider, image_reference=None):
    examples = study.inputs.model_json_schema().get("examples") or []
    if provider == "BeamWeft" and study.name == "measure_image_moments":
        data = {"image": image_reference(), "background_level": 0, "pitch_x_um": 5, "pitch_y_um": 5,
                "response": "linear", "basis": "Synthetic 8-bit Gaussian intensity, 5 µm square pixels."}
    elif provider == "BeamWeft" and study.name == "lens_focal_intensity":
        data = {"amplitude": image_reference(), "amplitude_kind": "intensity", "zero_phase": True,
                "wavelength_nm": 650, "focal_length_mm": 50, "pitch_x_um": 5, "pitch_y_um": 5,
                "row_direction": "positive_y", "basis": "Synthetic Gaussian intensity at a flat-phase pupil."}
    elif provider == "BeamWeft" and study.name in _builtins():
        data = _builtins()[study.name]
    elif examples:
        data = examples[0]
    else:
        data = {}
    return study.inputs.model_validate(data).model_dump(mode="json", exclude_unset=bool(data))


def gaussian_image():
    from math import exp
    from PIL import Image

    size = 48
    pixels = bytes(round(240 * exp(-2 * ((x - 23.5)**2 + (y - 23.5)**2) / 8**2))
                   for y in range(size) for x in range(size))
    stream = BytesIO()
    Image.frombytes("L", (size, size), pixels).save(stream, "PNG")
    stream.seek(0)
    return stream

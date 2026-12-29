import math

import numpy as np
import pytest

from app.physics import beam
from app.study_api import MissingStudyInput
from app.workbench.beam_source import BeamSource, SourceAxis
from app.workbench.observation import OpticalLayout
from app.workbench.sampled_field import (
    SampledField,
    SampledPlane,
    cavity_mode_profile,
    cavity_output_field,
    gaussian_source_field,
    propagate_sampled_field,
    registered_field,
)


def space(uid, length, n=1, **extra):
    return {"uid": uid, "name": uid, "kind": "space", "length_mm": length, "n": n, **extra}


def lens(uid, focal):
    return {"uid": uid, "name": uid, "kind": "lens", "focal_mm": focal}


def layout(*elements, wavelength_nm=532, planes=(), mode="single_pass"):
    return OpticalLayout.model_validate(
        {"system": {"mode": mode, "wavelength_nm": wavelength_nm, "elements": elements},
         "observation_planes": planes})


def source(plane=None, *, wavelength_nm=532, m2=1, radius=.31, watts=3.):
    return gaussian_source_field(
        BeamSource(tangential=SourceAxis(radius_mm=radius, wavefront="waist", m2=m2)),
        wavelength_nm, watts, plane=plane or SampledPlane(layout_uid="train", z_mm=0.),
        cells=256, spacing_mm=.0125)


def test_sampled_field_packing_and_absolute_power():
    field = source()
    stored = SampledField.model_validate_json(field.model_dump_json())
    np.testing.assert_array_equal(stored.array(), field.array())
    report = stored.measurement(include_intensity=True)
    assert report["power_w"] == pytest.approx(3., rel=1e-7)
    assert report["grid_peak_w_per_mm2"] == pytest.approx(float(np.abs(stored.array()).max())**2)
    assert report["grid_peak_w_per_mm2"] > np.max(report["intensity"]["density_w_per_mm2"])
    assert report["radii_mm"]["tangential"] == pytest.approx(.31, rel=1e-7)
    assert report["width_basis"] == "second_moment"
    raster = report["intensity"]
    pixel = raster["edges_mm"][1] - raster["edges_mm"][0]
    assert np.sum(raster["density_w_per_mm2"]) * pixel ** 2 == pytest.approx(3.)
    with pytest.raises(ValueError, match="样本长度"):
        SampledField.model_validate({**field.model_dump(), "cells": 128})
    with pytest.raises(ValueError, match="无法确定复振幅"):
        source(m2=1.4)


def test_sampled_transport_matches_gaussian_abcd_without_using_destination_launch():
    prescription = layout(space("first", 50), lens("lens", 130.), space("last", 160))
    field = source()
    final, profile, warnings = propagate_sampled_field(field, prescription, layout_uid="train")
    q = beam.q_from_beam(.31, None, 532)
    q = beam.propagate_q(beam.thin_lens(130.), q + 50) + 160
    assert final.measurement()["radii_mm"]["tangential"] == pytest.approx(beam.w_from_q(q, 532), rel=2e-6)
    assert final.measurement()["power_w"] == pytest.approx(3, rel=2e-7)
    assert [profile[0]["z_mm"], profile[-1]["z_mm"]] == [0, 210]
    assert not warnings


def test_ordered_face_handoff_reuses_real_field_without_reapplying_lens():
    prescription = layout(space("first", 35), lens("lens", 100.), space("last", 90))
    original = source()
    before, _, _ = propagate_sampled_field(original, prescription, layout_uid="train",
                                          end_element_uid="lens", end_face="entrance")
    after, _, _ = propagate_sampled_field(before, prescription, layout_uid="train", start_element_uid="lens")
    whole, _, _ = propagate_sampled_field(original, prescription, layout_uid="train")
    np.testing.assert_allclose(after.array(), whole.array(), atol=2e-6, rtol=2e-7)
    with pytest.raises(MissingStudyInput, match="入口或出口侧"):
        propagate_sampled_field(before, prescription, layout_uid="train", start_element_uid="lens", start_face="exit")
    with pytest.raises(MissingStudyInput, match="找不到唯一元件"):
        propagate_sampled_field(before, prescription, layout_uid="train", end_element_uid="deleted")


def test_depth_start_preserves_actual_medium_and_requires_rebase():
    plane = {"uid":"middle", "name":"middle", "target_uid":"rod", "depth_mm":20.}
    prescription = layout(space("rod", 40., 1.5), planes=(plane,))
    original = source(plane=SampledPlane(layout_uid="origin", z_mm=0.))
    with pytest.raises(MissingStudyInput, match="尚未配准到目标光路"):
        propagate_sampled_field(original, prescription, layout_uid="train")
    emitted = registered_field(original, SampledPlane(layout_uid="train", z_mm=0.), basis="重合、同轴")
    middle, _, _ = propagate_sampled_field(emitted, prescription, layout_uid="train", end_plane_uid="middle")
    assert middle.medium_n == 1.5
    after, _, _ = propagate_sampled_field(middle, prescription, layout_uid="train", start_plane_uid="middle")
    whole, _, _ = propagate_sampled_field(emitted, prescription, layout_uid="train")
    np.testing.assert_allclose(after.array(), whole.array(), atol=1e-6, rtol=2e-7)


def test_generated_color_uses_actual_same_layout_path_and_bands():
    compatible = layout(space("relay", 25), wavelength_nm=1064)
    final, _, _ = propagate_sampled_field(source(), compatible, layout_uid="train")
    assert final.wavelength_nm == 532
    incompatible = layout(space("rod", 25, 1.5), wavelength_nm=1064)
    with pytest.raises(MissingStudyInput, match="532 nm 的材料折射率"):
        propagate_sampled_field(source(), incompatible, layout_uid="train")


def test_cavity_launch_is_transmitted_pre_reflection_hot_mode():
    resonator = layout(
        {"uid": "hr", "name": "HR", "kind": "mirror"},
        space("front", 10), space("rod", 12, 1.82), space("rear", 58),
        {"uid": "oc", "name": "OC", "kind": "mirror", "radius_mm": 200},
        wavelength_nm=1064, mode="standing_wave",
    )
    cold = cavity_output_field(resonator, "rod", 0., 8., cells=256, spacing_mm=.0125, layout_uid="oscillator")
    hot = cavity_output_field(resonator, "rod", 2., 8., cells=256, spacing_mm=.0125, layout_uid="oscillator")
    assert hot.plane.element_uid == "oc" and hot.plane.z_mm == 80.
    assert hot.measurement()["radii_mm"]["tangential"] != cold.measurement()["radii_mm"]["tangential"]
    assert hot.measurement()["power_w"] == pytest.approx(8., rel=1e-7)
    profile = cavity_mode_profile(resonator, "rod", 2.)
    assert [profile[0]["z_mm"], profile[-1]["z_mm"]] == [0., 80.]
    assert profile[-1]["radii_mm"]["tangential"] == pytest.approx(
        hot.measurement()["radii_mm"]["tangential"], rel=1e-6)
    assert all(item["power_w"] is None for item in profile)
    amplitude = hot.array()[128, 128:145]
    x = (np.arange(17) + .5) * hot.spacing_mm
    coefficient = np.polyfit(x ** 2, np.unwrap(np.angle(amplitude)), 1)[0]
    # Incoming curvature follows the positive mirror radius. Applying the
    # reflection matrix would reverse this sign and create a false focus.
    assert math.pi / (.001064 * coefficient) == pytest.approx(200., rel=1e-5)
    with pytest.raises(MissingStudyInput, match="没有可发布"):
        cavity_output_field(resonator, "rod", 2., 0., cells=256, spacing_mm=.0125, layout_uid="oscillator")

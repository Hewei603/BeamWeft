"""Shared optical study catalog groups."""

STUDY_CATEGORIES = {
    "resonators_optics": {
        "analyze_cavity_misalignment", "analyze_optical_system", "analyze_observation_planes", "hermite_gaussian_cavity_mode",
        "propagate_paraxial_sections", "gaussian_fiber_injection", "solve_port_network",
        "spatial_port_field", "compare_section_modes", "compare_transverse_centers",
        "aligned_lens_power", "faraday_isolator", "principal_axis_transmission", "active_q_gate_transmission",
        "fiber_pump_imaging",
    },
    "thermo_and_laser_dynamics": {
        "radial_heat_balance", "side_cooled_crystal_response", "coupled_laser_scan", "lookup_laser_medium", "passive_q_switch",
        "scan_saved_thermal_cavity", "scan_bound_thermal_cavity", "search_coupled_laser_targets",
        "four_level_modal_gain", "measured_modal_gain", "absorbed_mode_area",
        "cw_roundtrip_balance", "cw_saturated_output", "active_q_switch", "frantz_nodvik_amplifier",
    },
    "nonlinear_and_raman": {
        "compute_phase_match", "lookup_nonlinear_crystal", "crystal_directional_conversion",
        "resolved_crystal_pulse", "single_pass_shg", "single_pass_sfg", "single_pass_raman",
        "single_pass_dfg_opa", "nanosecond_opo_model", "intracavity_shg_cw", "nonlinear_waveform_cascade",
    },
    "ultrafast": {"ultrafast_dispersion_compressor", "ultrafast_pulse_propagation"},
    "wave_ray_and_coatings": {
        "propagate_coherent_field", "sample_coherent_intensity_map", "lens_focal_intensity",
        "assemble_ray_bundle", "propagate_ray_bundle", "sample_phase_space_source",
        "compute_coating", "compare_pulse_surface_load",
    },
    "measurement_and_fitting": {
        "findlay_clay_analysis", "caird_analysis", "fit_beam_caustic", "predict_caustic_widths", "fit_power_curve",
        "measure_image_moments", "compare_intensity_maps", "fit_transverse_registration",
    },
    "full_chain_adapters": {
        "pump_budget_operating_points", "prepare_crystal_drive", "waveform_receiver_readout",
        "continuous_power_waveform", "transform_limited_input", "cw_traveling_amplifier",
    },
}


def study_category(name):
    for category, members in STUDY_CATEGORIES.items():
        if name in members:
            return category
    return "other"


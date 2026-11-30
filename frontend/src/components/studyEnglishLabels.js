// Presentation-only labels. Engineering keys and frozen schema documents remain unchanged.
import {englishStudyTerm} from './studyTerms.js';

const fields={
  layout:'Saved sequential resonator',gain_uid:'Gain medium in the saved layout',conditions:'Pump, Q switch, thermal boundaries and losses',
  operation:'Operating mode',pump_powers_w:'Incident pump operating points / W',pump_power_w:'Incident CW pump power / W',
  pump_nm:'Pump vacuum wavelength / nm',signal_nm:'Laser vacuum wavelength / nm',pump_radius_mm:'Pump 1/e² radius in crystal / mm',
  absorption_fraction:'Absorbed pump fraction',pump_mode_fraction:'Absorbed power fraction in effective mode volume',pump_yield:'Upper-level excitation quantum yield',
  emission_cm2:'Stimulated-emission cross section / cm²',lifetime_us:'Upper-level lifetime / µs',area_mm2:'Uniform effective mode area / mm²',
  ion_density_cm3:'Active ion density / cm⁻³',gain_length_mm:'Gain-medium length / mm',group_index:'Signal group index (photon lifetime)',
  cavity_optical_length_mm:'Single-pass cavity optical length / mm',output_coupler_transmission:'Output-coupler power transmission',output_transmission:'Output-coupler power transmission',
  roundtrip_passive_loss:'Other round-trip power loss',fluorescence_escape_fraction:'Unextracted excitation energy escaping as fluorescence',
  rod_radius_mm:'Rod outer radius / mm',conductivity_w_mk:'Thermal conductivity / W·m⁻¹·K⁻¹',cooling_w_m2k:'Side-wall heat-transfer coefficient / W·m⁻²·K⁻¹',
  coolant_k:'Coolant temperature / K',dn_dt_per_k:'Thermo-optic coefficient dn/dT / K⁻¹',expansion_per_k:'Free axial expansion coefficient / K⁻¹',stress_optic_per_k:'Calibrated effective stress-optic coefficient / K⁻¹',
  repetition_rate_hz:'Repetition rate / Hz',q_open_loss:'Q-switch open-state round-trip loss',q_closed_loss:'Q-switch closed-state round-trip loss',
  q_opening_ns:'Q-switch opening time / ns',q_hold_open_ns:'Low-loss hold time / ns',q_closing_ns:'Q-switch closing time / ns',
  spontaneous_beta:'Spontaneous-emission coupling to this mode',seed_photons:'Injected seed photons at each opening',max_periods:'Maximum steady-state periods',
  periodic_tolerance:'Periodic state and energy convergence tolerance',max_step_ns:'Maximum step during Q opening / ns',rtol:'ODE relative tolerance',verify_numerics:'Verify final cycle with halved time step',
  max_iterations:'Maximum thermal iterations per operating point',basis:'Operating conditions, sources and assumptions',
  waveform:'Upstream multi-frequency power waveform',stages:'Crystals in propagation order',ports:'Input and output channel identifiers',model:'Crystal process and material parameters',
  quasi_cw_basis:'Basis for quasi-CW approximation',full_period_ns:'Complete repetition period / ns (optional)',time_ns:'Time samples / ns',
  material:'Crystal / material identifier',parameter_basis:'Material-parameter sources and validity',polarization_basis:'Polarization, cut and effective-coefficient basis',
  length_mm:'Single-pass crystal length / mm',effective_area_mm2:'Constant effective cross-sectional area / mm²',temperature_c:'Crystal temperature / °C',
  valid_temperature_c:'Coefficient validity limits / °C',valid_wavelength_nm:'Parameter validity limits / nm',
  d_eff_pm_per_v:'Signed effective nonlinear coefficient d_eff / (pm/V)',qpm_wavevector_per_mm:'Signed QPM reciprocal vector / mm⁻¹',
  first_nm:'First input vacuum wavelength / nm',second_nm:'Second input vacuum wavelength / nm',fundamental_nm:'Fundamental vacuum wavelength / nm',
  first_w:'First input power / W',second_w:'Second input power / W',sum_seed_w:'Sum-frequency seed power / W',
  n_first:'First-mode effective refractive index',n_second:'Second-mode effective refractive index',n_sum:'Sum-frequency effective refractive index',
  n_fundamental:'Fundamental effective refractive index',n_harmonic:'Harmonic effective refractive index',
  first_loss_per_mm:'First-mode power absorption / mm⁻¹',second_loss_per_mm:'Second-mode power absorption / mm⁻¹',sum_loss_per_mm:'Sum-frequency power absorption / mm⁻¹',
  fundamental_loss_per_mm:'Fundamental power absorption / mm⁻¹',harmonic_loss_per_mm:'Harmonic power absorption / mm⁻¹',pump_loss_per_mm:'Pump power absorption / mm⁻¹',stokes_loss_per_mm:'Stokes power absorption / mm⁻¹',
  first_phase_rad:'First input phase / rad',second_phase_rad:'Second input phase / rad',sum_phase_rad:'Sum-frequency input phase / rad',
  raman_shift_cm1:'Selected Stokes Raman shift / cm⁻¹',gain_m_per_w:'Raman gain for this shift, polarization and temperature / (m/W)',samples:'Axial output sample count',
};
export const englishStudyTitle=englishStudyTerm;
export function englishInputTitle(name,title) {
  if(name==='relative_tolerance')return title==='热光焦度自洽残差容限'?'Thermal optical-power self-consistency tolerance':'Integration relative tolerance';
  return /[\u3400-\u9fff]/.test(title || '')?fields[name] || englishStudyTerm(title):title;
}

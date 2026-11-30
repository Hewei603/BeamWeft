# Four-level laser dynamics

`cw_saturated_output` and `active_q_switch` are versioned deterministic Studies. They are available through the same manual study catalogue and Agent `run_study` path. Both record their inputs, assumptions, outputs and solver receipt. Neither infers a pulse from a requested target or rescales a fixed template.

## Definitions and equations

The uniform effective gain volume is `area_mm2 * gain_length_mm`. `N` counts upper-level excitations in that volume; `S` counts photons in the cavity mode. The cavity is standing-wave, with single-pass optical length `Lopt` and round-trip time `tr=2 Lopt/c`.

```
k = 2 sigma / (A tr)
Rp = Pincident * absorption_fraction * pump_mode_fraction * pump_yield / (h nu_p)
dN/dt = Rp - N/tau - k N S
dS/dt = k N S - gamma(t) S + beta N/tau
gamma_out = -ln(1-Toutput)/tr
gamma_passive = -ln(1-Lpassive)/tr
gamma_Q(t) = -ln(1-LQ(t))/tr
gamma(t) = gamma_out + gamma_passive + gamma_Q(t)
Pout(t) = h nu_l gamma_out S(t)
```

The Q-switch schedule has a high-loss storage interval, a raised-cosine opening in logarithmic loss, a low-loss hold interval, and raised-cosine closing. `seed_photons` is injected once per opening; its energy is explicitly counted. With zero spontaneous coupling and zero injected seed, the exact zero-photon solution is retained and the result is `no_start`.

The CW solution clamps inversion at `Nthreshold=gamma/k` above threshold and obtains photon number from `S=(Rp-Nthreshold/tau)/gamma`. Below threshold it gives zero stimulated output and `N=Rp*tau`. An absolute pump power multiplied by a slope efficiency is never substituted for this threshold calculation.

For Q-switching, Radau integrates each gate phase separately. At least two successive complete periods must satisfy both the boundary-state and cycle-energy convergence tests. The final period is repeated with half the time step and one quarter the relative tolerance; energy, peak power and FWHM must change by less than 0.5%. Reaching the iteration limit or skipping this test returns `partial`. Peak power and the two half-height crossings come from dense interpolation of the accepted ODE solution. Multiple pulses are identified and do not publish a single-pulse energy or FWHM.

The original whole-cycle waveform is retained for energy integration and downstream nonlinear calculations. The default chart shows the pulse locally; independent charts show the whole period, inversion and round-trip loss. `power_waveform` has the reusable `laser.power-waveform` state contract with time in ns and wavelength-tagged power channels. CW output uses the standard wavelength-conditioned `OUTGOING_POWER` port. Q-switched average power has its own `laser.time-averaged-output-power` quantity and cannot be wired as CW instantaneous power.

## Energy accounting and limitations

The solver independently integrates output-coupling loss, passive loss, Q-switch loss, escaping spontaneous emission and stimulated-photon production. It checks these against excitation energy, injected seed and the change in stored excitation/photon energy. Quantum-defect power and absorption outside the modeled mode volume are separately reported. Fluorescence and cavity losses must not all be deposited into the laser crystal as heat without a separate radiative/deposition model.

The energy reference is one laser photon per effective stored excitation. This assigns fast pump/lower-level relaxation to the quantum-defect term; it does not predict a fluorescence spectrum or its time-resolved lattice heating. The model assumes fast lower-level relaxation, no reabsorption/upconversion, a uniform effective spatial mode, constant material coefficients and absorbed pumping, and negligible spatial hole burning. It cannot determine M², modal competition, nonuniform transient inversion, ultrashort pulse coherence, material damage or a real device's guaranteed performance. Population exceeding the supplied number of active ions is rejected; inversion exceeding 10% of that population is flagged for pump-saturation assessment. Gain above the closed-state hold-off limit is rejected rather than silently fabricating a Q-switched pulse. Pulse widths below three round trips are flagged as outside reliable mean-field resolution.

The default Nd:YAG values (808/1064 nm, emission cross-section 2.8e-19 cm², 230 us lifetime, 1.38e20 ions/cm³) are explicitly design assumptions at room temperature and approximately 1 at.% Nd. They are not measured data for an arbitrary supplied crystal. Other transitions/materials require their own effective spectroscopic inputs. In particular, different literature conventions for spectroscopic versus effective cross-section and inversion reduction cannot be mixed silently.

## Validation and sources

Tests cover an independent CW threshold/energy partition, a stored-energy Q-switch depletion root, whole-cycle energy conservation, exported-waveform integration and FWHM, step-size independence, no-start behavior, injected-seed energy, finite-period failure, invalid parameters, ion population and loss hold-off, registered Study history, wavelength matching and average-power type safety.

- [LASER COMPONENTS Nd:YAG material data](https://www.lasercomponents.com/fileadmin/user_upload/home/Datasheets/diverse-laser-optics/laser-rods-crystals/ndyagcry.pdf): representative cross-section and lifetime; batch values need measurement.
- [RP Photonics: doping concentration](https://www.rp-photonics.com/doping_concentration.html): conversion of approximately 1 at.% Nd:YAG to ion number density.
- [Degnan, IEEE JQE 25(2), 214-220 (1989)](https://zenodo.org/records/1261651/files/article.pdf): classical rapidly Q-switched mean-field equations, depletion relation and peak-power formulas. Its equation A.16 estimates pulse width as energy divided by peak power under a triangular-pulse approximation. This is not the exact waveform FWHM used by BeamWeft.

Numerical agreement with these equations validates the stated model, not an unmeasured physical laser or an independent LASCAD simulation.

## Thermal-loop prediction and final correction

For a Q-switch open/close window no longer than 2% of the repetition period, thermal root iterations use a cheap ideal instantaneous-pulse inversion map. With `n=N/Nthreshold`, `a=exp(-T/tau)` and `ninf=Rp tau/Nthreshold`, the periodic map is `ni=ninf(1-a)+a nf`, `ni-nf=ln(ni/nf)`. Its extracted energy is `Nthreshold h nu (ni-nf)`. The nontrivial depleted solution is solved in `ln(nf)`, retaining strongly depleted populations. Below threshold or without a photon start source, predicted extraction is zero. This map never supplies a published waveform, FWHM or pulse energy.

Each iteration explicitly identifies `thermal_root_prediction` versus `final_physics_correction` and its rate method. At the proposed thermal root, the full finite-switch periodic solver runs with the original time-step refinement and energy tolerances. The heat balance is recomputed from its actual stimulated output. A different physical root causes further full-physics thermal iterations; secant history from the approximate model is discarded at the transition. At least half the available iteration budget is reserved for this correction if the predictor has not already converged. For long switch windows, intermediate iterations retain the previous finite-switch coarse solver. No cached calculation replaces either stage.

Final rows retain the full rate convergence and half-step verification, along with counts of predictor and final evaluations. Acceptance remains the specified thermal residual, complete periodic convergence and original rate-equation energy/numerical gates. The model assumptions and input/output ports are unchanged.

## Prepared single-pass pulse amplifier

`frantz_nodvik_amplifier` accepts the same `laser.power-waveform` state as `active_q_switch` publishes. Its output connects directly to `nonlinear_waveform_cascade`. The frozen input includes gain at pulse arrival, effective area, wavelength-specific stimulated cross-section, upper and lower lifetimes, ion density and entrance/exit transmissions. Initial gain is an explicit prepared state; it is not inferred from a desired output or unmodeled pumping.

For a fast lower-level four-level transition with negligible decay during the pulse,

```
Es = h nu A / sigma
Eout(t) = Es ln[1 + G0 (exp(Ein(t)/Es) - 1)]
Pout(t) = Pin(t) G0 exp(Ein(t)/Es) / [1 + G0 (exp(Ein(t)/Es) - 1)]
Uinitial = Es ln(G0)
Uremaining = Uinitial - (Eout - Ein)
```

Entrance losses apply before the cumulative gain calculation; exit losses apply afterwards. Both are present in the energy ledger. Piecewise-linear input power is integrated exactly on each source interval. Adaptive output sampling keeps the sum of local energy quadrature errors below the specified tolerance, with a hard 4097-point/12-iteration limit. Unmet convergence is `partial`. There is no numerical rescaling of the pulse to enforce a target energy. A zero input remains zero because this model does not contain ASE.

The whole Q period contains near-dark intervals. Only tails with an amplified-energy bound below `2e-8` of incident energy are removed; their actual input energy is separately recorded as omitted tail energy. The initial gain refers to the retained pulse's arrival. The retained time span must be at most 1% of the upper lifetime; input and output equivalent widths `E/Ppeak` must exceed ten lower-level relaxation times. The latter is a screening condition, not a full dynamical population or intra-manifold model. The contract rejects explicit in-pulse pumping, repetition-rate reconstruction, multiple wavelengths, mismatched gain wavelength and unavailable ion populations. It publishes neither repetition-average power nor a prediction of gain recovery.

This is a single-pass scalar delayed-time model with uniform effective area. It omits spatial saturation, dispersion, nonlinear phase, ASE, damage, propagation delay and finite lower-state kinetics. Ultrafast, regenerative or repetitively replenished amplification needs an extended physical solver.

The analytic propagator follows [Frantz and Nodvik, J. Appl. Phys. 34, 2346–2349 (1963)](https://doi.org/10.1063/1.1702744). The original two-level saturation convention must not be substituted for the four-level `h nu / sigma` used here; the distinction and adaptation of saturation fluence are discussed in [NASA CR-178144, MOPA System Design](https://ntrs.nasa.gov/api/citations/19860020664/downloads/19860020664.pdf). Tests independently integrate `dg/dt = -(exp(g)-1) Pin/Es`, check weak-gain and fully depleted limits, account for losses and verify actual saved Q → amplifier → crystal record connections.

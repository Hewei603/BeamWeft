# Changelog

## 2.0.2 · Build 1

- Stage IDs assigned during compilation now persist across edits, saves and reloads. Use `stage_uids` for replacements and removal, including stages that expand into multiple layouts.
- Bench edits validate before commit and clear stale results. Invalid targets and ambiguous inputs fail explicitly. Exported state is detached from the live prescription.
- MCP reports individual probe readings for up to 12 planes per call and summarizes long scans. The Python API retains 64 planes. All 15 tools remain available.
- Corrected optical layout, viewer and export handling. See the [reproducible benchmarks](https://github.com/Tundracally/beamweft-benchmarks) for the numerical checks.

## 2.0.1 · Build 1 (Frameless Dark-Field Live Viewer, Publication Deliverables & Type-II Beam Continuity)

- **Frameless Dark-Field Headless Live Viewer & Deep-Space Optical Stage**: Redesigned the Headless `beamweft viewer` into a 100vw×100vh frameless optical companion for any external AI agent (Claude Code, Antigravity, Codex, WorkBuddy, DeepSeek Harness, Cursor) — floating anodized black breadboard over a lightweight camera-ray GLSL Milky Way starfield dissolving naturally into pitch black at the bottom, zero desktop chrome/box clutter.
- **Transparent Real-Time AI Telemetry & Instrumentation FX**: Added live SSE operation telemetry (`POST /api/event`, 20-step snapshot ring `GET /api/snapshot/<id>`, `GET /api/export.json`), top coherent scan thread while an agent works, non-humanoid overhead darkroom inspection spotlight, cascaded 3D beam ignition waves, **real 2D glowing intensity spots projected onto 3D terminal receiver glass plates**, bottom-left 3-line fading activity subtitles, bottom-center wavelength flow orbs, bottom-right multi-solve goal-convergence sparkline, and on-demand right-hand frosted `细节` diff drawer.
- **Publication-Grade Deliverables & 2D Stability Atlas**: Added 1-click white-paper vector `SVG`, `2× PNG` (light/dark), dense `w(z)` beam-radius vs axial coordinate `CSV` (ready for Origin / MATLAB / Python), Optical `BOM CSV`, standalone printable `HTML/PDF` engineering report, and 2D stability atlas heatmaps (`scan_parameter` optional 2nd axis). Exposed across Live Viewer UI, MCP (`bench_save_load` actions `export_profile`, `export_bom`, `export_report`), and CLI (`beamweft export`, `beamweft mcp config`).
- **Type-II Nonlinear Polarization Beam Continuity Fix**: Fixed `chainLab.js` omitting matched Type-II `-x`/`-y` orthogonal polarization pairs at identical wavelength/time/basis so 1064 nm beams propagate continuously across fold mirrors into KTP/LBO crystals in both 3D and 2D while preserving strict ambiguity rejection for unrelated channels.

## 2.0.0 · Build 5 (Unified Core, Headless CLI/MCP + Live 3D/2D Viewer & Desktop Overhaul)

- **Zero-Dependency Pure Physics Core (`beamweft-core`) & Self-Contained Wheel**: Decoupled `app/physics` and pure Pydantic schemas (`project_schema.py`, `chain_schema.py`) from FastAPI, SQLAlchemy, Pillow, and OpenPyXL. Ships a 2.39 MB cross-platform `beamweft-2.0.0-py3-none-any.whl` bundling `materials.json`, `laser_media.json`, built-in 355 nm demo, and compiled 3D/2D Live Viewer static assets (`scripts/build_wheel.py`), verified in a blank Python 3.14 clean-room venv.
- **Headless 15-Tool Atomic MCP + Real-Time 3D/2D SSE Live Viewer**: Consolidated 110 flat operations into 15 physics-intuitive atomic MCP tools with compact responses (no 100 KB context dumps), relevance-ranked multi-word OR search, dual `mcp` 1.x (`FastMCP`) / 2.x (`MCPServer`) support, one-command `beamweft mcp install --viewer` (with automatic `.bak` backups and malformed-JSON refusal), and zero-dependency stdlib HTTP+SSE `beamweft viewer --demo`.
- **Composite Crystal Thermal Boundary & Multi-Stage Compiler Fixes**: Added first-principles diffusion-bonded undoped endcap thermo-mechanical boundary modeling in `thermo_resonator.py` (quantifying `(n-1)α_T` end-face bulge suppression and axial heat-spreading length while preserving exact bare-rod compatibility). Fixed `chain_builder.py` bare `StopIteration`, `CONVERT` `relay_focal_mm` / 0 mm crystal collision / crystal labeling, coaxial `StagePump` entry through front mirrors and endcaps, and `stage_spatial.py` spectator polarization preservation.
- **Desktop Workbench Slimming & Visual Polish**: Retired unused Gen-1 SaaS routes (`admin`/`collaboration`/`evals`/`versioning`/`generation`), `commercial_license` middleware, legacy Gen-2 `app/design` / `DesignWorkspace`, duplicate `backend/batch/`, and regex-lock agent harness traps. Unified the UI into one Optical Bench with a 1–2 row top bar, single copper heatsink pedestal for bonded composite crystals, coaxial 3D end-pump rendering, independent vs. persistent `Shared Y scale` toggle in 2D, and always-visible 1-click MCP setup.

## 2.0.0 · Build 4

- Restored neutral charcoal dark theme and warm off-white Ceramic Light palette across desktop, launcher, and Docker builds.

## 2.0.0 · Build 2

- One Windows installer includes the desktop, the local workbench service, shared MCP access and a file-only batch interface. No separate Python environment is needed.
- Open the same saved project manually, with Weft Agent using a model API, or through your external MCP host. Watch operations on the canvas, inspect versions and keep unsaved edits.
- Focus on individual sections in 2D and 3D, move the observation probe independently, and reuse unaffected sections when recalculating. A full recalculation is available for comparison.
- Read workspace files on demand, expand the original tool records and set an optional per-turn input budget.

## 2.0.0 · Initial build

- Start with an empty bench, an independent pump or a custom source. Set the optics and their parameters individually. Inspect the layout in 3D and read beam sizes in 2D.
- Edit a local model or trace a system through multiple stages. Check the channels feeding each conversion, the receiver plane and the calculation status before comparing outputs.
- Follow Weft Agent's work in the conversation. Expand a reply to inspect the operations behind it, send a correction during a run, and reopen comparisons and reviews on the versions they evaluated.
- Enable a local workspace for an individual project. Archive selected measurements, export a component library snapshot and save reports or calculation records alongside the project. Archived inputs travel with an exported project. The local folder binding stays on the original computer.
- Pair the desktop release with Agent Toolkit 0.3.2. Both ship with the BeamWeft 2.0.0 engine.

## 1.9.9

- Improve material dispersion derivatives and pulse amplification near a steep saturation front. Keep temperature limits visible when reusing compressor outputs in receivers, searches, reassessments, tolerances and exports. Temperatures at or below absolute zero cannot be used for material calculations.
- Restore valid thick coating stacks and measured-curve lookups at grazing incidence. Reject incompatible power and coating units on import. Keep peak and average power distinct across connected studies.
- Protect project saves against conflicting writes and verify archived project contents before reuse. Keep local drafts and result views associated with their source revision.
- Add per-request Agent permissions, check project changes against the user's instructions and reject repeated tool calls with reused IDs. Select **Inspect only** for read-only review. Run-only tasks can still produce saved calculation results.
- Update the optical bench, SystemChain views, receiver diagnostics and report exports. Bundle Agent Toolkit 0.3.1 with the same engine and bound numerical worker threads by default in MCP.

## 1.9.2

- Preserve explicit material overrides across forms, saved thermal models and target searches. Clearing an override restores the selected material preset.
- Apply physical apertures consistently in cavity calculations and correct probe propagation around ring cavities. Keep crystal temperature extrapolation visible in single runs and Toolkit matrices, and prevent unsupported downstream use.
- Bind exports to the active optical view and calculation revision. Restore bypassed components only in the matching project and keep incomplete Agent runs identifiable.
- Keep inventory filters and results in sync. Distinguish missing coating data from bare surfaces and flag off-band or inconclusive specifications for measurement.
- Restore structured crystal cascade editing, improve project import and attachment indexing, and show label recognition failures beside the upload control.

## 2026-12-18 — Zero-Glue Agent Toolkit & Cheap-Model Eval Freeze (Waves 0–3)

- **Objective 8-Task Cheap-Model Eval Suite (`toolkit/evals/`)**: Added deterministic `tasks.json`, independent analytical reference generator (`build_reference.py`), and transcript-auditing grader (`grade.py`) targeting lightweight models (`flash_lite`, budget ≤ 3 discovery + ≤ 3 compute calls, 0 glue scripts, 0 unit slips).
  - **Before (Wave 0 Baseline)**: `0/8` fully passed (`2/8` numerically right, `110` discovery calls, `36` compute calls, `187` hand-written Python glue scripts / `2,036` lines).
  - **After (Waves 1–3 Freeze)**: **`8/8` fully passed** (`8/8` numerically right, `10` total discovery calls `-90.9%`, `9` total compute calls `-75.0%`, **`0` glue scripts / `0` lines `-100%`**, `0` unit slips).
- **Wave 1 — Interface Slimming & Self-Healing Contracts (`toolkit/runtime/schema_helpers.py`, `beamweft.py`, `SKILL.md`)**:
  - Removed duplicated `input_summary_spec` and added compact default `beamweft_schema` view (`scan_bound_thermal_cavity`: `84.8 KB → 8.3 KB`, `-90.2%`; `system_chain`: `46.7 KB → 4.7 KB`, `-89.9%`) plus verified runnable `minimal_example`s for all 65 registered studies and builtins (`system_chain_simple`, `study_matrix`, `render`).
  - Added self-healing Pydantic validation errors (`difflib` closest valid field + unit/fraction hints + runnable minimal example), silent-default audit (`defaults_used` + explicit warnings for omitted `operation='active_q'` and Nd:YAG defaults), non-blocking µm-in-mm unit warnings, compact stdout summaries (`summary_outputs` / trimmed `spatial`), and removed legacy commercial license MCP tools from open-source builds.
- **Wave 2 — Probes, Calibrated Media Presets, Fiber Imaging & Direct CSV Ingestion**:
  - Added hot-cavity `probe_positions_mm` to `coupled_laser_scan` and `scan_saved_thermal_cavity` outputting exact converged `w_t/w_s`, one-way & two-way circulating powers, peak irradiance, and `d90` (verified `< 1e-10` vs independent ABCD).
  - Enriched `laser_media.json` with literature-sourced anisotropic thermo-optic cards (`Nd:YVO4 (a-cut, 1 at%, π/σ)`, `Nd:YAG`, `Nd:YLF`, `Yb:YAG`, `Yb:KGW`, `Ti:Sapphire`, etc.) and wired `medium_preset` into thermal, CW, active-Q, and passive-Q studies (explicit user values always override presets).
  - Registered `fiber_pump_imaging` wrapping desktop `design/assessment.py::pump_prediction` (bit-exact parity).
  - Added strict named-header CSV ingestion (`data_file`, auto-skipping `index` columns and converting `_mW`/`_um` units, refusing ambiguous headers) to `fit_power_curve` and `fit_beam_caustic`.
- **Wave 3 — Batch Matrix, Overlay Rendering & Thermal Misalignment**:
  - Added `beamweft_matrix` (`toolkit/runtime/batch_tools.py`) for generic 1D/2D parameter sweeps over any registered study (JSON matrices, Markdown tables, publication SVG/PNG comparison charts).
  - Added `beamweft_render --kind overlay --measured-csv` for multi-curve simulation + measured CSV scatter overlays with exact `RMSE`, `MAE`, `R²`, and `mean_ratio` (`overlay.png` + `overlay.svg`).
  - Extended `analyze_cavity_misalignment` to accept `thermal_cavity`, `from_thermal_run`, `thermal_focal_mm`, `tilt_t_mrad`, and arbitrary `probe_positions_mm`, and documented the verified `clear_aperture` thermal-loss boundary in `physics-boundaries.md`.
- **Field-Test Polish & Intracavity Hard-Aperture Diffraction Mode Selection**:
  - **Unambiguous Probe Diameters**: `intracavity_probes` now outputs `d90_encircled_um` ($\sqrt{2\ln 10}\,w$, 90% encircled energy, alias `d90_um`), `d_90pct_peak_um` ($\sqrt{-2\ln 0.90}\,w$, width at 90% peak irradiance, SP2 convention), `d_fwhm_um`, and `d_1e2_um`.
  - **Material Provenance Write-Back**: `coupled_laser_scan`, `scan_saved_thermal_cavity`, `cw_saturated_output`, `active_q_switch`, and `passive_q_switch` now record top-level `medium_preset`, full `resolved_material.constants_used`, and `medium_preset_applied.constants_used` in `result.json`.
  - **Ergonomic Render & Overlay**: `beamweft_render` and `from_thermal_run` auto-descend into unique `study-*`/`run-*`/`scan-*`/`chain-*`/`matrix-*` child folders; `overlay` unifies direct `result.json` paths and shorthand `sim_x="pump_w", sim_y="output_w"`.
  - **Multi-Metric Matrix Charts & Publication `intensity.png` + Thermal Layouts**: `beamweft_matrix` now maps JSON paths to friendly physical axis labels (plus optional `x_label`/`y_label`/`y_labels`) and renders combined multi-panel + individual per-metric SVG/PNG charts; `intensity.png` now masks non-finite rod exterior pixels properly and renders with matplotlib title, physical axes, ticks, and colorbar; `coupled_laser_scan`, `scan_saved_thermal_cavity`, and `fiber_pump_imaging` now export hot-cavity layouts (`layout.svg` + editable `OpticalProject` in `project.beamweft`) and support `beamweft_render(kind="layout"|"profile"|"overview")`.
  - **Intracavity Hard-Aperture Diffraction Mode Selection**: Added `intracavity_apertures: [{z_mm, diameter_mm, name}]` (plus optional `apply_aperture_loss_to_power`) to `CoupledLaserScan`/`RodLaserConditions` with an exact orthonormal generalized Laguerre–Gaussian ($\ell=0,1$) Fox–Li round-trip eigenmode solver (`aperture_diffraction_discrimination`), cross-checked to `< 3e-4` against the exact Slepian (1964) circular confocal Hankel integral equation.

## 2026-12-13 — Free Optical Bench, Commercial Palette & Dual-Theme Overhaul

- **Unified Free Optical Bench (`自由实验台`) & Multi-Stage Launchpad (`多级整机`)**: Simplified navigation, added 1-click `+ 泵浦耦合` front 808 nm pump arm attachment directly on any bench, replaced empty multi-stage canvas with a clean launchpad (zero phantom pump node, 1-click import from Free Bench as Stage 1), and made `＋ 新建工程` open immediately with inline title renaming.
- **Visual 6-Category Optical Device Catalog, 5 Templates & Reusable Modules**: Replaced raw `<select>` insertion with a searchable 27-optic visual palette (`OpticCatalogPalette`), 5 ready-to-run laser templates, and local reusable custom module saving (`我的组合`).
- **Continuous Scrub-Bar Controls & Lab Gestures**: Added dual-mode scrubbable numeric bars (`↔` horizontal drag + hairline slider + exact typing), unlocked M1 first-mirror spacing adjustment, added 1-click element bypass/restore (`⊘ 旁路移出`), `Ctrl+D` duplicate, 1D/2D scan click-to-apply, and automatic viewport re-framing from sub-mm microchip cavities to multi-meter relays.
- **Ceramic Light & Obsidian Dark Balance + Local-First UX**: Removed global red error banners when optional AI/Codex CLI is unconfigured, balanced Ceramic Light contrast across buttons/panels/selects/power readouts, eliminated dark↔light switch flicker, and validated across 274 frontend tests + freehand multi-case browser audits.

## 1.9.1 — 2026-11-22

- Use BeamWeft for the application, launch and update scripts, documentation, and Windows distribution.
- Save new portable projects as `.beamweft`. Earlier project files can be opened and saved as a new BeamWeft file.
- New desktop libraries use `BeamWeft-Data`. The launcher discovers an existing library when upgrading.

## 1.9.0 — 2026-11-22

The Windows launcher is `Launch-BeamWeft.bat`. Existing projects and laboratory libraries can be opened.

- Continue editing an Agent-built optical layout directly on the canvas. A project with one saved alternative and no main revision opens that design. Projects with parallel alternatives offer a choice. Archived replies open the exact revision used at the time, and a new Agent question can use the experimenter's unsaved canvas.

- Case originals retain their identities across deletion, import and concurrent uploads. Researchers can verify the bytes behind a result, restore a matching backup in place, and resume interrupted folder uploads. Agent reports link unsuccessful readings to their diagnostic records.

- The API accepts `X-BeamWeft-API-Key` and the original header for existing clients.
- The optical editor supports undo and redo across saves on the current branch. An entire pointer gesture or focused parameter edit is reversible in one step. Adopting a trial or replacing a stock component preserves subsequent local edits, including when the server responds after the user has left the workbench.
- Manual and Agent workflows can propagate registered incoherent source bounds or weighted rays through single-pass layouts. Ray tables retain their original columns, incident radiant power and row correspondence. Spatial and angular acceptance can be evaluated together at a receiver. Owned lenses with unknown glass keep their focal length unresolved, and a missing fiber core size or NA no longer silently supplies a beam envelope.
- Users and the Agent can compare camera measurements with saved predictions or other acquisitions on calibrated coordinates. The comparison integrates the reference over detector cells and reports common coverage, centroid shifts and signed residuals. Camera extraction preserves instrument codes and the original sensor axes.
- A stored optical project can supply the path from a known source to a named observation plane even when a later component lacks data. The bench and Agent use the same local prescription. Comparing candidates retains the full experimental layout and identifies changes in where a parameter or reference plane comes from.
- Reopening an interrupted task shows its saved tool calls and identifies the source of any final answer. Local processes sharing a database can check whether the original executor still owns a task before marking it interrupted.

- Users and the Agent can continue a paraxial beam from an interior material plane through homogeneous media and coaxial refracting surfaces. A measured caustic can supply one registered transverse axis.
- Scalar Fresnel propagation v2 publishes the field after an aperture, including its transverse phase and cumulative clipping losses. A new calculation can reuse a compatible historical method's frozen inputs and cite the original run.
- Complex results load individual published quantities on demand. Simple structured plugin parameters can be edited with ordinary form controls. Missing material indices now appear as unknown throughout the project overview.

## 1.8.0 — 2026-11-03 maintenance baseline

The owner reserved 2.0 for a later third review and major optimization. The runtime and package identifiers at this maintenance baseline were 1.8.0. Earlier 2.0/v3.x development records remain available.

- Preserve the latest generic component editing/replacement, experiment context, project revision and saved analysis workflows. Add the general-purpose product constraint to project guidance.
- Preserve signed mirror curvature; reject malformed/non-finite measurement rows with line numbers; normalize explicitly configured coating percentages and power units; reject nonphysical passive-loss fits as inapplicable.
- Require a reviewer/admin to clear an existing damage state, including during return. Returning without changing condition preserves that state.
- Preserve composer and project drafts across case/workbench tabs; append contextual prompts without overwriting text or mixing project versions. Warn before closing a page with edited text/model data.
- Keep successful saves/replacements visible when a subsequent read fails. Isolate optional case-resource failures, expose project retry, and distinguish unknown inventory loan state from an empty list.
- Add an explicit return dialog, direct evidence navigation, keyboard-accessible workbench upload, graph reload retry, responsive navigation, consistent case fields and higher-contrast primary controls.
- Validate 643 backend tests (2 PostgreSQL tests skipped), 3 frontend draft-contract tests, ESLint, production build and isolated browser workflows. The browser Agent provider is scripted; numerical kernels are real.

## Historical development milestones

Historical development label, superseded by the current 1.8.0 maintenance baseline; retained without rewriting its original evidence.

The release consolidates the task-led Agent, editable optical engineering, Codex subscription transport, scientific visualization and daily-workflow repairs. Backend, frontend handshake and frontend package versions are 2.0.0. Earlier v3.x labels below describe unpublished development milestones, not released Git tags.

- Added a homepage API Key / Codex exec connection selector. Codex exec reuses the backend host's ChatGPT CLI sign-in, defaults to GPT-6.1 Sol, and supports existing chat, image intake, plans, reports, memory summaries and the iterative workbench tool loop. Structured CLI actions are validated and executed by the workbench tools. Added sign-in status, a real connection test, timeouts, readable subscription errors and subscription-aware usage accounting. Saved API profiles remain available when switching back. See docs/CODEX_EXEC.md.
- Added physical-position field-radius/envelope plots, selectable Gaussian cross sections, radius/diameter and unit controls, medium/active-region shading, and CSV/SVG/PNG exports. Workbench scenarios and two-parameter stability maps have descriptive axes, units and explicit calculation boundaries; engineering results can use the full page width.
- Current optical projects now take precedence over obsolete specialized designs in plans/reports and the case overview, while historical records remain available. Agent completion refreshes case artifacts without discarding an in-progress conversation.

- Published the real-case acceptance report, optical figures, editable model and raw numerical evidence in the historical source tree. Maximum-power optimization remains explicitly incomplete because the current ABCD tool lacks the required gain/power solver and measured constraints.
- Fixed clean-environment release checks: CI fetches a pinned upstream Rezonator calculation oracle without bundling it in the product; local cross-checks explicitly skip when the optional checkout is absent. Bare PostgreSQL URLs now select the installed psycopg2 driver consistently in the app and Alembic.

## Development milestones included in 2.0

- v3.4 adds versioned, editable optical projects with owned-part locks, physical element tables, T/S radius and wavefront plots, JSON/SVG export, and saved two-parameter stability maps. Agent tools read, create, revise and import these projects; saves retain earlier revisions and detect stale edits.
- General optics now supports normal-incidence thick lenses, focusing quadratic GRIN, real symplectic custom T/S ABCD matrices, and single-pass equivalent M². Measured-caustic fitting returns waist, divergence and equivalent M². Standing-wave return propagation handles asymmetric thick optics.
- Fixed mirror roles: concave input M1 and flat output M2 are modeled without swapping. Owned mirrors stay fixed; unknown transmission stays unknown. Curved-input refraction remains excluded from pump placement until substrate data is supplied. The runtime is Python/NumPy, not a full Rezonator C++ port or power/thermal-field solver.

- v3.3 makes the primary experiment workspace a task-led, iterative Agent: native model tool calls, typed execution feedback, error repair, preserved partial results and actionable questions that can be answered in the same conversation. The configured GPT-6.1 Sol uses Responses tool calling; Rezonator is an interchangeable capability, not a hard-coded application workflow.
- Added a general ordered optical-system adapter for single-pass, standing-wave and coplanar ring models, T/S beam profiles, analytic waist sampling and bounded parameter scans. Added Agent access to actual inventory, attachments, saved calculations, literature, phase matching, coating evaluation and measured-power fitting. The specialized plane-concave designer remains an optional tool with its existing detailed visualization.
- Added a task/results/tool-trace UI, readable Markdown reports, structured measurement guidance, exports, stop/continue behavior and native provider accounting. Old workflows remain explicitly labeled for compatibility. Runtime optical calculations are Python/NumPy ABCD; no Rezonator C++ executable is invoked.

- v3.2 replaces the overview envelopes with a scientific optical analysis bench: zoom/pan, physical axes, radius/diameter and unit selection, caustic and wavefront plots, crystal boundaries, analytic waists, Rayleigh lengths, precise ABCD cursor values, and raw CSV / SVG / PNG exports. Plotting is lazy-loaded.
- M2 spacing and thermal-lens previews now recompute the saved design directly through read-only physics endpoints without invoking the LLM. Piecewise q propagation retains both sides of interfaces/lenses and adaptively resolves narrow pump waists. Unstable cavities return no fabricated eigenmode; stability scans preserve unclipped numerical values. The current model remains scalar and axisymmetric (T=S), not complete Rezonator feature parity.

- v3.1 connects title/description, owned optics, inventory bindings and fixed positions to the numerical design search. R-only lenses use an explicit N-BK7 assumption; unknown core/NA no longer blocks geometrical placement. Missing parts become proposed specifications rather than fabricated user facts.
- Added 1 mm M2 rear-face distance scans, cold-cavity and thermal-scenario stability curves, direct placement cards, an editable constraint panel, whole-path component sourcing, and deterministic Rezonator 2 cold-cavity export. Cross-checked exported matrices and mode sizes against the bundled Rezonator reference calculations. The runtime remains the Python ABCD implementation.
- Search now scores all admissible grid points before pruning, including the exact thermal-lens trace. Fixed constraints are enforced, incompatible placements are explained, and nominal fiber markings cannot silently become measured beam sizes or an output-power optimum.
- Rebuilt experiment planning as the v3.0 conversational design workspace: title/notes case creation, image-backed requirement intake, persisted background runs, editable follow-up requirements, version history, candidate comparison, beam envelopes, component coordinates and CSV exports.
- Added deterministic end-pumped plane-concave cavity design with composite-crystal optical length, active-section threshold gain, bounded thermal-lens scenarios, fiber imaging, and inventory matching by coating, curvature, quantity and condition. R50 is not f50 and AR880 is not AR808. Output power and optimal output coupling are not invented.
- Grounded subsequent reports in the latest engineering design and retained previous versions when a provider call fails. Existing cases and generated artifacts remain compatible; no schema migration is required.

- Added homepage Agent configuration (v2.3.0): choose a provider/model, enter a hidden-by-default API key, and optionally customize compatible API endpoints. Settings apply to subsequent AI requests immediately and persist across restarts; saved keys are never returned to the browser, and blank keys preserve existing credentials.
- Fixed the v2.2.1 daily-workflow defects: same-file inventory refresh preserves item IDs, manual condition and returned-loan history; removed rows with history remain at zero stock, and ambiguous identity changes roll back with a clear conflict message.
- Plans, troubleshooting and reports now retrieve evidence before model generation and persist the same citation set. Model context includes recorded measurements, conclusions and completed module results, and two-tier retrieval respects the requested result limit.
- Legacy upload migration now repairs persisted attachment, module-file and knowledge-source paths, including already-migrated databases launched from a new checkout. Repairs retain a pre-change SQLite backup and only point to existing matching files.
- Agent literature and physics tools yield the event loop while keeping database writes on the request thread. Restoring a chat from another case now preserves its history and continues the same session; case/session selectors are locked while a reply is running.

- Added literature search (v2.2.0) with three entries — a standalone 文献检索 page (`POST /api/literature/search`), a `literature_search` case module, and an agent chat mode — backed by one deterministic service over keyless OpenAlex + arXiv: DOI/title dedup, honest statuses (per-source failure notes, `failed` instead of silently-empty, Chinese `needs_input` naming the missing field), BibTeX export, and an explicit "metadata + abstracts only, no full texts were read" disclaimer. Archived module results index into case RAG so plans/reports can cite them. Chat queries derive the search terms deterministically from the sentence (asking words stripped) or the case's physics parameters.
- Fixed `generated_content_id` never persisting into any module's stored `result_json`: the run endpoint mutated the same dict object it had already assigned, which SQLAlchemy's JSON column change detection cannot see.

- Fixed the stale-backend deployment gap: the launcher now takes over ports held by earlier workbench processes, `/health` reports the app version, and the frontend shows a Chinese "restart the launcher" banner on version mismatch (`tests/test_version_handshake.py` pins the three version strings together).
- Integrated crystal cut-angle matching into the L1 inventory evaluator (`phase_match` requirement: per-material phase-match angle vs labelled cut, three-state with 180°−θ equivalence) and added a "nonlinear crystal (cut angle)" mode to the inventory match form.
- Added a full-BOM export (`/api/cases/{id}/components/bom.csv`, Chinese headers, owned parts included) for the teardown 泵表 deliverable; both component CSVs now carry a UTF-8 BOM so Excel renders Chinese correctly.
- Closed real-workbook geometry parsing gaps (lens focal lengths `F=300mm/f=250 mm/F100` into a new `focal_length_mm` field + migration 0010, `Φ25*5mm` diameter×thickness, `D>18mm` lower bounds); geometry cells that still parse to nothing now downgrade the row to the review queue with a "几何列未解析" note instead of vanishing.
- Replaced the raw-JSON module run config with typed per-module Chinese forms (cavity design / phase match / coating / power curve / stability); the JSON textarea remains as an advanced override.

- Added an MIT `LICENSE` file for open-source distribution.
- Added a public synthetic RAG eval JSONL example and wired its format check into the local acceptance script.
- Added configurable score/margin abstention settings for ambiguous retrieval results.
- Added strict JSONL eval row validation, private eval path containment checks, and CI backend acceptance extras.
- Added CLI acceptance thresholds for authorized RAG eval holdout runs.
- Added a final acceptance audit script for local, hosted CI, and private eval gates.
- Updated local acceptance evidence to `161 passed, 2 skipped`.
- Added project-level ACL helpers and enforced case access across case, knowledge, attachment, generation, and Agent APIs.
- Added pre-retrieval RAG filtering so case-specific chunks are not returned to unauthorized users.
- Aligned pgvector defaults with the example dense embedding model dimension.
- Added explicit pgvector embedding dimension validation.
- Added CI for backend tests and frontend builds.
- Added contribution, security, and code of conduct documentation.
- Added JSONL RAG eval loading, positive/negative retrieval metrics, private dataset eval endpoint, and threshold tuning scripts.
- Added case module ACL coverage so module files, analysis runs, and component/procurement items follow case permissions.
- Added authorized lab document import workflow, deployment/RAG operations documentation, and Docker health checks.
- Made the pgvector migration dialect-aware so local SQLite Alembic upgrades remain valid while PostgreSQL uses pgvector.
- Added an enterprise acceptance matrix, CI pgvector integration job, Chroma dense retrieval coverage, and enabled-reranker coverage.
- Split optional sentence-transformers dependencies into `requirements-ml.txt` and added a backend `.dockerignore` for lean Docker builds.
- Added issue/PR templates and a local `acceptance_check.py` script.
- Verified Docker Compose startup and live pgvector integration locally.

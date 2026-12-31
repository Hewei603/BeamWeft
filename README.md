# BeamWeft 2.0.1

**English** · [简体中文](READMEcn.md)

An open-source, deterministic laser & optical system simulation toolkit — combining resonator ABCD propagation, end-pumped thermal cavities (with diffusion-bonded composite crystal endcaps), CW/Q-switch/MOPA rate equations, nonlinear crystal phase matching (SHG/SFG/THG/DFG/OPA/OPO/Raman + 2D spatial walkoff), and thin-film TMM coatings on **one unified 3D/2D Optical Bench**.

[Download Windows x64 Installer](https://github.com/Tundracally/BeamWeft/releases/latest/download/BeamWeft-Setup-x64.exe) · [PyPI (`pip install beamweft`)](https://pypi.org/project/beamweft/) · [Release Notes & SHA-256](https://github.com/Tundracally/BeamWeft/releases/latest) · [Website](https://beamweft.com/?lang=en) · [Documentation](https://beamweft.com/docs/?lang=en)

**One unified physics core (`beamweft-core`), two streamlined ways to run:**
1. **Headless CLI + 15-Tool MCP + Live 3D/2D Viewer** (Windows / macOS / Linux, Python 3.11+, 2.39 MB wheel, only 5 runtime deps: `numpy`, `scipy`, `pydantic`, `mpmath`, `mcp`). Ideal for **Claude Code / Antigravity / Cursor / Windsurf** and automated Python/CI workflows.
2. **Desktop Workbench** (Windows x64 `BeamWeft-Setup-x64.exe`, Docker, or local source). Full offline interactive workbench with Weft Agent, inventory management, `.beamweft` portable projects, and bundled `BeamWeft-MCP.exe`.

---

## Quickstart A · Headless CLI, 15-Tool MCP & Live 3D/2D Viewer (Cross-Platform)

Requires Python 3.11+ (no Node.js, no SQLite, no FastAPI required):

```bash
# Install from PyPI (2.39 MB self-contained wheel bundling the 3D/2D Live Viewer & 355 nm demo)
pip install beamweft
# Or try instantly without a global install:
# uvx beamweft viewer --demo

# 1) Verify installation
beamweft --version
beamweft info

# 2) Launch the built-in 355 nm composite-crystal active Q-switch THG demo in 3D/2D Live Viewer
beamweft viewer --demo

# 3) Connect Claude Code / Antigravity / Cursor / Windsurf in one command (creates .bak backup, never corrupts broken JSON)
beamweft mcp status
beamweft mcp install --viewer

# 4) Solve any saved .beamweft.json headlessly in CLI / CI and export deliverables
beamweft solve my_laser.beamweft.json --out summary.json
beamweft export my_laser.beamweft.json --profile wz.csv --bom bom.csv --report report.html
beamweft mcp config                  # Universal JSON / Codex TOML snippet for any MCP agent
```

When any external AI agent (Claude Code, Antigravity, Codex, WorkBuddy, DeepSeek Harness, Cursor) calls `bench_create`, `bench_add_stage`, `bench_solve`, `probe_bench`, or `scan_parameter` over MCP, the frameless dark-field **Live 3D/2D Viewer** (`http://127.0.0.1:8765`) updates in real time over SSE — showing a floating anodized black optical bench over a procedural deep-space Milky Way starfield, cascaded 3D beam ignition waves, glowing 2D spots projected directly onto 3D receiver glass plates, bottom-left live activity subtitles, a goal-convergence sparkline, a 2D stability atlas oscilloscope, and 1-click publication exports (`White SVG`, `2× PNG`, `w(z) CSV`, `BOM CSV`, `HTML/PDF Report`).

See [MCP & Headless Guide](docs/MCP.md) for all 15 atomic MCP tools, `--dry-run`, and Python API examples.

---

## Quickstart B · Desktop Workbench (Windows x64 / Source / Docker)

### Windows x64 Native Installer

1. Download [`BeamWeft-Setup-x64.exe`](https://github.com/Tundracally/BeamWeft/releases/latest/download/BeamWeft-Setup-x64.exe) and verify its SHA-256 against [`SHA256SUMS.txt`](https://github.com/Tundracally/BeamWeft/releases/latest):
   ```powershell
   Get-FileHash -Algorithm SHA256 .\BeamWeft-Setup-x64.exe
   ```
2. Run the installer and launch **BeamWeft** from the Start menu. Manual modeling and all physics solvers work completely offline without any API key.
3. To connect external MCP hosts to the shared live Desktop database, open **Model Settings → External Agent · MCP** in the app or run:
   ```powershell
   & "$env:LOCALAPPDATA\Programs\BeamWeft\BeamWeft-MCP.exe" --config
   & "$env:LOCALAPPDATA\Programs\BeamWeft\BeamWeft-MCP.exe" --register claude   # or: --register codex
   ```

### One system, two views

Use **3D** to verify source, mirrors, bonded composite crystals, folding geometry, and observation planes on a dark optical breadboard.

![BeamWeft 3D optical table showing a pumped Yb:YAG laser and its output path](docs/images/2.0/system-3d.png)

Switch to **2D** to inspect beam radii stage by stage, toggle between independent and shared Y-axis scaling, select optics, and inspect receiver spot heatmaps.

![The same multi-stage system in the 2D optical view](docs/images/2.0/system-2d.png)

[Open the Yb:YAG project](examples/v2/Yb-YAG-1030.beamweft) · [Open the 800 nm Ti:sapphire Z cavity](examples/v2/Ti-Sapphire-800.beamweft)

### Work with Weft Agent (Optional)

Open the right-hand **Weft Agent** panel, configure [a model API](docs/MODEL_API.md), attach lab spreadsheets or notes (`+ → Workspace`), and ask the Agent to run coupled studies or inspect calculations directly against your saved revisions.

![Weft Agent conversation beside the working optical model](docs/images/2.0/weft-agent.png)

---

## Physics Scope & Honest Boundaries

BeamWeft 2.0 unifies the core workflows typically split across resonator ABCD tools, thermal-cavity tools, nonlinear crystal calculators, rate-equation scripts, and thin-film TMM evaluators:

| Domain | Models & Solvers |
| --- | --- |
| **Beam & Resonators** | Gaussian ABCD propagation (standing-wave, ring, single-pass), oblique T/S astigmatism, 1D/2D stability scans, mirror tilt/decenter misalignment |
| **End-Pumped Thermal Cavities** | Fiber NA / $M^2$ pump coupling, radial & axial conduction, **diffusion-bonded composite crystal endcap boundary (`(n-1)α_T` bulge suppression)**, self-consistent hot-cavity eigenmode, mode overlap & $M^2$ estimate |
| **Laser Dynamics & Ultrafast** | CW gain saturation (4-level & quasi-3-level), active Q-switching, passive Q-switching (saturable absorber), Frantz–Nodvik pulse amplification, grating/prism/chirped-mirror GDD/TOD compression |
| **Nonlinear Optics & Spatial Fields** | Sellmeier dispersion (`KTP`, `LBO`, `BBO`, `BiBO`, `KDP`, `DKDP`, `MgO:PPLN`, `KGW`, `ZGP`, etc.), SHG/SFG/THG/4HG/DFG/OPA/OPO/Raman phase matching, cascade efficiency, **2D split-step spatial walkoff & receiver intensity heatmaps** |
| **Thin-Film Coatings & Measurements** | 80-digit `mpmath` TMM characteristic matrix (`s`/`p`/`avg`, arbitrary AOI, R/T/A/GD/GDD/TOD), measured curve interpolation, ISO 11146 $M^2$ caustic fitting, camera D4σ moments & fiber injection |

*Boundaries*: BeamWeft focuses on laser resonators, coupled nonlinear systems, and paraxial/scalar fields — it is not a wide-field imaging lens optimizer (Zemax/CODE V), general 3D FEA stress solver (COMSOL/ANSYS), inverse coating synthesizer (TFCalc/OptiLayer), or nanophotonic FDTD solver.

[Model assumptions and limits](docs/WORKBENCH.md) · [Solver Reference](https://beamweft.com/docs/solvers/?lang=en) · [Numerical Benchmarks](https://github.com/Tundracally/beamweft-benchmarks)

---

## Deploy from Source or Docker

Full deployment, authentication, backup, and CI acceptance instructions are in **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**.

### 1. Editable Headless / Core Install (Windows / macOS / Linux)

```bash
git clone https://github.com/Tundracally/BeamWeft.git
cd BeamWeft
pip install -e .
beamweft viewer --demo
```

### 2. Full Desktop Workbench from Source (Windows)

Install Python 3.11+ and Node.js 22.12+, then run:

```powershell
git clone https://github.com/Tundracally/BeamWeft.git
cd BeamWeft
.\Launch-BeamWeft.bat
```

### 3. Docker Compose (Production Web Deployment)

```bash
docker compose up -d --build
# Frontend: http://127.0.0.1:5173  |  Backend API: http://127.0.0.1:8000/docs
```

### 4. Local Verification & Wheel Packaging

```powershell
# Backend lint & tests
cd backend
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m ruff check .
.\.venv\Scripts\python.exe -m pytest tests -q

# Frontend lint, tests & dual-entry build (index.html + viewer.html)
cd ..\frontend
npm ci
npm run lint
npm test
npm run build

# Build self-contained Headless wheel (bundles viewer.html + assets + physics datasets)
cd ..
.\backend\.venv\Scripts\python.exe scripts\build_wheel.py --out dist
```

[Architecture & Source Map](docs/ARCHITECTURE.md) · [Deployment Guide](docs/DEPLOYMENT.md) · [MCP & Headless Guide](docs/MCP.md) · [User Guide (ZH)](docs/GUIDE_V2.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

Released under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution.

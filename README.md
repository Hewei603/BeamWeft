# BeamWeft 2.0.0

**English** · [简体中文](READMEcn.md)

An open-source optical workbench for designing laser systems, checking resonators and fitting measurements. Place components on a 3D table, inspect beam radii in 2D, or ask Weft Agent to run a study in the same project. You can use the optical bench and the physics engine offline without an AI model.

[Download for Windows x64](https://github.com/Tundracally/BeamWeft/releases/latest/download/BeamWeft-Setup-x64.exe) · [Release notes & checksums](https://github.com/Tundracally/BeamWeft/releases/latest) · [Website](https://beamweft.com/?lang=en) · [Documentation](https://beamweft.com/docs/?lang=en) · [External agents over MCP](#connect-an-external-agent-over-mcp)

**One installation, three ways to work.** Open an example and simulate offline, configure a model API for Weft Agent, or connect Codex or Claude Code over MCP. All three use the same saved projects and local optics engine.

## One system, two views

Use **3D** to see where the source, mirrors, gain medium and observation plane sit relative to one another. The example follows a 940 nm pump into a Yb:YAG laser operating at 1030 nm.

![BeamWeft 3D optical table showing a pumped Yb:YAG laser and its output path](docs/images/2.0/system-3d.png)

Switch to **2D** to follow the same system stage by stage. Check the beam envelope, select an optic and inspect the numerical results at a specific plane. A multi-stage project records which output feeds each subsequent calculation.

![The same multi-stage system in the 2D optical view](docs/images/2.0/system-2d.png)

[Open the Yb:YAG project](examples/v2/Yb-YAG-1030.beamweft) · With a 35 W source and two pump lenses, the simulated continuous-wave output is 3.58 W. The header shows 3.58 nJ integrated over a 1 ns sampling window. This model has no pulse train.

Check the 1∶1 relay by comparing tangential and sagittal second-moment radii (D4σ/2) at the near field and image plane. Both planes give approximately 417 µm and 444 µm respectively.

Switch between the full system and individual sections in 2D or 3D. The model stays connected. Moving a probe samples a different plane. Dragging a propagation endpoint changes the model. The solver reuses unchanged upstream work where possible. Use **Recompute all** to check the entire system independently.

## Just the resonator

Start with mirrors and the distances between them. Choose a wavelength and check the cold-cavity stability and mode size. Change a radius of curvature or scan a separation to see how much room you have for adjustment. A pump model is optional for this calculation. Predicting threshold or output power requires gain and loss data.

![Standalone resonator analysis with its computed mode envelope](docs/images/2.0/cavity.png)

[Open the 800 nm Ti:sapphire Z cavity](examples/v2/Ti-Sapphire-800.beamweft) · The smallest tangential and sagittal waist radii in this four-mirror cold cavity are 31.87 µm and 31.44 µm. The two waists occur at slightly different positions.

## Work with Weft Agent

Use **+** to attach files or reference archived results. Task settings are optional. The workbench tracks usage and loads older records on demand. You can set a token budget for a single task, including reviews and retries. Open the task history to inspect usage and saved steps.

Open the right-hand conversation and select **+ → Workspace** to enable a project folder on the local desktop. Add measurements, notes or a component library snapshot. Ask the Agent to use the files, run a calculation and save a report. The conversation links back to the tool calls and archived results.

> Can you run this and see if the spot gets bigger or smaller after those last two lenses?

![Weft Agent conversation beside the working optical model](docs/images/2.0/weft-agent.png)

Check the answer by comparing the relay entrance with the observation plane 100 mm beyond the second lens. The spot size is essentially unchanged. Both planes give a tangential radius of 0.4171 mm and a sagittal radius of 0.4438 mm.

- **Direct a running task.** Send a correction during the run. The next decision uses the update within the original task permissions.
- **Check the evidence.** Open a calculation to review inputs, units and any missing conditions. Edit the model yourself or save a separate design.
- **Keep a reproducible project.** Archive the files you need before exporting a `.beamweft` bundle. The local folder binding stays on your computer.

Configure [a model API](docs/MODEL_API.md) to use Weft Agent. The configured model provider can receive the task and referenced material.

## Connect an external agent over MCP

![MCP updates the focal length of L2 and the 3D workbench highlights the change](docs/images/2.0/shared-mcp.png)

Watch parameter changes and solver status on the canvas. Turn on Follow to frame the changed optic, then move the camera to take control. MCP works on saved revisions. You decide when to switch away from an unsaved draft. External model usage is controlled by the host.

The Windows installer includes the local MCP bridge. Your external assistant supplies the model and can work on the same saved projects as the desktop. Connect only a trusted host, as its model may receive project data.

1. In your host's MCP settings, add a `stdio` server. Select `BeamWeft-MCP.exe` from the installation directory (default `%LOCALAPPDATA%\Programs\BeamWeft`) and leave arguments empty. Run the executable with `--config` to print its settings or with `--register codex` or `--register claude` to register it using the selected host's CLI.
2. Ask the assistant to call `beamweft_workspaces`, check for `mode=live`, and list projects with `beamweft_cases`. Select the workspace and case together. The library and an open file may use the same case number.
3. Read the saved version with `beamweft_case` and inspect operations with `beamweft_tools`. Use `beamweft_try` for calculations and separate trials. Use `beamweft_call` for authorized edits to the main model. Unsaved canvas edits stay in the editor. Library changes persist automatically. Writing back to an open `.beamweft` file is a separate `beamweft_save_document` action.

For source builds, set `$env:BEAMWEFT_MCP_ENABLED = '1'` before starting the Windows launcher. Configure the host to run the absolute path to `backend\.venv\Scripts\python.exe` with the absolute path to `backend\scripts\beamweft_mcp.py` as its only argument. Both processes must use the same data directory.

[Configuration and examples (Chinese)](docs/MCP.md) · [Batch calculations, scans and plots](docs/MCP.md#batch)

## Physics and validation

The engine provides 65 registered studies alongside the optical bench. The [solver reference](https://beamweft.com/docs/solvers/?lang=en) lists inputs, defaults and units.

| Question | Model or calculation |
| --- | --- |
| How does the beam propagate? | Gaussian ABCD propagation, standing-wave and ring cavities, aberration and alignment studies |
| How does the pump affect the resonator? | Pump imaging, thermal lensing, self-consistent hot-cavity calculations |
| What pulse or output can the model support? | CW gain saturation, active and passive Q-switching, Frantz–Nodvik amplification |
| How do the spectrum and spatial profile change? | Crystal phase matching, nonlinear conversion, dispersion, thin films and Fresnel diffraction |
| How does a prediction compare with a measurement? | Beam caustics, camera second moments, power curves and held-out measurements |

[Model assumptions and limits](docs/WORKBENCH.md) · [Numerical benchmarks](https://github.com/Tundracally/beamweft-benchmarks) · [Acceptance checks](docs/ACCEPTANCE.md)

## Run from source

[Source map and execution flow](docs/ARCHITECTURE.md) · [Test guide](backend/tests/README.md)

On Windows, install Python 3.11+ and Node.js 22.12+ and run the launcher from a writable checkout. The first start needs a network connection for dependencies.

```powershell
git clone https://github.com/Tundracally/BeamWeft.git
cd BeamWeft
.\Launch-BeamWeft.bat
```

To run the checks from the repository root in PowerShell, use a dedicated Python environment.

```powershell
cd backend
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest tests -q
cd ..\frontend
npm ci
npm test
npm run lint
npm run build
```

[Architecture](docs/ARCHITECTURE.md) · [Deployment and Docker](docs/DEPLOYMENT.md) · [Retrieval and indexing](docs/RAG_OPERATIONS.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

Released under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution.

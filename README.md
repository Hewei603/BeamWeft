# BeamWeft 2.0

**English** · [简体中文](READMEcn.md)

An open-source optical workbench for designing laser systems, checking resonators and fitting measurements. Place components on a 3D table, inspect beam radii in 2D, or ask Weft Agent to run a study in the same project. You can use the optical bench and the physics engine offline without an AI model.

[Download for Windows x64](https://github.com/Tundracally/BeamWeft/releases/download/beamweft-v2.0.0/BeamWeft-Setup-x64.exe) · [Release notes & checksums](https://github.com/Tundracally/BeamWeft/releases/tag/beamweft-v2.0.0) · [Website](https://beamweft.com/?lang=en) · [Documentation](https://beamweft.com/docs/?lang=en) · [Agent Toolkit](https://github.com/Tundracally/BeamWeft-toolkit)

## One system, two views

Use **3D** to see where the source, mirrors, gain medium and observation plane sit relative to one another. The example follows a 940 nm pump into a Yb:YAG laser operating at 1030 nm.

![BeamWeft 3D optical table showing a pumped Yb:YAG laser and its output path](docs/images/2.0/system-3d.png)

Switch to **2D** to follow the same system stage by stage. Check the beam envelope, select an optic and inspect the numerical results at a specific plane. A multi-stage project records which output feeds each subsequent calculation.

![The same multi-stage system in the 2D optical view](docs/images/2.0/system-2d.png)

[Open the Yb:YAG project](examples/v2/Yb-YAG-1030.beamweft) · With a 35 W source and two pump lenses, the simulated continuous-wave output is 3.58 W. The header shows 3.58 nJ integrated over a 1 ns sampling window. This model has no pulse train.

Check the 1∶1 relay by comparing tangential and sagittal second-moment radii (D4σ/2) at the near field and image plane. Both planes give approximately 417 µm and 444 µm respectively.

## Just the resonator

Start with mirrors and the distances between them. Choose a wavelength and check the cold-cavity stability and mode size. Change a radius of curvature or scan a separation to see how much room you have for adjustment. A pump model is optional for this calculation. Predicting threshold or output power requires gain and loss data.

![Standalone resonator analysis with its computed mode envelope](docs/images/2.0/cavity.png)

[Open the 800 nm Ti:sapphire Z cavity](examples/v2/Ti-Sapphire-800.beamweft) · The smallest tangential and sagittal waist radii in this four-mirror cold cavity are 31.87 µm and 31.44 µm. The two waists occur at slightly different positions.

## Work with Weft Agent

Open the right-hand conversation and select **Workspace** to enable a project folder on the local desktop. Add measurements, notes or a component library snapshot. Ask the Agent to use the files, run a calculation and save a report. The conversation links back to the tool calls and archived results.

> Can you run this and see if the spot gets bigger or smaller after those last two lenses?

![Weft Agent conversation beside the working optical model](docs/images/2.0/weft-agent.png)

Weft Agent ran the full system and found that the spot size was essentially unchanged. It compared the relay entrance with the observation plane 100 mm beyond the second lens. Both planes gave a tangential radius of 0.4171 mm and a sagittal radius of 0.4438 mm.

- **Direct a running task.** Send a correction during the run. The next decision uses the update within the original task permissions.
- **Check the evidence.** Open a calculation to review inputs, units and any missing conditions. Edit the model yourself or save a separate design.
- **Keep a reproducible project.** Archive the files you need before exporting a `.beamweft` bundle. The local folder binding stays on your computer.

Configure [Codex exec or a model API](docs/CODEX_EXEC.md) to use Weft Agent. The configured model provider can receive the task and referenced material. For external assistants, install the separate [BeamWeft Agent Toolkit](https://beamweft.com/skills/beamweft-agent-toolkit/) for MCP and CLI access to the same physics engine.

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

On Windows, install Python 3.11+ and Node.js 22.12+ and run the launcher from a writable checkout. The first start needs a network connection for dependencies.

```powershell
git clone --recurse-submodules https://github.com/Tundracally/BeamWeft.git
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

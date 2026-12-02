# BeamWeft 1.9

**English** · [简体中文](READMEcn.md)

**Product goal: general-purpose agentic laser and optical simulation.** Routine changes to components, layouts, parameters and experimental goals belong in project data and tool calls. New physics capabilities require independent model contracts; a single case must not dictate the entire application.

In **1.9.1**, BeamWeft unifies single-section and full-chain (`SystemChain`) optical editing with **51 deterministic physics solvers**, a dark-canvas optical workbench, native Windows WebView2 packaging (`desktop/windows/`), offline Ed25519 commercial licensing, and auditable activity/review receipts. Layouts saved by the Agent open in the exact same editor you use by hand — edit a component, inspect the recomputed beam, and compare historical revisions side by side.

> **Two product modes, one shared deterministic physics kernel & `.beamweft` project format:**
> - **Desktop / Full-Stack Workbench** (this repository): interactive optical canvas, full-chain `SystemChain` editor, case library, inventory/literature review, RAG, and native Windows desktop shell.
> - **Agent Toolkit** ([Hewei603/BeamWeft-toolkit](https://github.com/Hewei603/BeamWeft-toolkit)): packages the exact same 51 deterministic solvers, built-in publication SVG/PNG visualizer, and `.beamweft` exporter as a standard **MCP + Skill + CLI** toolkit for Antigravity, Codex, Claude Code, WorkBuddy, TRAE, and DeepSeek Harness.

**A task-led AI Agent for laser experiment design, simulation and measurement analysis.** Start a project with a name, build its optical layout or add measured data, and save an editable `.beamweft` file for another workstation. The Agent chooses tools, checks real numerical results, saves editable optical projects and asks actionable measurement questions when information is missing.

[Download for Windows](https://github.com/Hewei603/BeamWeft/releases/download/v1.9.1/BeamWeft-1.9.1-Windows.zip) · [Agent Toolkit](https://github.com/Hewei603/BeamWeft-toolkit) · [User guide](docs/GUIDE_V2.md) · [Desktop shell](desktop/windows/README.md) · [Commercial licensing](docs/COMMERCIAL-LICENSE.md) · [Codex exec setup](docs/CODEX_EXEC.md) · [Agent tools and model scope](docs/WORKBENCH.md) · [1.9 release notes](CHANGELOG.md)

| 1064 nm resonator on the canvas | Inspecting the concave mirror |
| --- | --- |
| ![BeamWeft 1.9 showing a plane mirror, free propagation and a concave mirror with the computed mode envelope](docs/images/beamweft-1.9-cavity.jpg) | ![The selected concave mirror with its observation plane at 54.25 mm and a computed mode radius of 193.89 µm on both axes](docs/images/beamweft-1.9-mirror.jpg) |

These two screenshots show the same example. Selecting a mirror reveals the beam radius at its surface and opens the component's editable parameters.

## Current capabilities

- **API Key or Codex exec** on the homepage. Codex exec uses the backend host's official CLI and ChatGPT subscription sign-in, defaults to `gpt-6.1-sol`, and includes status and a real connection test. API credentials retain show/hide controls and survive mode changes.
- **An iterative, tool-using Agent** that reads inventory, attachments and previous results, constructs models, scans parameters, compares scenarios and saves editable projects. Missing inputs become questions with acquisition methods and units.
- **General paraxial optical projects** for single-pass propagation, standing-wave cavities and coplanar rings, with T/S planes, thin/thick lenses, GRIN, real ABCD elements, measured-caustic fitting and two-parameter stability maps. Owned hardware constraints and revision history are retained.
- **Continue propagation from a saved plane.** An interior crystal plane can feed another paraxial calculation with its local index, wavefront and chief-ray angle. A single-pass scalar diffraction study can hand its coherent field to a second layout after an aperture. Each downstream result retains the upstream reference and its numerical assumptions. [Workbench guide](docs/GUIDE_V2.md#从光路上的一个量继续计算)
- **Full-chain (`SystemChain`) optical editing & 51 deterministic solvers**: connect multi-section layouts, nonlinear/gain/coating/diffraction studies (`StudyNode`), `ChainEdge`, and `PhysicalLink` handoffs with 2D spatial field & receiver intensity snapshots, docked run summaries, and collision-free callout geometry. Covers ABCD cavities (verified to double precision against reZonator 2), thermal lensing & coupled hot cavities, active Q-switching, Frantz–Nodvik pulse amplification, SHG/SFG/Raman & crystal phase matching, thin-film TMM coatings, Fresnel scalar diffraction, ray ensembles, and caustic/power/image-moment fitting.
- **Native Windows desktop shell & offline commercial licensing**: WebView2 native desktop launcher + NSIS installer (`desktop/windows/`) and Ed25519 offline entitlement ledger (`docs/COMMERCIAL-LICENSE.md`) shared seamlessly with the companion [BeamWeft Agent Toolkit](https://github.com/Hewei603/BeamWeft-toolkit).
- **Readable optical visualization & case activity receipts**: dark-canvas optical bench with spectral-colored beam envelopes, physical coordinates, active/crystal boundaries, radius/diameter and unit controls, 2D Gaussian cross sections, CSV/SVG/PNG exports, case activity feeds, and auditable inventory/literature import review receipts.
- **Consistent current results**: plans and reports use the latest project while preserving historical designs, raw tool traces, partial results and failures. Inventory refresh preserves identities, loans and manual condition records.

**Model scope.** Cold-cavity and Gaussian beam calculations use BeamWeft's Python/NumPy ABCD solver. The single-pass coherent field calculation uses scalar Fresnel propagation with FFTs. Rezonator serves as an external reference for cold-cavity checks. Predicting actual lasing, output power or maximum efficiency requires gain and loss models and measurements beyond geometric stability and assumed thermal-lens scans. Modeling gain saturation, spatially varying thermal fields or compound cavities formed by uncoated faces requires additional inputs and validation. The acceptance case reports its layout together with those conditions.

BeamWeft is a local-first optical workbench. You can build a layout and run its physics tools by hand, compare predictions with measurements, and ask the Agent to work in the same project.

> Safety note: BeamWeft does not control lasers, power supplies, translation stages, interlocks, optical tables, detectors, or any other lab hardware. Generated content is advisory draft material and must be reviewed by qualified personnel.

![BeamWeft optical workbench showing a two-mirror cavity and its calculated beam radius](docs/images/beamweft-workbench.png)

[Desktop home screen](docs/images/beamweft-home.webp) · [Mobile home screen](docs/images/beamweft-home-mobile.webp)

## What It Solves

| Problem | BeamWeft approach |
|---|---|
| Lab knowledge is scattered across manuals, SOPs, notes, and case files | Two-tier RAG over global lab documents and case-specific documents |
| AI answers are hard to audit | Stored retrieval runs, citations, generated artifacts, Agent steps, and tool calls |
| Troubleshooting and reporting are repetitive | Structured generation for plans, troubleshooting and reports, grounded in deterministic physics results |
| Research groups need long-term collaboration | Projects, users, groups, permissions, knowledge governance, versioned prompts/workflows, and case bundles |

## Core Features

- **Case-aware Agent chat** with persistent sessions, linked case data, citations, retrieval confidence, and recent conversation context.
- **Two-tier RAG** over global lab knowledge plus case-specific attachments and generated artifacts.
- **Global knowledge base** for PDFs, TXT, Markdown, CSV, JSON, TSV, and log files.
- **Knowledge governance** with source status, version, owner, reviewer, review time, and reindexing.
- **Tool-calling Agent workflow** for chat, experiment plans, troubleshooting, reports, and deterministic physics/measurement modules.
- **Deterministic physics kernel** (pure numpy): ABCD/Gaussian cavity analysis and design search with a measured thermal-lens margin, thin-film TMM coating evaluation, uniaxial/biaxial phase matching, and power-curve threshold/slope fits with Findlay-Clay and Caird cavity-loss analysis. Experiment plans are generated **around these computed numbers**, not around numbers the model invented.
- **Structured component inventory**: import a lab component workbook (.xlsx), filter by wavelength/function at the coating-spec level, and evaluate candidates parameter by parameter against a requirement spec (usable / must-measure / rejected, with a dominance frontier). Cavity design searches are constrained to mirrors the lab actually owns.
- **Loan and damage tracking**: borrowing reduces *availability* and never the workbook's stock number (which every re-import overwrites), a human damage verdict is stored apart from the parsed one so re-import cannot resurrect a chipped mirror, and borrowed or damaged items drop out of matching with an explicit rejection reason.
- **Literature search** (three entries: standalone page, case module, agent chat): deterministic queries against keyless OpenAlex + arXiv, DOI/title dedup, honest statuses (no silent empty results), BibTeX export. Results are metadata + abstracts — the system never reads full texts and says so; archived module results become case knowledge the plan/report generation can cite.
- **Printable plans**: cavity design results include a to-scale **layout diagram** (mirror orientation, crystal position, cold-cavity mode envelope and waist); `Ctrl+P` on any case page exports a lab-ready PDF — vector graphics, black on white, navigation and controls hidden.
- **Structured AI artifacts** saved as versioned generated content.
- **Prompt/workflow versioning** for reproducible AI runs.
- **Portable projects** preserve original files, optical revisions and workbench tool records. Open the `.beamweft` file with `Launch-BeamWeft.bat` on the receiving workstation. The launcher also accepts legacy ZIP exports.
- **Project-level ACL** across cases, knowledge search, attachments, generation, Agent tasks, case modules, and bundle export.
- **RAG evals and benchmarks** for retrieval quality, latency, indexing throughput, and JSON reliability.
- **Retrieval backends** including deterministic `sql_json`, Chroma, pgvector, and optional cross-encoder reranking.
- **Provider support** for MockProvider, OpenAI-compatible Chat Completions (OpenAI, DeepSeek, Qwen/DashScope, Zhipu GLM, Moonshot Kimi), and Anthropic.
- **Bilingual UI** with English and Chinese language switching.

## Architecture

```text
React + Vite frontend
  -> FastAPI backend
      -> Case / attachment / knowledge / generation / agent / collaboration APIs
      -> SQLAlchemy models and Alembic migrations
      -> SQLite locally or PostgreSQL/pgvector in Docker
      -> File uploads and global knowledge documents
      -> RAG ingestion, chunking, embeddings, retrieval, citations
      -> Deterministic physics kernel (ABCD/Gaussian cavity, thin-film TMM,
         phase matching, power-curve fits) - pure numpy, no LLM
      -> Structured component inventory (workbook parsing + parameter-level evaluator)
      -> OpenAI-compatible / Anthropic / Mock provider
      -> Audit logs, usage tracking, Agent traces, generated artifacts
```

## RAG Workflow

```text
Global document / case attachment / generated artifact
  -> text extraction
  -> chunking
  -> embedding
  -> KnowledgeSource + KnowledgeChunk
  -> query-time retrieval
  -> RetrievalRun + RetrievalResult
  -> citation-ready context for chat or artifact generation
```

BeamWeft uses two retrieval tiers:

1. **Global lab knowledge**: safety manuals, SOPs, optical component catalogs, and lab-wide operating rules.
2. **Case knowledge**: case data, attachments, image analysis, prior reports, and generated artifacts linked to the current case.

## Agent Workflow

```text
User message
  -> create/find chat session
  -> save user message
  -> route intent
  -> build context from chat history, case data, RAG results, citations
  -> chat response or saved Agent task
  -> save assistant message / task / artifact / citations
```

The chat API can auto-route generation requests, and direct task creation is also available through `POST /api/agent/tasks`. Generation requests create an `AgentTask`, build steps, call tools, retrieve evidence, generate an artifact, save it to the case, and store the trace.

## Retrieval Options

The default stack is deterministic and local:

- tokenization: ASCII terms plus Chinese character, bigram, and trigram tokens
- synonym expansion for common safety and optics terms
- section-aware chunking for headings such as `[SAF-PPE]`, `[SAF-SOP]`, `[OPT-MIRROR]`
- section metadata persisted on chunks
- lightweight domain boosts for safety-related and optics-related queries

Production-oriented retrieval options are wired:

- `sql_json`: local fallback over JSON embeddings and lexical scoring
- `chroma`: dense vector retrieval with persisted local Chroma collections
- `pgvector`: PostgreSQL/pgvector retrieval with SQL metadata remaining authoritative
- optional `sentence_transformers` cross-encoder reranker over bounded candidates

Operational setup and acceptance checks are documented in [docs/RAG_OPERATIONS.md](docs/RAG_OPERATIONS.md).

## Current Evaluation Evidence

Every number below is reproducible from this repository with the command next to
it, on the **default local configuration** (`EMBEDDING_PROVIDER=local`,
`RETRIEVAL_BACKEND=sql_json`, `AI_PROVIDER=mock`). Measured 2026-07-26. Each
command writes a JSON report into `docs/benchmarks/`, which is **gitignored** —
those reports can index private lab documents, so regenerate them locally rather
than trusting a committed copy.

The retrieval corpus is **synthetic** — these are not real laboratory policies,
equipment data, or safety training material — and it is small (3 sources, 5
chunks, 10 labelled queries). The retrieval figures therefore say the pipeline
works end to end; they are **not** a claim about production-scale accuracy.

| Check | Result | Reproduce with |
|---|---|---|
| Backend test suite | 390 passed (including reZonator 2 cold-cavity double-precision reference checks, commercial license & desktop session tests) | `cd backend && py -m pytest -q` |
| Physics kernel vs analytic/literature | included above (ABCD cavities cross-checked against reZonator 2 to `<= 8e-16`; TMM against `tmm`; 2D `screen_m2` & Fresnel against independent FFT) | `py -m pytest tests/test_physics_*.py -q` |
| Intent-routing cases | 57 passed | `py -m pytest tests/test_router.py -q` |
| RAG dataset assertions | 8 passed (37-query dataset) | `py -m pytest tests/eval_rag_dataset.py -q` |
| Agent trace completeness | 7 passed | `py -m pytest tests/eval_agent_trace.py -q` |
| API auth dependency audit | 80 `/api/*` routes checked, 0 findings | `py scripts/audit_endpoint_acl.py` |
| Frontend unit tests & lint/build | Passed (`beamLight`, `chainBeamProfile`, `chainOpticalGeometry`, `workbenchUx`, `latestRead`, `desktopLicenseNotice`) | `cd frontend && node --test tests/*.test.mjs && npm run lint && npm run build` |

Retrieval quality and latency on the synthetic corpus
(report: `docs/benchmarks/resume_metrics_*.json`):

| Metric | Result |
|---|---:|
| Recall@1 | 90.00% |
| Recall@3 | 100.00% |
| Recall@5 | 100.00% |
| MRR | 0.95 |
| Query latency p50 / p95 | 12.7 ms / 14.4 ms |
| Indexing throughput | 103.9 chunks/s |

Reproduce with `py scripts/benchmark_resume_metrics.py --repeats 3 --skip-llm`
(10 labelled queries x 3 repeats = 30 executions, top_k=5).

Structured generation shape and latency, MockProvider
(report: `docs/benchmarks/latest_generation_latency.json`):

| Mode | Runs | Schema pass rate | p50 latency |
|---|---:|---:|---:|
| plan | 3 | 100% | 658 ms |
| troubleshooting | 3 | 100% | 47 ms |
| report | 3 | 100% | 46 ms |

Reproduce with `py scripts/benchmark_generation_latency.py --repeats 3`.
Latency here is the deterministic template path; with a real provider it is
dominated by the model (a `gpt-5` plan generation takes 60-120 s).

Other benchmark scripts:

- `backend/scripts/benchmark_retrieval_backends.py` compares `sql_json`, Chroma, and pgvector when a pgvector database is configured.
- `backend/scripts/eval_authorized_rag.py` evaluates retrieval against an authorized private corpus.

Known limitations:

- The public corpus is synthetic and small; re-measure against your own corpus before quoting any retrieval number.
- The local lexical retriever is not a replacement for production embeddings or reranking.
- The generation benchmark above uses MockProvider, so it measures schema shape and plumbing, not model quality.
- Physics results are deterministic and unit-tested, but a stable cavity on paper is not a guarantee of lasing: pump-mode overlap, coating losses, and alignment still decide the outcome.

## Quick Start on Windows

Install [Python 3.11 or later](https://www.python.org/downloads/) and select “Add python.exe to PATH”. Extract the Windows ZIP to a writable folder and double-click the launcher. The ZIP includes the compiled interface. If you clone the source repository, also install [Node.js 22.12 or later](https://nodejs.org/) to build it.

```bat
Launch-BeamWeft.bat
```

On first launch, BeamWeft installs the Python dependencies and opens the local project library. You can build a layout and run a simulation before configuring an Agent. See the [Windows guide](docs/WINDOWS_TRIAL.md).

The launcher starts the following local services.

- Backend API: <http://127.0.0.1:8000>
- Frontend: <http://127.0.0.1:5173>
- Agent workspace: <http://127.0.0.1:5173/agent>
- API docs: <http://127.0.0.1:8000/docs>

## Manual Local Startup

The Windows launcher and native project windows use the production interface. A second launch reconnects to the running library. After updating the software, finish active tasks and close the old services before opening the new version. The following commands start a development session.

Backend:

```powershell
cd backend
py -m pip install -r requirements.txt
py -m alembic upgrade head
py -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Frontend:

```powershell
cd frontend
npm install
npm run dev -- --host 127.0.0.1 --port 5173
```

## Docker

The default Compose file is production-oriented: the backend runs without reload, and the frontend is built as static assets served by nginx.

```bash
docker compose up -d --build
```

Services:

- Frontend: <http://localhost:5173>
- Backend API: <http://localhost:8000>
- API docs: <http://localhost:8000/docs>

For bind-mounted development with hot reload:

```bash
docker compose -f docker-compose.dev.yml up -d --build
```

Stop:

```bash
docker compose down
docker compose -f docker-compose.dev.yml down
```

Deployment and release-gate details are documented in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). The current acceptance matrix is tracked in [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md).

## Environment Variables

Create `.env` for local provider and runtime configuration. Do not commit real API keys.

```env
AI_PROVIDER=mock
STRICT_PROVIDER=false

OPENAI_API_KEY=
OPENAI_MODEL=gpt-5
OPENAI_BASE_URL=https://api.openai.com/v1

ANTHROPIC_API_KEY=
ANTHROPIC_MODEL=claude-sonnet-4-5

# Chinese providers (OpenAI-compatible). Set AI_PROVIDER to the vendor name and
# fill in the matching key; base URLs have working defaults.
DEEPSEEK_API_KEY=
DEEPSEEK_MODEL=deepseek-chat
QWEN_API_KEY=
QWEN_MODEL=qwen-plus
ZHIPU_API_KEY=
ZHIPU_MODEL=glm-4-plus
MOONSHOT_API_KEY=
MOONSHOT_MODEL=moonshot-v1-8k

DATABASE_URL=sqlite:///./beamweft.db
UPLOAD_DIR=./uploads
MAX_UPLOAD_SIZE=52428800
AUTO_CREATE_TABLES=true

EMBEDDING_PROVIDER=local
RETRIEVAL_BACKEND=sql_json
VECTOR_STORE_DIR=./vector_store
DOCKER_VECTOR_STORE_DIR=/app/vector_store
PGVECTOR_DIMENSION=384
RERANKER_PROVIDER=none

REQUIRE_AUTH=false
API_KEY=

VITE_API_URL=http://127.0.0.1:8000
```

Provider modes:

- `mock`: deterministic local demo mode (fixed templates; the UI shows a demo-mode banner)
- `deepseek` / `qwen` / `zhipu` / `moonshot`: Chinese vendors (DeepSeek, Qwen/DashScope, Zhipu GLM, Moonshot Kimi) served over the OpenAI-compatible client
- `openai`: OpenAI-compatible Chat Completions provider
- `anthropic`: Anthropic provider

See `.env.example` for the full annotated template.

Use `STRICT_PROVIDER=true` for strict evaluation so missing or unavailable real providers fail clearly instead of falling back to MockProvider.

## Quality Checks

Backend tests:

```powershell
cd backend
py -m pytest tests -q
```

Backend lint:

```powershell
py -m pip install -r requirements-dev.txt
cd ..
py -m ruff check backend
```

Frontend lint and build:

```powershell
cd frontend
npm ci
npm run lint
npm run build
```

One-command local acceptance check:

```powershell
cd backend
py scripts\acceptance_check.py
```

Final release audit after hosted CI and private eval evidence are available:

```powershell
cd backend
py scripts\final_acceptance_audit.py
```

## Benchmarking

Run the reproducible benchmark:

```powershell
py backend\scripts\benchmark_resume_metrics.py --repeats 10 --top-k 5
```

Skip real LLM calls:

```powershell
py backend\scripts\benchmark_resume_metrics.py --repeats 10 --top-k 5 --skip-llm
```

Authorized private-document evals use JSONL files under `docs/evals/private/`, which are ignored by Git:

```powershell
cd backend
py scripts\index_authorized_docs.py
py scripts\eval_authorized_rag.py --dataset ..\docs\evals\private\rag_eval_authorized_holdout.jsonl --top-k 5 --min-positive-hit-rate 0.85 --min-negative-rejection-rate 0.90
py scripts\tune_retrieval_thresholds.py --dataset ..\docs\evals\private\rag_eval_authorized.jsonl --top-k 5
```

## API Surface

Core endpoints:

- `POST /api/cases`
- `GET /api/cases`
- `GET /api/cases/{case_id}`
- `GET /api/cases/{case_id}/bundle`
- `POST /api/cases/{case_id}/attachments`
- `POST /api/cases/{case_id}/generate-plan`
- `POST /api/cases/{case_id}/generate-troubleshooting`
- `POST /api/cases/{case_id}/generate-report`
- `POST /api/knowledge/sources/upload`
- `GET /api/knowledge/sources`
- `PATCH /api/knowledge/sources/{source_id}/governance`
- `POST /api/knowledge/search`
- `POST /api/agent/chat`
- `POST /api/agent/tasks`
- `GET /api/agent/tasks/{task_id}`
- `POST /api/collaboration/users`
- `POST /api/collaboration/groups`
- `POST /api/collaboration/projects`
- `POST /api/versioning/prompts`
- `POST /api/versioning/workflows`
- `POST /api/evals/rag`
- `POST /api/evals/rag/private-dataset`
- `POST /api/cases/{case_id}/modules`
- `POST /api/cases/modules/{module_id}/run`
- `GET /api/cases/{case_id}/components`
- `GET /api/cases/{case_id}/components/procurement.csv`
- `POST /api/inventory/import`
- `GET /api/inventory/items`
- `GET /api/inventory/sources`
- `DELETE /api/inventory/items`
- `POST /api/inventory/match`
- `POST /api/inventory/items/{item_id}/borrow`
- `POST /api/inventory/loans/{loan_id}/return`
- `GET /api/inventory/loans`
- `PATCH /api/inventory/items/{item_id}/condition`
- `POST /api/literature/search`

## Project Structure

```text
<repository-root>/
|-- backend/
|   |-- app/
|   |   |-- agent/          # context, routing, planner, orchestrator, tools
|   |   |-- api/            # FastAPI routes
|   |   |-- auth/           # API-key auth, roles, and project-level ACL
|   |   |-- evals/          # JSONL dataset loading and retrieval metrics
|   |   |-- inventory/      # workbook parsing, import, parameter-level evaluator
|   |   |-- knowledge/      # ingestion, chunking, embeddings, retrieval
|   |   |-- models/         # SQLAlchemy models
|   |   |-- observability/  # audit and usage accounting
|   |   |-- physics/        # deterministic kernel: ABCD/Gaussian, TMM, phase matching,
|   |   |                   #   thermo-resonator, Q-switch, pulse amplifier, SHG/SFG/Raman,
|   |   |                   #   Fresnel diffraction, ray bundles, image/caustic/power fits
|   |   |-- workbench/      # 51 registered deterministic studies, SystemChain & 2D spatial fields
|   |   |-- providers/      # Mock, OpenAI-compatible (OpenAI/DeepSeek/Qwen/Zhipu/Moonshot), Anthropic
|   |   `-- schemas/
|   |-- alembic/
|   |-- scripts/            # launcher, acceptance checks, Ed25519 license_issuer, native_library
|   |-- tests/
|   |-- requirements.txt
|   |-- requirements-desktop.txt
|   `-- requirements-dev.txt
|-- desktop/
|   `-- windows/            # Native WebView2 launcher (BeamWeft.cs), NSIS installer & build.py
|-- frontend/
|   |-- src/
|   |   |-- api/
|   |   |-- components/     # SystemChainWorkbench, ChainDock, BeamBenchPlot, ProductLicense, etc.
|   |   |-- pages/
|   |   |-- LanguageContext.jsx
|   |   `-- i18n.js
|   |-- tests/
|   |-- Dockerfile
|   |-- Dockerfile.dev
|   `-- package.json
|-- docs/                   # guides, acceptance matrix, COMMERCIAL-LICENSE.md
|-- docker-compose.yml
|-- docker-compose.dev.yml
|-- pyproject.toml
|-- Launch-BeamWeft.bat
|-- README.md
`-- READMEcn.md
```

## Current Limitations

- API-key authentication is suitable for local and small trusted deployments; shared production deployments should integrate a stronger identity provider and server-issued user context.
- pgvector and Chroma paths are implemented, but production-scale claims require running the documented integration checks with the target deployment configuration.
- Cross-encoder reranking is available but disabled by default because it adds latency and model dependencies.
- Benchmarks use synthetic evaluation documents unless replaced with permissioned real lab documents through the private eval workflow.
- Generated content is advisory and must not be treated as authoritative safety or operating instructions.

## License

MIT License. See [LICENSE](LICENSE).

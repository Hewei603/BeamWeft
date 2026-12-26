"""Focused regression tests for Phase 4 Deep QA backend hardening fixes."""
import io
import json
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from PIL import Image
from pydantic import ValidationError

from app.api import attachments as attachments_api
from app.api import cases as cases_api
from app.api import desktop_documents
from app.knowledge import embeddings as emb_mod
from app.knowledge import vector_store as vs_mod
from app.physics.toolkit import run_phase_match
from app.physics.ultrafast import compress, grating_dispersion, propagate_pulse
from app.workbench.chain_builder import COMPRESS, CONVERT, OSC, append_chain_stage, compile_laser_chain
from app.workbench.laser_target_search import LaserTargets, search_laser_targets
from app.workbench.optics import analyze_system
from app.workbench.studies import BUILTINS
from app.workbench.thermo_laser_study import CoupledLaserScan, SideCooledRod, run_coupled_scan
from app.workbench.ultrafast import Compressor, DispersionElement, PulsePropagation


# --- DQ-P0-1: Embeddings cache/fallback, Chroma cache, non-fatal case indexing ---

def test_sentence_transformer_offline_falls_back_to_local_sparse(monkeypatch):
    emb_mod._load_sentence_transformer.cache_clear()
    calls = []

    class FakeST:
        def __init__(self, model_name, **kwargs):
            calls.append((model_name, kwargs))
            raise OSError("offline cache miss")

    import sys
    monkeypatch.setitem(sys.modules, "sentence_transformers", SimpleNamespace(SentenceTransformer=FakeST))
    monkeypatch.setenv("EMBEDDING_PROVIDER", "sentence_transformers")
    monkeypatch.setenv("EMBEDDING_MODEL", "BAAI/bge-m3-offline-test")
    from app.config import get_settings
    get_settings.cache_clear()
    try:
        out1 = emb_mod.embed_texts(["laser cavity alignment", "thermal lens"])
        out2 = emb_mod.embed_text("laser cavity alignment")
        assert len(out1) == 2 and all(v["kind"] == "sparse" for v in out1)
        assert out2["kind"] == "sparse"
        # Cached after first attempt: only 1 load attempt with local_files_only=True
        assert calls == [("BAAI/bge-m3-offline-test", {"local_files_only": True})]
    finally:
        emb_mod._load_sentence_transformer.cache_clear()
        get_settings.cache_clear()


def test_case_create_and_details_patch_survive_indexing_failure_fast(client, monkeypatch):
    def boom(*_args, **_kwargs):
        raise RuntimeError("simulated vector store outage")

    monkeypatch.setattr(cases_api, "upsert_case_source", boom)
    monkeypatch.setattr("app.project_details.upsert_case_source", boom)

    t0 = time.perf_counter()
    created = client.post("/api/cases", json={"title": "Resilient case", "goal": "fast create"})
    elapsed_ms = (time.perf_counter() - t0) * 1000
    assert created.status_code == 201, created.text
    assert elapsed_ms < 2000
    cid = created.json()["id"]

    patched = client.patch(
        f"/api/cases/{cid}/details",
        json={"changes": {"title": "Renamed resilient case"}, "expected": {"title": "Resilient case"}},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["title"] == "Renamed resilient case"


# --- DQ-P0-2: launch_document skips redundant vite build & accepts chain/study URLs ---

@pytest.mark.parametrize("route", [
    "http://127.0.0.1:45123/cases/7",
    "http://127.0.0.1:45123/cases/7?model_revision=12",
    "http://127.0.0.1:45123/cases/7?chain=9",
    "http://127.0.0.1:45123/cases/7?study=41",
])
def test_launch_document_skips_build_when_dist_exists_and_matches_all_routes(monkeypatch, route):
    seen_args = []

    class FakeProc:
        def __init__(self, args, **_kwargs):
            seen_args.extend(args)
            self.stdout = io.StringIO(f"本机工程 /tmp/x\n{route}\n")

        def wait(self):
            return 0

    monkeypatch.setattr(desktop_documents.subprocess, "Popen", FakeProc)
    dist_index = Path(desktop_documents.__file__).resolve().parents[3] / "frontend" / "dist" / "index.html"
    orig_is_file = Path.is_file
    monkeypatch.setattr(Path, "is_file", lambda self: True if self == dist_index else orig_is_file(self))

    url = desktop_documents.launch_document(path="demo.beamweft")
    assert url == route
    assert "--build-frontend" not in seen_args


# --- DQ-P0-3: POST /attachments/{id}/analyze returns HTTP 502 on AI provider failure ---

@pytest.mark.parametrize("code,expected", [(401, "认证失败"), (429, "额度不足"), (None, "请核对模型"),
                                           ("missing_cli", "可执行文件路径")])
def test_analyze_attachment_image_returns_502_on_provider_error(client, tmp_path, monkeypatch, caplog, code, expected):
    monkeypatch.setattr(attachments_api.settings, "upload_dir", str(tmp_path))
    cid = client.post("/api/cases", json={"title": "Analyze 502 test"}).json()["id"]
    buf = io.BytesIO()
    Image.new("L", (16, 16), 120).save(buf, format="PNG")
    up = client.post(f"/api/cases/{cid}/attachments", files={"file": ("spot.png", buf.getvalue(), "image/png")})
    assert up.status_code == 201
    aid = up.json()["id"]

    class BrokenProvider:
        async def analyze_image(self, *_args, **_kwargs):
            err = RuntimeError("private-provider-body")
            err.status_code = code
            err.body = {"error":{"code":"insufficient_quota"}}
            raise err

    if code == "missing_cli":
        from app.providers.codex_exec import CodexExecProvider
        monkeypatch.setattr(attachments_api, "get_ai_provider", lambda: CodexExecProvider(path=str(tmp_path / "missing.exe")))
    else:
        monkeypatch.setattr(attachments_api, "get_ai_provider", lambda: BrokenProvider())
    res = client.post(f"/api/attachments/{aid}/analyze")
    assert res.status_code == 502
    assert "AI 分析" in res.json()["detail"]
    assert expected in res.json()["detail"]
    assert "private-provider-body" not in res.text + caplog.text


# --- DQ-P0-4: search_coupled_laser_targets flat OC & passive_q classification ---

def test_target_search_handles_flat_output_coupler_and_passive_q():
    flat_oc = LaserTargets(
        design={"operation": "cw", "input_radius_mm": 350.0, "output_radius_mm": None, "cavity_length_mm": 150.0},
        target_output_w=5.0,
        pump_min_w=5.0,
        pump_max_w=30.0,
        max_evaluations_per_candidate=3,
    )
    out = search_laser_targets(flat_oc)
    assert out["status"] in ("completed", "partial")
    assert len(out["rows"]) == 3
    assert all(row["output_radius_mm"] is None for row in out["rows"])

    pq = LaserTargets(
        design={"operation": "passive_q", "cavity_length_mm": 60.0, "output_radius_mm": 250.0},
        target_energy_mj=0.25,
        max_fwhm_ns=50.0,
        pump_min_w=5.0,
        pump_max_w=15.0,
        max_evaluations_per_candidate=3,
        candidates=[{"cavity_length_mm": 60.0, "output_radius_mm": 250.0, "output_transmission": 0.2, "pump_radius_mm": 0.32}],
    )
    pq_out = search_laser_targets(pq)
    assert pq_out["cw_output_w"] is None
    assert pq_out["rows"][0]["pulse_energy_mj"] is not None


# --- DQ-P0-5 & DQ-P1-7: Ultrafast grazing/material/Sellmeier + Thick-lens TIR + Ring warning ---

def test_ultrafast_grating_material_and_sellmeier_guards():
    with pytest.raises(ValidationError):
        DispersionElement(kind="grating_pair", aoi_deg=90.0)

    with pytest.raises(ValueError, match="消逝波或掠射"):
        grating_dispersion(1000.0, 1000.0, 10.0, 0.0)

    with pytest.raises(ValueError, match="消逝波或掠射"):
        grating_dispersion(1064.0, 2400.0, 10.0, 10.0)

    with pytest.raises(ValueError, match="材料库中未找到"):
        compress(Compressor(elements=[{"kind": "material", "material": "unobtainium", "length_mm": 10.0}]))

    with pytest.raises(ValueError, match="材料库中未找到"):
        compress(Compressor(elements=[{"kind": "prism_pair", "material": "unobtainium", "separation_mm": 100.0}]))

    uv = compress(Compressor(
        wavelength_nm=193.0, pulse_fwhm_fs=200.0, window_fs=50000.0,
        elements=[{"kind": "material", "material": "fused_silica", "length_mm": 1.0}],
    ))
    assert any("超出标定区间" in w for w in uv["warnings"])

    with pytest.raises(ValueError, match="有效实折射率解|吸收极点|透过波段"):
        compress(Compressor(
            wavelength_nm=9000.0, pulse_fwhm_fs=200.0, window_fs=50000.0,
            elements=[{"kind": "material", "material": "fused_silica", "length_mm": 1.0}],
        ))

    # GNLSE sub-cycle SVEA warning
    gnlse = propagate_pulse(PulsePropagation(
        mode="gnlse", pulse_fwhm_fs=50.0, pulse_energy_j=1e-3,
        length_mm=50.0, beta2_fs2_per_mm=35.0, gamma_per_w_mm=0.1, steps=64,
    ))
    assert any("光周期" in w or "混叠" in w for w in gnlse["warnings"])


def test_thick_lens_tir_and_ring_few_mirrors_warning():
    tir_system = {
        "mode": "single_pass", "wavelength_nm": 1064.0, "input_radius_mm": 0.5,
        "elements": [
            {"name": "prism", "kind": "space", "length_mm": 5.0, "n": 1.5},
            {"name": "tilted_thick", "kind": "thick_lens", "length_mm": 5.0, "n": 1.8, "aoi_deg": 45.0, "front_radius_mm": 100.0},
        ],
    }
    with pytest.raises(ValueError, match="全反射或掠射"):
        analyze_system(tir_system)

    no_mirror_ring = {
        "mode": "ring", "wavelength_nm": 1064.0,
        "elements": [
            {"name": "gap", "kind": "space", "length_mm": 100.0},
            {"name": "lens", "kind": "lens", "focal_mm": 60.0},
        ],
    }
    res = analyze_system(no_mirror_ring)
    assert any("至少 2 面反射镜" in w for w in res.get("model_warnings", []))


# --- DQ-P1-6, DQ-P1-8, DQ-P1-9, DQ-P1-13 ---

def test_side_cooled_rod_rejects_edge_width_gt_radius_and_phase_match_extreme_temp_warns():
    with pytest.raises(ValidationError, match="rod_edge_width_mm"):
        SideCooledRod(rod_radius_mm=1.5, rod_edge_width_mm=3.0)

    pm = run_phase_match({"crystal": "lbo", "lambda1_nm": 1064.0, "temperature_c": 5000.0})
    assert any("超出常见晶体热光系数标定区间" in w for w in pm["warnings"])


def test_chain_builder_thg_after_shg_and_ultrafast_default_elements(client):
    spec = {
        "title": "SHG then THG chain",
        "wavelength_nm": 1064.0,
        "stages": [
            {"type": OSC, "thermal": False},
            {"type": CONVERT, "operation": "shg"},
        ],
    }
    chain = compile_laser_chain(spec)
    with_thg = append_chain_stage(chain, {"type": CONVERT, "operation": "thg"})
    thg_layout = [n for n in with_thg.nodes if n.kind == "layout"][-1]
    assert thg_layout.stage_output.wavelength_nm == pytest.approx(1064.0 / 3.0, rel=1e-4)

    # UI dropdown sends only {"type": CONVERT} without operation — appending a 2nd
    # frequency conversion stage after SHG must also default cleanly to THG (355 nm) without 422.
    with_ui_thg = append_chain_stage(chain, {"type": CONVERT})
    ui_thg_layout = [n for n in with_ui_thg.nodes if n.kind == "layout"][-1]
    assert ui_thg_layout.stage_output.wavelength_nm == pytest.approx(1064.0 / 3.0, rel=1e-4)

    # Explicit chained SHG (532 -> 266 nm) must emit distinct ports rather than ['harmonic', 'harmonic'].
    with_4hg = append_chain_stage(chain, {"type": CONVERT, "operation": "shg"})
    shg4_study = [n for n in with_4hg.nodes if n.kind == "study" and n.method == "nonlinear_waveform_cascade"][-1]
    assert len(set(shg4_study.inputs["stages"][0]["ports"])) == 2

    cid = client.post("/api/cases", json={"title": "SHG-THG run"}).json()["id"]
    saved = client.post(f"/api/cases/{cid}/chains", json={"graph": with_thg.model_dump(mode="json", by_alias=True)})
    assert saved.status_code == 200, saved.text
    run = client.post(f"/api/cases/{cid}/chains/{saved.json()['id']}/run")
    assert run.status_code == 200 and run.json()["status"] == "completed", run.text

    with_comp = append_chain_stage(compile_laser_chain({"stages": [{"type": OSC, "operation": "ultrafast"}]}), {"type": COMPRESS})
    disp = next(n for n in with_comp.nodes if n.kind == "study" and n.method == "ultrafast_dispersion_compressor")
    assert len(disp.inputs["elements"]) >= 1 and disp.inputs["elements"][0]["kind"] == "grating_pair"


def test_p1_9_three_additional_examples_nontrivial(client):
    cid = client.post("/api/cases", json={"title": "P1-9 examples"}).json()["id"]
    root = f"/api/cases/{cid}/studies"
    by_name = {s.name: s for s in BUILTINS}

    def run_ex(name):
        s = by_name[name]
        ex = client.post(f"{root}/catalog/{name}/example")
        assert ex.status_code == 200
        r = client.post(f"{root}/run/{name}", json={"provider": "BeamWeft", "version": s.version, "inputs": ex.json()["inputs"]})
        assert r.status_code == 200, r.text
        out = r.json()
        assert out.get("status", "completed") == "completed", out
        return out

    g = run_ex("four_level_modal_gain")
    assert g["log_gain_per_w"] > 0

    pb = run_ex("pump_budget_operating_points")
    assert pb["absorption_fraction"] > 0.5

    up = run_ex("ultrafast_pulse_propagation")
    assert up["pulse_fwhm_fs"] > 0 and up["peak_power_w"] > 0


def test_gb18030_csv_preview_and_global_knowledge_validation_and_chunk_count(client, tmp_path, monkeypatch):
    monkeypatch.setattr(attachments_api.settings, "upload_dir", str(tmp_path))
    from app.api import knowledge as knowledge_api
    monkeypatch.setattr(knowledge_api.settings, "upload_dir", str(tmp_path))

    # GBK / GB18030 Chinese CSV preview
    cid = client.post("/api/cases", json={"title": "GBK preview"}).json()["id"]
    gbk_csv = "泵浦功率_W,输出功率_W\n10,2.5\n20,6.1\n30,9.8\n".encode("gb18030")
    up = client.post(f"/api/cases/{cid}/attachments", files={"file": ("lab_gbk.csv", gbk_csv, "text/csv")})
    assert up.status_code == 201
    prev = client.get(f"/api/attachments/{up.json()['id']}/preview")
    assert prev.status_code == 200
    assert prev.json()["status"] == "completed"
    assert "泵浦功率_W" in prev.json()["text"]

    # Global Lab Docs: reject 0-byte upload (422) and populate chunk_count on valid upload
    empty = client.post("/api/knowledge/sources/upload", files={"file": ("empty.txt", b"", "text/plain")})
    assert empty.status_code == 422

    ok = client.post(
        "/api/knowledge/sources/upload",
        files={"file": ("sop.md", b"# Laser Safety\nAlways wear OD7+ goggles at 1064 nm.\n", "text/markdown")},
    )
    assert ok.status_code == 201, ok.text
    assert ok.json()["chunk_count"] >= 1
    listed = client.get("/api/knowledge/sources").json()
    match = next(s for s in listed if s["id"] == ok.json()["id"])
    assert match["chunk_count"] >= 1

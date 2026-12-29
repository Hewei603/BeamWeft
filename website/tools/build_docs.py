"""Generate real-source solver reference data and full-text search index for BeamWeft /docs/."""
from __future__ import annotations

import html
import json
import re
import shutil
import zipfile
import sys
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

WEBSITE = Path(__file__).resolve().parents[1]
REPO = WEBSITE.parent if (WEBSITE.parent / "backend").is_dir() else WEBSITE.parent / "workbench"
BACKEND = REPO / "backend"
DOCS_DIR = WEBSITE / "docs"

CATEGORY_META = {
    "resonator_thermal": {
        "zh": "谐振腔与热-光闭环",
        "en": "Resonators & Thermal Lensing",
        "desc_zh": "冷/热腔 ABCD 本征模、端泵径向热传导、热透镜自洽迭代、腔内探针与硬光阑选模、失调灵敏度。",
        "desc_en": "Cold/hot ABCD cavity eigenmodes, end-pumped thermal lensing fixed points, intracavity probes, hard-aperture mode selection & misalignment.",
    },
    "laser_dynamics": {
        "zh": "激光动力学与脉冲放大",
        "en": "Laser Dynamics & Amplification",
        "desc_zh": "连续波增益饱和、主动/被动调 Q 速率方程、Frantz–Nodvik 脉冲放大与泵浦预算。",
        "desc_en": "CW gain saturation, active/passive Q-switching rate equations, Frantz–Nodvik pulse amplification & pump budgets.",
    },
    "nonlinear": {
        "zh": "非线性光学与频率转换",
        "en": "Nonlinear Optics & Frequency Conversion",
        "desc_zh": "单轴/双轴晶体相位匹配、SHG/SFG/DFG/OPA/OPO、受激拉曼 SRS、内腔倍频与多级非线性级联。",
        "desc_en": "Uniaxial/biaxial phase matching, SHG/SFG/DFG/OPA/OPO, stimulated Raman scattering, intracavity doubling & cascades.",
    },
    "ultrafast": {
        "zh": "超快色散与孤子传播",
        "en": "Ultrafast Dispersion & GNLSE",
        "desc_zh": "Treacy 光栅对 / 棱镜对 / 材料 GDD·TOD 展宽压缩、分步傅里叶 GNLSE 脉冲演化。",
        "desc_en": "Treacy grating/prism/material GDD & TOD pulse compression and split-step Fourier GNLSE propagation.",
    },
    "wave_diffraction": {
        "zh": "相干衍射、薄膜镀膜与射线场",
        "en": "Diffraction, Coatings & Wave Fields",
        "desc_zh": "2D 菲涅耳标量衍射、多层薄膜 TMM 反射/透射谱、焦点光场、模式交叠与多光束射线集合。",
        "desc_en": "2D Fresnel scalar diffraction, multilayer TMM s/p coatings, focal fields, mode overlap & ray ensembles.",
    },
    "measurement": {
        "zh": "实测拟合与相机光斑分析",
        "en": "Experimental Fitting & Spot Analysis",
        "desc_zh": "实测功率曲线阈值/斜率拟合、ISO 11146 M² 焦散拟合、相机光斑 D4σ 二阶矩与留出对比。",
        "desc_en": "Power threshold/slope fitting, ISO 11146 M² caustic fitting, camera D4σ moments & prediction holdout checks.",
    },
    "materials_devices": {
        "zh": "材料物性与泵浦成像器件",
        "en": "Materials, Media & Pump Imaging",
        "desc_zh": "离线 Sellmeier 色散与热光系数查询、增益介质卡片、光纤泵浦耦合透镜成像。",
        "desc_en": "Offline Sellmeier dispersion & thermo-optic lookup, calibrated gain media cards & fiber-coupled pump imaging.",
    },
    "system_optimization": {
        "zh": "参数目标搜索与多级适配器",
        "en": "Target Search & Chain Adapters",
        "desc_zh": "耦合激光目标参数搜索、系统链泵浦/接收端适配器与表面脉冲通量校核。",
        "desc_en": "Coupled laser target search, system-chain pump/receiver adapters & pulse surface fluence checks.",
    },
}


def map_category(name: str, raw_cat: str) -> str:
    raw = (raw_cat or "").lower()
    if any(k in name for k in ("thermal", "coupled_laser", "misalignment", "crystal_response", "cavity_mode", "resonator", "heat")):
        return "resonator_thermal"
    if any(k in name for k in ("q_switch", "cw_", "amplif", "modal_gain", "gain_curve", "pump_budget", "waveform_input", "transform_limited", "continuous_power")):
        return "laser_dynamics"
    if any(k in name for k in ("shg", "sfg", "dfg", "opa", "opo", "raman", "phase_match", "nonlinear", "crystal_directional", "resonant_")):
        return "nonlinear"
    if any(k in name for k in ("ultrafast", "dispersion", "compressor", "pulse_propagation")):
        return "ultrafast"
    if any(k in name for k in ("coating", "coherent", "diffract", "focal", "ray_", "field", "overlap", "map_comparison", "surface_load", "centroid")):
        return "wave_diffraction"
    if any(k in name for k in ("fit_", "measure_", "caustic", "predict_beam", "compare_beam", "holdout", "image_moments", "beam_width")):
        return "measurement"
    if any(k in name for k in ("lookup_", "material", "fiber_pump", "index", "medium")):
        return "materials_devices"
    if any(k in name for k in ("search_", "receiver", "adapt_", "target")):
        return "system_optimization"
    if "thermal" in raw or "cavity" in raw:
        return "resonator_thermal"
    if "nonlinear" in raw:
        return "nonlinear"
    if "measure" in raw or "image" in raw:
        return "measurement"
    if "dynamics" in raw or "gain" in raw:
        return "laser_dynamics"
    if "wave" in raw or "coating" in raw:
        return "wave_diffraction"
    return "system_optimization"


def _annotation_name(ann: Any) -> str:
    if ann is None:
        return "any"
    text = str(ann)
    text = re.sub(r"<class '([^']+)'>", r"\1", text)
    text = re.sub(r"typing\.Annotated\[([^,\]]+),.*?\]", r"\1", text)
    text = text.replace("typing.", "").replace("app.workbench.", "").replace("app.study_api.", "")
    if len(text) > 42:
        text = text[:39] + "..."
    return text


def extract_solvers() -> dict[str, Any]:
    sys.path.insert(0, str(BACKEND))
    from app.version import APP_VERSION
    from app.workbench.studies import BUILTINS
    from app.workbench.study_categories import study_category
    from app.workbench.study_examples import example_inputs

    class NeedsAttachment(Exception):
        """An example requires a real attachment in a running project."""

    def require_attachment():
        raise NeedsAttachment

    items = []
    for study in sorted(BUILTINS, key=lambda s: s.name):
        raw_cat = study_category(study.name)
        cat = map_category(study.name, raw_cat)
        fields = []
        for fname, finfo in study.inputs.model_fields.items():
            if fname.startswith("_"):
                continue
            is_req = finfo.is_required()
            default_val = None if is_req else finfo.default
            if callable(default_val) or default_val.__class__.__name__ == "PydanticUndefinedType":
                default_repr = None
            elif isinstance(default_val, (str, int, float, bool)) or default_val is None:
                default_repr = default_val
            else:
                default_repr = str(default_val)[:48]
            fields.append({
                "name": fname,
                "title": finfo.title or "",
                "type": _annotation_name(finfo.annotation),
                "required": is_req,
                "default": default_repr,
            })

        # Use the same validated, untruncated payload as the GUI. Never publish a synthetic attachment ID.
        try:
            ex = example_inputs(study, "BeamWeft", image_reference=require_attachment)
        except NeedsAttachment:
            ex = None

        items.append({
            "name": study.name,
            "title": study.title,
            "version": study.version,
            "category": cat,
            "raw_category": raw_cat,
            "scope": study.scope,
            "keywords": list(study.keywords),
            "metrics": dict(study.metrics),
            "input_ports": {k: {"quantity": p.quantity, "label": p.label, "unit": p.unit, "shape": p.shape}
                            for k, p in study.input_ports.items()},
            "output_ports": {k: {"quantity": p.quantity, "label": p.label, "unit": p.unit, "shape": p.shape}
                             for k, p in study.output_ports.items()},
            "uses_original_files": bool(study.uses_original_files),
            "fields": fields,
            "total_fields": len(fields),
            "example": ex,
        })

    return {
        "version": APP_VERSION,
        "count": len(items),
        "categories": CATEGORY_META,
        "solvers": items,
    }


def stage_curated_assets() -> list[str]:
    public = WEBSITE / "assets" / "workbench-2"
    public.mkdir(parents=True, exist_ok=True)
    staged = []
    for name in ("system-3d.png", "system-2d.png", "cavity.png", "weft-agent.png", "shared-mcp.png"):
        shutil.copyfile(REPO / "docs" / "images" / "2.0" / name, public / name)
        staged.append(name)
    for name in ("Ti-Sapphire-800.beamweft", "Yb-YAG-1030.beamweft"):
        project = REPO / "examples" / "v2" / name
        with zipfile.ZipFile(project) as package:
            manifest = json.loads(package.read("manifest.json"))
            history = json.loads(package.read("workbench-history.json"))
            sources = manifest["knowledge_sources"]
            if (manifest["attachments"] or any(s["source_type"] != "case" for s in sources) or
                    any(c["source_id"] not in {s["id"] for s in sources} for c in history["chunks"]) or
                    any(history[field] for field in ("sessions", "messages", "tasks", "steps", "tool_calls"))):
                raise ValueError(f"Exclude private data from public projects: {name}")
        shutil.copyfile(project, public / name)
        staged.append(name)
    return staged


class SectionExtractor(HTMLParser):
    VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}

    def __init__(self) -> None:
        super().__init__()
        self.in_main = False
        self.current_tag: str | None = None
        self.current_id: str | None = None
        self.heading_buf: list[str] = []
        self.heading_zh: list[str] = []
        self.heading_en: list[str] = []
        self.text_buf: list[str] = []
        self.text_zh: list[str] = []
        self.text_en: list[str] = []
        self.lang_stack: list[str | None] = []
        self.sections: list[dict[str, str]] = []
        self.page_title = ""
        self.in_title = False
        self.skip_depth = 0

    def _active_lang(self) -> str | None:
        for item in reversed(self.lang_stack):
            if item in {"zh", "en"}:
                return item
        return None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in self.VOID:
            return
        attr_map = dict(attrs)
        self.lang_stack.append(attr_map.get("data-lang"))
        if tag == "title":
            self.in_title = True
        if tag in {"script", "style", "svg", "nav"}:
            self.skip_depth += 1
            return
        if self.skip_depth:
            return
        if tag == "main" or ("docs-article" in (attr_map.get("class") or "")):
            self.in_main = True
        if self.in_main and tag in {"h1", "h2", "h3"}:
            self._flush()
            self.current_tag = tag
            self.current_id = attr_map.get("id") or ""
            self.heading_buf = []
            self.heading_zh = []
            self.heading_en = []
            self.text_buf = []
            self.text_zh = []
            self.text_en = []

    def handle_endtag(self, tag: str) -> None:
        if tag in self.VOID:
            return
        if self.lang_stack:
            self.lang_stack.pop()
        if tag == "title":
            self.in_title = False
        if tag in {"script", "style", "svg", "nav"} and self.skip_depth:
            self.skip_depth -= 1
            return
        if self.skip_depth:
            return
        if tag == "main":
            self.in_main = False
        if tag == self.current_tag:
            self.current_tag = None

    def handle_data(self, data: str) -> None:
        if self.in_title:
            self.page_title += data
            return
        if self.skip_depth or not self.in_main:
            return
        cleaned = " ".join(data.split())
        if not cleaned:
            return
        active = self._active_lang()
        if self.current_tag:
            self.heading_buf.append(cleaned)
            if active != "en":
                self.heading_zh.append(cleaned)
            if active != "zh":
                self.heading_en.append(cleaned)
        else:
            self.text_buf.append(cleaned)
            if active != "en":
                self.text_zh.append(cleaned)
            if active != "zh":
                self.text_en.append(cleaned)

    def _flush(self) -> None:
        heading = " ".join(self.heading_buf).strip()
        body = " ".join(self.text_buf).strip()
        if heading:
            self.sections.append({
                "id": self.current_id or "",
                "heading": heading,
                "heading_zh": " ".join(self.heading_zh).strip() or heading,
                "heading_en": " ".join(self.heading_en).strip() or heading,
                "snippet": body[:240],
                "text": body,
                "snippet_zh": " ".join(self.text_zh).strip()[:220] or body[:220],
                "snippet_en": " ".join(self.text_en).strip()[:220] or body[:220],
            })

    def finish(self) -> list[dict[str, str]]:
        self._flush()
        return self.sections


def build_search_index() -> int:
    entries = []
    for page in sorted(DOCS_DIR.rglob("index.html")):
        rel = page.relative_to(WEBSITE).as_posix()
        url = "/" + rel.removesuffix("index.html")
        parser = SectionExtractor()
        parser.feed(page.read_text(encoding="utf-8"))
        sections = parser.finish()
        page_title = parser.page_title.split("·")[0].strip() or url
        for sec in sections:
            entries.append({
                "url": url + (f"#{sec['id']}" if sec["id"] else ""),
                "page": page_title,
                "heading": html.unescape(sec["heading"]),
                "heading_zh": html.unescape(sec["heading_zh"]),
                "heading_en": html.unescape(sec["heading_en"]),
                "snippet": html.unescape(sec["snippet"]),
                "text": html.unescape(sec["text"]),
                "snippet_zh": html.unescape(sec["snippet_zh"]),
                "snippet_en": html.unescape(sec["snippet_en"]),
            })
    out = DOCS_DIR / "search-index.json"
    out.write_text(json.dumps(entries, ensure_ascii=False, indent=2), encoding="utf-8")
    return len(entries)


def main() -> None:
    DOCS_DIR.mkdir(parents=True, exist_ok=True)
    solvers = extract_solvers()
    (DOCS_DIR / "solvers-data.json").write_text(
        json.dumps(solvers, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    staged = stage_curated_assets()
    indexed = build_search_index()
    print(f"Exported {solvers['count']} solvers (v{solvers['version']}) -> docs/solvers-data.json")
    print(f"Staged {len(staged)} curated assets: {', '.join(staged)}")
    print(f"Indexed {indexed} documentation sections -> docs/search-index.json")


if __name__ == "__main__":
    main()

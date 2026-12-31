"""Build a self-contained BeamWeft PyPI wheel bundling the compiled 3D/2D Live Viewer assets.

Usage:
    python scripts/build_wheel.py [--skip-frontend] [--out dist]

Steps:
1. Optionally runs `npm run build` in `frontend/` to emit `frontend/dist/viewer.html` and `assets/`.
2. Copies the compiled Viewer static assets into `backend/beamweft/viewer_assets/` (gitignored).
3. Builds `dist/beamweft-<version>-py3-none-any.whl` via `pip wheel --no-deps --no-build-isolation`.
4. Audits the wheel contents to guarantee critical runtime files (`materials.json`, `laser_media.json`,
   `viewer.html`, `beamweft.png`, `demo_355nm.beamweft.json`, JS/CSS bundles) are present.
5. Cleans up `backend/beamweft/viewer_assets/` so the Git working tree remains spotless.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import shutil
import subprocess
import sys
from zipfile import ZipFile

REPO = Path(__file__).resolve().parents[1]
FRONTEND = REPO / "frontend"
DIST_FE = FRONTEND / "dist"
VIEWER_ASSETS = REPO / "backend" / "beamweft" / "viewer_assets"


def stage_viewer_assets() -> None:
    if not (DIST_FE / "viewer.html").is_file():
        raise FileNotFoundError(
            f"Missing {DIST_FE / 'viewer.html'}. Run `npm run build` in frontend/ first or omit --skip-frontend."
        )
    if VIEWER_ASSETS.exists():
        shutil.rmtree(VIEWER_ASSETS)
    VIEWER_ASSETS.mkdir(parents=True, exist_ok=True)
    for name in ("viewer.html", "beamweft.png", "THIRD-PARTY-LICENSES.md"):
        src = DIST_FE / name
        if src.is_file():
            shutil.copy2(src, VIEWER_ASSETS / name)
    shutil.copytree(DIST_FE / "assets", VIEWER_ASSETS / "assets")


def audit_wheel(whl: Path) -> None:
    required_suffixes = (
        "app/physics/data/materials.json",
        "app/physics/data/laser_media.json",
        "app/workbench/element_catalog.json",
        "beamweft/viewer_assets/viewer.html",
        "beamweft/viewer_assets/beamweft.png",
        "beamweft/examples/demo_355nm.beamweft.json",
    )
    with ZipFile(whl) as zf:
        names = set(zf.namelist())
        missing = [req for req in required_suffixes if req not in names]
        if missing:
            raise RuntimeError(f"Wheel {whl.name} is missing critical runtime files: {missing}")
        js_assets = [n for n in names if n.startswith("beamweft/viewer_assets/assets/") and n.endswith(".js")]
        if not js_assets:
            raise RuntimeError(f"Wheel {whl.name} is missing bundled Viewer JS assets.")
    size_mb = whl.stat().st_size / (1024 * 1024)
    print(f"[OK] Verified wheel: {whl} ({size_mb:.2f} MB, {len(names)} files, {len(js_assets)} JS chunks)")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--skip-frontend", action="store_true", help="Reuse existing frontend/dist without running npm run build")
    parser.add_argument("--out", type=Path, default=REPO / "dist", help="Output directory for wheel")
    args = parser.parse_args()

    if not args.skip_frontend:
        npm = shutil.which("npm") or shutil.which("npm.cmd")
        if not npm:
            raise RuntimeError("npm not found on PATH; build frontend/dist first or install Node.js.")
        print("1/3 Building frontend dual-entry bundle (index.html + viewer.html)...", flush=True)
        subprocess.run([npm, "run", "build"], cwd=FRONTEND, check=True)

    print("2/3 Staging viewer_assets & building Python wheel...", flush=True)
    out_dir = args.out.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    # Remove any old beamweft wheels in out_dir to avoid confusion
    for old in out_dir.glob("beamweft-*.whl"):
        old.unlink()

    stage_viewer_assets()
    try:
        subprocess.run(
            [sys.executable, "-m", "pip", "wheel", "--no-deps", "--no-build-isolation", "--wheel-dir", str(out_dir), str(REPO)],
            check=True,
        )
    finally:
        if VIEWER_ASSETS.exists():
            shutil.rmtree(VIEWER_ASSETS)
        build_tmp = REPO / "build"
        if build_tmp.exists():
            shutil.rmtree(build_tmp)

    wheels = sorted(out_dir.glob("beamweft-*.whl"))
    if not wheels:
        raise RuntimeError(f"No beamweft wheel emitted in {out_dir}")
    print("3/3 Auditing wheel contents...", flush=True)
    audit_wheel(wheels[-1])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

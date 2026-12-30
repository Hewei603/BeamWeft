"""Run a reproducible cavity, LBO and coating example through the installed workbench API."""
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def demonstrate(client):
    response = client.post("/api/cases", json={"title": "1064 nm · Nd:YAG / LBO"})
    response.raise_for_status()
    root = f"/api/cases/{response.json()['id']}/studies"
    catalogue = client.get(root + "/catalog")
    catalogue.raise_for_status()
    studies = {item["name"]: item for item in catalogue.json()["items"]}

    def run(name, inputs):
        method = studies[name]
        response = client.post(f"{root}/run/{name}", json={
            "provider": method["provider"], "version": method["version"], "inputs": inputs,
        })
        response.raise_for_status()
        result = response.json()
        print(name, result["study_record"]["execution"])
        return result

    # Cold-cavity eigenmode only. No gain, thermal loading or output-power claim.
    for length in (100, 250, 400, 550):
        cavity = run("analyze_optical_system", {
            "mode": "standing_wave", "wavelength_nm": 1064,
            "elements": [{"kind": "mirror", "name": "M1"},
                         {"kind": "space", "name": "Air", "length_mm": length},
                         {"kind": "mirror", "name": "M2", "radius_mm": 500}],
        })
        print(f"  L = {length} mm, stable = {cavity['stable_both_planes']}")
    pm = run("compute_phase_match", {"crystal": "lbo", "lambda1_nm": 1064, "pm_type": "I"})
    for solution in pm["solutions"]:
        print("  LBO", solution["plane"], "theta (deg)", solution["theta_deg"], "phi (deg)", solution["phi_deg"])
    film = run("compute_coating", {"config": {
        "nominal": {"function": "HR", "design_wavelength_nm": 1123},
        "query_wavelengths_nm": [1064], "aoi_deg": 0,
    }})
    print("  Nominal HR model only (not measured reflectance)", film["query_results"])


def main():
    with TemporaryDirectory(prefix="beamweft-study-") as tmp:
        os.environ.update(BEAMWEFT_NO_DOTENV="1", MIGRATE_LEGACY_ON_START="0",
                          AI_PROVIDER="mock", EMBEDDING_PROVIDER="local", RETRIEVAL_BACKEND="sql_json",
                          RERANKER_PROVIDER="none", AGENT_SETTINGS_FILE=str(Path(tmp) / "settings.json"),
                          UPLOAD_DIR=str(Path(tmp) / "uploads"), AUTO_CREATE_TABLES="true",
                          DATABASE_URL="sqlite:///" + (Path(tmp) / "app.db").as_posix())
        from fastapi.testclient import TestClient
        from app.main import app
        from app.database import engine

        try:
            with TestClient(app) as client:
                demonstrate(client)
        finally:
            engine.dispose()


if __name__ == "__main__":
    main()

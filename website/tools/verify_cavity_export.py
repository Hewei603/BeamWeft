"""Verify website cavity exports against the current desktop backend."""
import argparse
import math
import os
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]

CASES = [(1064, 50, math.inf, 200), (780, 60, 250, 180),
         (532, 70, -350, 180), (1030, 250, math.inf, 200),
         (1064, 100, math.inf, math.inf), (980, 100, 100, 100),
         (1064, 100, -150, 180), (1064, 100, 180, -150), (1064, 110, 220, math.inf)]


def check_round_trip(backend, temp):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.engine import URL
    from sqlalchemy.orm import Session

    sys.path.insert(0, str(backend))
    from app.api import workbench
    from app.auth.security import Principal, get_current_principal
    from app.database import get_db
    from app.open_case import open_package
    from app.storage_paths import database_path

    def scoped_session(engine):
        def session():
            with Session(engine) as connection:
                yield connection
        return session

    for nr, (wl, length, r1, r2) in enumerate(CASES):
        binary = temp / f"cavity-{nr}.beamweft"
        make = """
import {writeFile} from 'node:fs/promises';
const [moduleUrl, output, ...args] = process.argv.slice(1);
const {createCavityPackage} = await import(moduleUrl);
const [wavelengthNm, lengthMm, r1Mm, r2Mm] = args.map(Number);
const file = await createCavityPackage({wavelengthNm, lengthMm, r1Mm, r2Mm});
await writeFile(output, new Uint8Array(await file.arrayBuffer()));
"""
        params = ["Infinity" if math.isinf(n) else str(n) for n in (wl, length, r1, r2)]
        subprocess.run(["node", "--input-type=module", "-e", make,
                        (ROOT / "cavity-export.js").as_uri(), str(binary), *params], check=True)
        folder, marker = open_package(binary, temp / "opened")
        assert not marker["legacy"] and marker["opening_revision_id"] == 1
        db = create_engine(URL.create("sqlite", database=str(database_path(folder))))
        app = FastAPI()
        app.include_router(workbench.router)

        app.dependency_overrides[get_db] = scoped_session(db)
        app.dependency_overrides[get_current_principal] = lambda: Principal("desktop", "user")
        try:
            with TestClient(app) as client:
                endpoint = "/1/optical-project"
                loaded = client.get(endpoint, params={"revision_id": 1})
                assert loaded.status_code == 200, loaded.text
                original = loaded.json()["current"]["project"]
                system = original["system"]
                first, gap, last = system["elements"]
                assert (None if math.isinf(r1) else r1, None if math.isinf(r2) else r2) == (
                    first["radius_mm"], last["radius_mm"])
                assert system["wavelength_nm"] == wl and gap["length_mm"] == length and gap["n"] == 1
                response = client.post(endpoint + "/preview", json={"system": system},
                                       headers={"X-BeamWeft-Source-Revision": "1"})
                assert response.status_code == 200, response.text
                planes = response.json()["planes"]
                product = (1 - length/r1) * (1 - length/r2)
                assert len(planes) == 2
                for plane in planes.values():
                    assert math.isclose(plane["m"], 2*product - 1, abs_tol=1e-10)
                    assert plane["stable"] == (0 < product < 1)
                    if plane["stable"]:
                        assert len(plane["profile"]) > 2
                gap["length_mm"] += 1
                saved = client.post(endpoint, json={"project": original, "base_revision_id": 1,
                                                    "change_note": "Changed mirror spacing after import"})
                assert saved.status_code == 200, saved.text
                assert saved.json()["revision_id"] == 2
                again = client.get(endpoint).json()["current"]
                assert again["project"]["system"]["elements"][1]["length_mm"] == length + 1
                assert again["analysis"]["planes"]
        finally:
            db.dispose()
        print(f"PASS {wl} nm, L={length}, R1={r1}, R2={r2}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backend", type=Path, default=ROOT.parent / "backend",
                        help="BeamWeft backend directory from the same release.")
    backend = parser.parse_args().backend.resolve()
    if not (backend / "app" / "__init__.py").is_file():
        parser.error("Please provide the backend directory with --backend.")
    with TemporaryDirectory(prefix="beamweft-native-cavity-") as directory:
        temp = Path(directory)
        os.environ.update(BEAMWEFT_NO_DOTENV="1", DATABASE_URL="sqlite:///:memory:",
                          UPLOAD_DIR=str(temp / "uploads"), VECTOR_STORE_DIR=str(temp / "vector_store"))
        previous = Path.cwd()
        try:
            os.chdir(temp)
            check_round_trip(backend, temp)
        finally:
            os.chdir(previous)

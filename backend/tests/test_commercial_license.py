from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import base64
import json
from pathlib import Path
import sys

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from app import commercial_license as license
from app import license_edition

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from license_issuer import register, issue


@pytest.fixture
def commercial(tmp_path, monkeypatch):
    key = Ed25519PrivateKey.generate()
    monkeypatch.setattr(license_edition, "COMMERCIAL_BUILD", True)
    monkeypatch.setattr(license_edition, "ISSUER_PUBLIC_KEY", base64.b64encode(key.public_key().public_bytes_raw()).decode())
    monkeypatch.setattr(license, "license_dir", lambda: tmp_path / "installed")
    monkeypatch.setattr(license, "device_request", lambda: "BW1-" + "a"*64)
    return key


def order(home, key, products=("desktop",), name="LAB-1", days=15, seats=1):
    today = license.utc_today()
    register(home, name, "lab", seats, products, today.isoformat(), (today + timedelta(days=days)).isoformat())
    return issue(home, name, license.device_request(), key)


def test_clock_guard_allows_one_day_rollback_and_detects_tampering(tmp_path, monkeypatch):
    import sqlite3
    from datetime import datetime, timezone

    class TestClock(datetime):
        instant = datetime(2026, 1, 7, tzinfo=timezone.utc)

        @classmethod
        def now(cls, tz=None):
            return cls.instant

    monkeypatch.setattr(license, "datetime", TestClock)
    monkeypatch.setattr(license, "license_dir", lambda: tmp_path)
    monkeypatch.setattr(license, "device_request", lambda: "BW1-clock-test")
    license._observe_clock()
    TestClock.instant -= timedelta(hours=24)
    license._observe_clock()
    TestClock.instant -= timedelta(microseconds=1)
    with pytest.raises(license.LicenseError) as rolled_back:
        license._observe_clock()
    assert rolled_back.value.reason == "clock_rollback"
    with sqlite3.connect(tmp_path / "entitlements.sqlite") as db:
        db.execute("UPDATE clock_guard SET max_seen_utc = ?", (TestClock.instant.isoformat(),))
    with pytest.raises(license.LicenseError) as tampered:
        license._observe_clock()
    assert tampered.value.reason == "clock_guard"


def test_seat_is_atomic_idempotent_and_isolated(tmp_path, commercial):
    today = license.utc_today()
    for _ in range(2):
        register(tmp_path, "INV", "personal", 1, ["desktop"], today.isoformat(), today.isoformat())
    with pytest.raises(ValueError, match="different"):
        register(tmp_path, "INV", "personal", 1, ["toolkit"], today.isoformat(), today.isoformat())

    def allocate(i):
        try:
            device = "BW1-" + str(i)*64
            return device, issue(tmp_path, "INV", device, commercial)
        except ValueError as exc:
            assert "seats" in str(exc)
            return None
    with ThreadPoolExecutor(2) as pool:
        ok = [r for r in pool.map(allocate, [1,2]) if r]
    assert len(ok) == 1
    assert issue(tmp_path, "INV", ok[0][0], commercial) == ok[0][1]


def test_install_separate_bundle_and_renewal(tmp_path, commercial, monkeypatch):
    initial = order(tmp_path, commercial, name="D", days=70)
    license.install_license(initial, "desktop")
    assert license.license_status("toolkit")["reason"] == "missing"
    combo = order(tmp_path, commercial, ("desktop","toolkit"), name="DT")
    assert license.install_license(combo, "toolkit")["order"] == "DT"
    assert license.license_status("desktop")["order"] == "D"
    today = license.utc_today()
    monkeypatch.setattr(license, "utc_today", lambda: today + timedelta(days=16))
    assert license.require_entitlement("desktop")["active"]
    assert license.license_status("toolkit")["reason"] == "expired"
    monkeypatch.setattr(license, "device_request", lambda: "BW1-" + "2"*64)
    assert license.license_status("desktop")["reason"] == "wrong_device"


def test_runtime_gates_paid_calculation_and_preserves_export(client, tmp_path, commercial, monkeypatch):
    monkeypatch.setattr(license_edition,"COMMERCIAL_BUILD",False)
    case_id = client.post("/api/cases",json={"title":"Previously saved"}).json()["id"]
    monkeypatch.setattr(license_edition,"COMMERCIAL_BUILD",True)
    assert client.get("/api/license/status").json()["device"] == license.device_request()
    assert client.post(f"/api/cases/{case_id}/workbench/runs", json={"message": "Compute a cavity"}).status_code == 402
    assert client.post(f"/api/cases/{case_id}/optical-project/preview", json={}).status_code == 402
    assert client.get(f"/api/cases/{case_id}/project-file").content.startswith(b"PK")
    text = order(tmp_path, commercial)
    corrupt = json.loads(text)
    corrupt["entitlement"]["valid_until"] = "2099-12-31"
    assert client.post("/api/license/install",json={"certificate":json.dumps(corrupt)}).status_code == 422
    assert client.post("/api/license/install",json={"certificate":text}).json()["active"]
    assert client.post("/api/cases",json={"title":"Activated"}).status_code == 201
    assert license.license_status("toolkit")["active"] is False
    with pytest.raises(license.LicenseError, match="没有所选产品"):
        license.install_license(text,"toolkit")

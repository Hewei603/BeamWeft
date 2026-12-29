"""Keep the two desktop-only entry points under the configured principal policy."""
import pytest

from app import license_api
from app.config import get_settings


@pytest.mark.parametrize("method,path", [("GET", "status"), ("POST", "install")])
def test_license_uses_configured_principal_before_any_device_operation(client, monkeypatch, method, path):
    settings = get_settings()
    monkeypatch.setattr(settings, "require_auth", True)
    monkeypatch.setattr(settings, "api_key", "isolated-fixture")
    calls = []

    def fixture(*args):
        calls.append(args)
        return {"active": True}

    monkeypatch.setattr(license_api, "license_status", fixture)
    monkeypatch.setattr(license_api, "install_license", fixture)
    body = {"json": {"certificate": "fixture"}} if method == "POST" else {}
    url = f"/api/license/{path}"
    response = client.request(method, url, **body)
    assert (response.status_code, calls) == (401, [])
    ok = client.request(method, url, headers={"X-BeamWeft-API-Key": "isolated-fixture"}, **body)
    assert ok.status_code == 200 and len(calls) == 1

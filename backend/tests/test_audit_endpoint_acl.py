"""Audit the same FastAPI dependencies and local transport used at runtime."""
import json
import sys

from fastapi import APIRouter, Depends, FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api import mcp_workbench
from app.auth.security import get_current_principal
from app.database import get_db
from app.main import app
from app.mcp import local
from scripts.audit_endpoint_acl import audit_routes, main, registered_routes, route_record


def test_registered_api_coverage_includes_hidden_mcp_routes():
    report = audit_routes(app)
    assert not report["findings"]
    summary = report["summary"]
    assert summary["protected_routes"] == summary["api_routes"] == summary["principal_routes"] + 7
    assert summary["mcp_routes"] == 7
    mcp = [row for row in report["routes"] if row["protection"] == "mcp"]
    assert all(not row["requires_principal"] and "workspace" in row["dependencies"] for row in mcp)
    assert sum("selected" in row["dependencies"] for row in mcp) == 4
    tools = next(route for route in registered_routes(app) if route.path == "/api/mcp/tools")
    assert route_record(tools)["protection"] == "mcp"


def test_hidden_nested_router_preserves_prefix_and_inherited_dependencies():
    api = FastAPI()
    child = APIRouter()
    child.get("/probe")(lambda: {})
    parent = APIRouter()
    parent.include_router(child, prefix="/internal", include_in_schema=False)
    api.include_router(parent, prefix="/api", dependencies=[Depends(get_current_principal)])
    api.include_router(parent, prefix="/api/open")
    rows = {row["path"]: row for row in audit_routes(api)["routes"]}
    assert rows["/api/internal/probe"]["protection"] == "principal"
    assert rows["/api/open/internal/probe"]["finding"] == "api_endpoint_without_principal_dependency"


def test_cli_rejects_empty_api_coverage(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr("app.main.app", FastAPI())
    monkeypatch.setattr(sys, "argv", ["audit_endpoint_acl.py", "--output", str(tmp_path / "routes.json"),
                                      "--fail-on-findings"])
    with pytest.raises(SystemExit) as exc:
        main()
    assert exc.value.code == 1
    assert "No API routes discovered" in capsys.readouterr().err


def test_cli_reports_and_rejects_an_unprotected_route(tmp_path, monkeypatch):
    api = FastAPI()
    api.get("/api/unprotected")(lambda: {})
    output = tmp_path / "audit.json"
    monkeypatch.setattr("app.main.app", api)
    monkeypatch.setattr(sys, "argv", ["audit_endpoint_acl.py", "--output", str(output), "--fail-on-findings"])
    with pytest.raises(SystemExit) as exc:
        main()
    assert exc.value.code == 1
    report = json.loads(output.read_text(encoding="utf-8"))
    assert report["summary"]["protected_routes"] == 0
    assert report["summary"]["findings"] == 1
    assert report["findings"][0]["path"] == "/api/unprotected"


def _audit_one(path, *dependencies, guard=local.guard):
    api = FastAPI()
    if guard is not None:
        api.middleware("http")(guard)

    # Even an endpoint with the exact name of a trusted dependency is just a handler.
    @api.get(path, dependencies=[Depends(dep) for dep in dependencies])
    def get_current_principal():
        return {}

    return audit_routes(api)["routes"][0]


def test_principal_requires_a_real_dependency_even_on_similar_paths():
    def user(principal=Depends(get_current_principal)):
        return principal

    assert _audit_one("/api/example", user)["protection"] == "principal"
    for path, deps in (
        ("/api/example", []),
        ("/api/mcp-other", [mcp_workbench.workspace]),
        ("/api/other", [mcp_workbench.selected]),
    ):
        assert _audit_one(path, *deps)["finding"] == "api_endpoint_without_principal_dependency"


@pytest.mark.parametrize("trusted,path,other_dependencies,finding", [
    (get_current_principal, "/api/ordinary", [], "api_endpoint_without_principal_dependency"),
    (mcp_workbench.workspace, "/api/mcp/tools", [], "mcp_endpoint_without_workspace_dependency"),
    (mcp_workbench.selected, "/api/mcp/cases/{case_id}", [mcp_workbench.workspace],
     "mcp_case_endpoint_without_selected_dependency"),
])
def test_a_named_impostor_is_not_an_authorization_dependency(trusted, path, other_dependencies, finding):
    def impostor():
        return True

    impostor.__name__ = trusted.__name__
    impostor.__module__ = trusted.__module__
    row = _audit_one(path, *other_dependencies, impostor)
    assert row["finding"] == finding
    assert row["protection"] is None


def test_mcp_requires_real_transport_and_workspace_even_with_a_principal():
    async def guard(request, call_next):
        return await call_next(request)

    for transport in (None, guard):
        row = _audit_one("/api/mcp/tools", mcp_workbench.workspace, guard=transport)
        assert row["finding"] == "mcp_endpoint_without_transport_guard"
    for dependencies in ([], [get_current_principal]):
        row = _audit_one("/api/mcp/tools", *dependencies)
        assert row["finding"] == "mcp_endpoint_without_workspace_dependency"
    assert _audit_one("/api/mcp/tools", mcp_workbench.workspace)["protection"] == "mcp"


def test_case_endpoint_requires_selection_and_accepts_its_nested_workspace():
    path = "/api/mcp/cases/{case_id}"
    assert _audit_one(path, mcp_workbench.workspace)["finding"] == "mcp_case_endpoint_without_selected_dependency"
    assert _audit_one(path, mcp_workbench.selected)["protection"] == "mcp"


def test_real_mcp_dependencies_reject_missing_credentials_and_foreign_documents(monkeypatch):
    api = FastAPI()
    api.middleware("http")(local.guard)
    api.include_router(mcp_workbench.router, prefix="/api")
    api.state.mcp_token = "local-test-token"
    api.state.mcp_port = 42110
    api.state.mcp_server = None
    api.state.mcp_active = 0
    api.dependency_overrides[get_db] = lambda: None  # A foreign document must fail before any database read.
    monkeypatch.setattr(mcp_workbench.get_settings(), "require_auth", False)
    auth = {local.HEADER: api.state.mcp_token}
    with TestClient(api, base_url="http://127.0.0.1:42110", client=("127.0.0.1", 45123)) as client:
        assert client.get("/api/mcp/tools", headers=auth).status_code == 403
        api.state.mcp_workspace = {"kind": "document", "case_id": 7}
        assert client.get("/api/mcp/tools").status_code == 403
        assert client.get("/api/mcp/tools", headers={local.HEADER: "wrong-token"}).status_code == 403
        assert client.get("/api/mcp/cases/8", headers=auth).status_code == 404
        assert client.get("/api/mcp/tools", headers=auth).status_code == 200
        monkeypatch.setattr(mcp_workbench.get_settings(), "require_auth", True)
        assert client.get("/api/mcp/tools", headers=auth).status_code == 403

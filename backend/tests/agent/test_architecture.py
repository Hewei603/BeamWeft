"""Boundaries between the current Harness, live MCP and scientific workflow."""
from pathlib import Path

from app.agent import service, tools
from app.api import workbench_runs
from app.mcp import external
from scripts.audit_endpoint_acl import registered_routes
from scripts.build_desktop_trial import runtime_sources


def test_only_project_scoped_agent_runs_are_registered(client):
    paths = {route.path for route in registered_routes(client.app)}
    assert "/api/cases/{case_id}/workbench/runs" in paths
    assert not any(path == "/api/agent" or path.startswith("/api/agent/") for path in paths)
    for route in ("/api/agent/chat", "/api/agent/tasks", "/api/agent/sessions"):
        assert client.post(route, json={}).status_code == 404
    case = client.post("/api/cases", json={"title": "Harness smoke test"}).json()
    assert client.get(f"/api/cases/{case['id']}/workbench").status_code == 200
    assert workbench_runs.service is service
    assert external.tools is tools
    assert service.execute is tools.execute
    assert service.STUDIES is tools.STUDIES


def test_packaged_harness_has_one_owner_and_its_runtime_catalogue():
    root = Path(service.__file__).resolve().parents[1]
    files = {p.resolve().relative_to(root).as_posix() for p in runtime_sources()
             if p.resolve().is_relative_to(root)}
    assert {"agent/service.py", "agent/action_labels.json", "agent/tools.py",
            "agent/design_harness.py", "api/workbench_runs.py", "mcp/external.py", "mcp/local.py"} <= files
    retired = {
        "api/agent.py", "agent/orchestrator.py", "agent/planner.py", "agent/guardrails.py",
        "agent/memory.py", "agent/router.py", "agent/schemas.py", "agent_settings.py",
        "mcp_local.py", "workbench/external.py", "workbench/service.py",
        "workbench/action_labels.json", "workbench/tools.py", "workbench/design_harness.py",
    }
    assert not files.intersection(retired)
    assert not {path for path in retired if (root / path).exists()}
    assert all((root / file).is_file() for file in files)

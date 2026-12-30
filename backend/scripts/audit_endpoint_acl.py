from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Iterator
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, routing
from fastapi.routing import APIRoute
from starlette.middleware.base import BaseHTTPMiddleware


ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
DEFAULT_OUTPUT = ROOT / "docs" / "benchmarks" / "latest_endpoint_acl_audit.json"

if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

PUBLIC_ENDPOINTS = {
    ("GET", "/"),
    ("GET", "/health"),
    ("GET", "/docs"),
    ("GET", "/openapi.json"),
    ("GET", "/redoc"),
}


def registered_routes(app: FastAPI) -> Iterator[APIRoute | routing.RouteContext]:
    """Yield mounted HTTP operations with their full paths and effective dependencies."""
    # Newer FastAPI keeps included routers grouped. Older versions expose a flat list.
    contexts = getattr(routing, "iter_route_contexts", iter)
    for route in contexts(app.routes):
        if isinstance(getattr(route, "original_route", route), APIRoute):
            yield route


def dependency_calls(dependant: Any) -> Iterator[Any]:
    """Walk nested Depends declarations, excluding the endpoint itself."""
    for child in dependant.dependencies:
        if child.call is not None:
            yield child.call
        yield from dependency_calls(child)


def route_record(route: APIRoute | routing.RouteContext, *, app: FastAPI | None = None) -> dict[str, Any]:
    from app.api import mcp_workbench
    from app.auth.security import get_current_principal
    from app.mcp import local

    methods = sorted(method for method in route.methods if method not in {"HEAD", "OPTIONS"})
    calls = tuple(dependency_calls(route.dependant))
    deps = sorted({getattr(call, "__name__", type(call).__name__) for call in calls})
    requires_principal = any(call is get_current_principal for call in calls)
    public_methods = [method for method in methods if (method, route.path) in PUBLIC_ENDPOINTS]
    should_be_protected = route.path.startswith("/api/")
    protection = None
    finding = None
    if local.is_mcp(route.path):
        # The transport checks the local client and token. Workspace and case
        # dependencies independently restrict which data that client can use.
        owner = app if app is not None else route.dependency_overrides_provider
        has_guard = any(
            middleware.cls is BaseHTTPMiddleware and middleware.kwargs.get("dispatch") is local.guard
            for middleware in getattr(owner, "user_middleware", ())
        )
        if not has_guard:
            finding = "mcp_endpoint_without_transport_guard"
        elif not any(call is mcp_workbench.workspace for call in calls):
            finding = "mcp_endpoint_without_workspace_dependency"
        elif "case_id" in route.param_convertors and not any(call is mcp_workbench.selected for call in calls):
            finding = "mcp_case_endpoint_without_selected_dependency"
        else:
            protection = "mcp"
    elif requires_principal:
        protection = "principal"
    elif should_be_protected:
        finding = "api_endpoint_without_principal_dependency"
    return {
        "path": route.path,
        "methods": methods,
        "name": route.name,
        "dependencies": deps,
        "requires_principal": requires_principal,
        "protection": protection,
        "public_methods": public_methods,
        "should_be_protected": should_be_protected,
        "finding": finding,
    }


def audit_routes(app: FastAPI) -> dict[str, Any]:
    records = [route_record(route, app=app) for route in registered_routes(app)]
    findings = [record for record in records if record["finding"]]
    api_routes = [record for record in records if record["should_be_protected"]]
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "summary": {
            "total_routes": len(records),
            "api_routes": len(api_routes),
            "protected_routes": sum(r["protection"] is not None for r in api_routes),
            "principal_routes": sum(r["protection"] == "principal" for r in api_routes),
            "mcp_routes": sum(r["protection"] == "mcp" for r in api_routes),
            "findings": len(findings),
        },
        "findings": findings,
        "routes": records,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Audit FastAPI principal and local MCP authorization coverage.")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--fail-on-findings", action="store_true")
    args = parser.parse_args()

    from app.main import app

    report = audit_routes(app)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report["summary"], ensure_ascii=False, indent=2))
    print(f"REPORT_PATH={args.output}")
    if args.fail_on_findings and not report["summary"]["api_routes"]:
        print("No API routes discovered. Check the application and FastAPI route traversal.", file=sys.stderr)
        raise SystemExit(1)
    if report["findings"] and args.fail_on_findings:
        raise SystemExit(1)


if __name__ == "__main__":
    main()

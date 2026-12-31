"""BeamWeft stdio bridge. Live operations always go through the selected desktop service."""
import asyncio
import json
from pathlib import Path
import re
import subprocess
import sys
from typing import Any
from uuid import UUID, uuid4

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
PAGE_SIZE = 8000
TRIAL_GUIDE = ("Use beamweft_try for read, compute, save_optical_variant and begin_optical_study. "
               "Other writes require beamweft_call and may change the saved model.")


def offline(arguments):
    """Run the unified BeamWeft 2.1 Headless CLI / 15-tool MCP server directly without a database."""
    cmd = arguments or ["mcp", "serve"]
    if cmd == ["mcp"]:
        cmd = ["mcp", "serve"]
    return subprocess.call([sys.executable, "-X", "utf8", "-u", "-m", "beamweft", *cmd])


class Pages:
    """Small per-stdio-session cache. Reading another page must never rerun an operation."""

    def __init__(self):
        self.saved = {}

    def present(self, value):
        text = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        if len(text) <= PAGE_SIZE:
            return value
        key = uuid4().hex
        summary = {k: value[k] for k in ("workspace_id", "case_id", "version", "revision_id", "chain_id",
                                        "operation_id", "request_id", "status", "replayed", "scope")
                   if k in value}
        if isinstance(result := value.get("result"), dict):
            summary["result_summary"] = {k: result[k] for k in (
                "id", "revision_id", "chain_id", "artifact_id", "status", "recomputed_status") if k in result}
            if isinstance(spatial := result.get("spatial"), dict):
                summary["result_summary"]["spatial"] = {
                    k: spatial[k] for k in ("status", "field_record_id") if k in spatial}
            if isinstance(study := result.get("study_record"), dict):
                summary["result_summary"]["study_id"] = study.get("id")
        self.saved[key] = (text, summary)
        # Keep at least the last response, even for a very large scientific output.
        while len(self.saved) > 1 and (len(self.saved) > 8 or sum(len(t) for t, _ in self.saved.values()) > 16_000_000):
            del self.saved[next(iter(self.saved))]
        return self.read(key, 0)

    def read(self, key, offset, path=None):
        if key not in self.saved:
            raise ValueError("Page expired. Read the saved record again. Do not rerun the original write.")
        text, summary = self.saved[key]
        if path:
            if offset:
                raise ValueError("Use offset=0 to select a field. Continue from the returned page_id afterwards.")
            value = json.loads(text)
            for part in path:
                if isinstance(value, dict) and part in value:
                    value = value[part]
                elif isinstance(value, list) and isinstance(part, int) and 0 <= part < len(value):
                    value = value[part]
                else:
                    hint = (f"Available fields: {list(value)[:30]}" if isinstance(value, dict)
                            else f"Array length: {len(value)}" if isinstance(value, list) else "Reached a scalar.")
                    raise ValueError(f"Missing field or array index: {part}. {hint[:700]}")
            return self.present({"value": value})
        if not 0 <= offset < len(text):
            raise ValueError(f"Offset must be between 0 and {len(text) - 1}.")
        stop = offset + PAGE_SIZE
        return {**summary, "page_id": key, "offset": offset, "total_chars": len(text),
                "text": text[offset:stop], "next_offset": stop if stop < len(text) else None,
                "format": "JSON fragment. Continue with beamweft_page and concatenate text in offset order."}


def workspaces(open_library):
    from app.mcp.local import discover, ensure

    try:
        active = discover()
        if not active or (open_library and not any(w["kind"] == "library" for w in active)):
            active = [*active, ensure()]
    except Exception:
        raise ValueError("Could not open the local library. Open BeamWeft and retry beamweft_workspaces.") from None
    return {"mode": "live", "workspaces": [
        {key: w.get(key) for key in ("workspace_id", "kind", "label", "case_id", "headless")} for w in active
    ]}


def describe(data, name, query, definition, full):
    """Show the actual installed contracts incrementally, keeping large $defs off the first screen."""
    for entry in data["tools"]:
        entry.setdefault("preferred_tool", "beamweft_call")
    if full or query and not name:
        return data
    if not name:
        return {"workspace_id": data["workspace_id"], "operations": {
            access: [tool["name"] for tool in data["tools"] if tool["access"] == access]
            for access in ("read", "compute", "write")
        }, "next": "Use name for inputs or query for descriptions. " + TRIAL_GUIDE}
    tool, = data["tools"]
    schema = tool["schema"]
    definitions = schema.get("$defs", {})
    if definition and definition not in definitions:
        raise ValueError("Unknown definition. Available names: " + ", ".join(definitions))
    if definitions:
        tool["schema"] = definitions[definition] if definition else {k: v for k, v in schema.items() if k != "$defs"}
        tool["schema_view"] = definition or "root"
        tool["definitions"] = list(definitions)
        tool["next"] = "Resolve $refs with the same name and definition, or pass full=true for complete JSON Schema."
    if not definition and name in {"save_optical_project", "save_optical_variant", "save_system_chain"}:
        # Small, executable syntax examples only. Existing IDs and model inputs always come from the case.
        project = {
            "title": "Example path",
            "system": {"mode": "single_pass", "wavelength_nm": 1064, "input_radius_mm": 0.3,
                       "elements": [{"uid": "gap", "kind": "space", "name": "Air", "length_mm": 105}]},
            "observation_planes": [{"uid": "end", "name": "Exit", "target_uid": "gap", "depth_mm": 105}],
        }
        if name == "save_system_chain":
            example = {"graph": {"title": "Example field propagation", "nodes": [
                {"kind": "layout", "uid": "path", "label": "Source", "project": project},
                {"kind": "study", "uid": "field", "label": "Detector", "section": "path",
                 "method": "propagate_coherent_field", "inputs": {"samples": 128, "plane_uid": "end"}}],
                "edges": [{"from_node": "path", "from_port": "v1/layout", "to_node": "field",
                           "to_input": "layout", "registration": "Same axis and exit plane"}]}}
        elif name == "save_optical_project":
            example = {"base_revision_id": None, "project": project, "change_note": "Initial path"}
        else:
            example = {"base_revision_id": None, "source_revision_id": None, "project": project, "variant_name": "Trial"}
        tool["example_arguments"] = example
        tool["example_scope"] = ("Empty case only. For edits use the saved model, its UIDs and revision_id or "
                                 "chain_id as parent_id. The example values are not experimental data.")
    return data


def request(workspace_id, path, *, params=None, body=None):
    import httpx
    from app.mcp.local import HEADER, PREFIX, ensure

    if not workspace_id.strip():
        raise ValueError("Select an explicit workspace_id from beamweft_workspaces.")
    try:
        target = ensure(workspace_id)
    except Exception:
        raise ValueError("Workspace unavailable. Reopen it and select it again with beamweft_workspaces.") from None
    origin, token = target["origin"], target["token"]
    if (target["workspace_id"] != workspace_id or not token
            or not re.fullmatch(r"http://127\.0\.0\.1:[0-9]{1,5}", origin)):
        raise ValueError("Workspace identity changed. Select the workspace again with beamweft_workspaces.")
    request_id = (body or {}).get("request_id")
    retry = (f" Reuse request_id={request_id} only with the identical operation." if request_id else "")
    try:
        # No system proxies, user-supplied URLs, redirects or automatic write retries.
        response = httpx.request(
            "GET" if body is None else "POST", origin + PREFIX + path,
            headers={HEADER: token}, params=params, json=body,
            trust_env=False, follow_redirects=False, timeout=httpx.Timeout(600, connect=5),
        )
        data = response.json() if response.is_success or "json" in response.headers.get("content-type", "") else {}
    except (httpx.HTTPError, ValueError):
        raise ValueError("Workspace response unavailable. Check beamweft_case or beamweft_cases before retrying."
                         + retry) from None
    if not response.is_success:
        detail = json.dumps(data.get("detail", data) if isinstance(data, dict) and data
                            else "Check the workspace and reconnect.", ensure_ascii=False)
        detail = detail.replace(token, "[private]").replace(origin, "[local]")[:3000]
        refresh = " Read beamweft_case and compare versions before editing." if response.status_code == 409 else ""
        raise ValueError(f"BeamWeft HTTP {response.status_code}: {detail}.{refresh}{retry}")
    if not isinstance(data, dict):
        raise ValueError("Unexpected workspace response. Check the saved state." + retry)
    return {**data, "workspace_id": workspace_id, **({"request_id": request_id} if request_id else {})}


def serve():
    try:
        from mcp.server.mcpserver import MCPServer
    except ImportError:
        from mcp.server.fastmcp import FastMCP as MCPServer
    from mcp.types import ToolAnnotations
    from pydantic import PositiveInt

    server = MCPServer(
        "BeamWeft",
        instructions=(
            "Live BeamWeft workbench. Start with beamweft_workspaces, then beamweft_cases and beamweft_case. "
            "Use the selected workspace_id and case_id together. Read saved versions, never assume a UI draft "
            "is saved. Check access and schema with beamweft_tools. " + TRIAL_GUIDE + " "
            "After a conflict, reread and compare. File write-back is separate and requires explicit user intent."
        ),
        log_level="WARNING",
    )
    pages = Pages()
    read = ToolAnnotations(readOnlyHint=True, openWorldHint=False)
    create = ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=False)
    write = ToolAnnotations(readOnlyHint=False, destructiveHint=True, openWorldHint=False)

    async def call(workspace_id, path, **kwargs):
        data = await asyncio.to_thread(request, workspace_id, path, **kwargs)
        return pages.present(data)

    @server.tool(annotations=create)
    async def beamweft_workspaces(open_library: bool = False) -> dict[str, Any]:
        """List live library/document workspaces. Start the library if none are open or open_library is true."""
        return pages.present(await asyncio.to_thread(workspaces, open_library))

    @server.tool(annotations=read)
    async def beamweft_cases(workspace_id: str) -> dict[str, Any]:
        """List saved cases in one workspace. A case_id is only meaningful within that workspace."""
        return await call(workspace_id, "/cases")

    @server.tool(annotations=create)
    async def beamweft_create_case(workspace_id: str, title: str) -> dict[str, Any]:
        """Create a new persistent case in the selected library and return its initial state."""
        return await call(workspace_id, "/cases", body={"title": title})

    @server.tool(annotations=read)
    async def beamweft_case(workspace_id: str, case_id: PositiveInt) -> dict[str, Any]:
        """Read saved case state, revision_id, chain_id, recent operations and the version for the next call."""
        return await call(workspace_id, f"/cases/{case_id}")

    @server.tool(annotations=read)
    async def beamweft_tools(workspace_id: str, query: str = "", name: str = "",
                             definition: str = "", full: bool = False) -> dict[str, Any]:
        """List operations by access, search with query, or use name for inputs and preferred_tool.
        Use beamweft_try for reads, calculations and trials. Main model writes require beamweft_call.
        Use definition with name for a nested type (e.g. EditableElement), or full=true for the complete contract.
        """
        if definition and (not name or full):
            raise ValueError("Use definition with name and full=false.")
        params = {key: val for key, val in {"query": query, "name": name}.items() if val}
        data = await asyncio.to_thread(request, workspace_id, "/tools", params=params)
        return pages.present(describe(data, name, query, definition, full))

    async def operate(endpoint, workspace_id, case_id, version, name, arguments, request_id):
        body = {"name": name, "arguments": arguments, "version": version, "request_id": str(request_id or uuid4())}
        return await call(workspace_id, f"/cases/{case_id}/{endpoint}", body=body)

    @server.tool(annotations=create)
    async def beamweft_try(workspace_id: str, case_id: PositiveInt, version: str, name: str,
                           arguments: dict, request_id: UUID | None = None) -> dict[str, Any]:
        """Read, compute or save a separate trial on a saved version. Inspect inputs with beamweft_tools.
        Supports read, compute, save_optical_variant and begin_optical_study. May append results and history.
        Cannot replace the main optical path, save a system chain or write back a file.
        Reuse a UUID only for identical retries. Use beamweft_page for long results.
        """
        return await operate("trial", workspace_id, case_id, version, name, arguments, request_id)

    @server.tool(annotations=write)
    async def beamweft_call(workspace_id: str, case_id: PositiveInt, version: str, name: str,
                            arguments: dict, request_id: UUID | None = None) -> dict[str, Any]:
        """Perform an authorized operation that may change the main model or system chain.
        Use beamweft_tools(name=...) first. Prefer beamweft_try for reads, calculations and trials.
        Always supply the exact saved version. Reuse a UUID only for identical retries.
        For long results, continue with beamweft_page using page_id and next_offset. Never repeat a write to page.
        """
        return await operate("tools", workspace_id, case_id, version, name, arguments, request_id)

    @server.tool(annotations=write)
    async def beamweft_save_document(workspace_id: str, case_id: PositiveInt, version: str) -> dict[str, Any]:
        """Write saved work back to the open .beamweft file only when explicitly requested. Excludes UI drafts."""
        return await call(workspace_id, f"/cases/{case_id}/save", body={"version": version})

    @server.tool(annotations=read)
    async def beamweft_page(page_id: str, offset: int = 0, path: list[str | int] | None = None) -> dict[str, Any]:
        """Pass next_offset as offset until null, or select a field with path such as ["tools",0,"schema","properties"].
        Selection starts at offset 0 and returns value or a new page_id. Pages only live in this session.
        """
        return pages.read(page_id, offset, path)

    server.run(transport="stdio")


if __name__ == "__main__":
    args = sys.argv[1:]
    if args[:1] == ["--offline"]:
        sys.exit(offline(args[1:]))
    if args in ([], ["mcp"]):
        serve()
    else:
        print("Usage: beamweft_mcp.py [mcp]  |  --offline [mcp | COMMAND ...]")
        sys.exit(0 if args in (["-h"], ["--help"]) else 2)

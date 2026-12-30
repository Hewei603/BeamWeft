"""Exercise the actual stdio process, on-demand library, HTTP router and persisted results."""
import asyncio
from contextlib import asynccontextmanager
import json
from math import hypot, pi
import os
from pathlib import Path
import subprocess
import sys
import time
from uuid import uuid4
import zipfile

import httpx
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import get_default_environment, stdio_client
import pytest

from app.mcp.local import discover


BRIDGE = Path(__file__).resolve().parents[2] / "scripts" / "beamweft_mcp.py"
INSTALL = os.environ.get("BEAMWEFT_TEST_INSTALL")
if INSTALL:
    home = Path(INSTALL)
    if not (home / ".isolated").is_file():
        raise ValueError("Point BEAMWEFT_TEST_INSTALL at a separate /ISOLATED installation.")
    payload = home / "versions" / (home / "mcp-version.txt").read_text(encoding="ascii").strip()
    BRIDGE = payload / "backend/scripts/beamweft_mcp.py"


@pytest.fixture
def local_server(tmp_path, monkeypatch):
    env = {"BEAMWEFT_DATA_DIR": str(tmp_path / "library"), "BEAMWEFT_MCP_DIR": str(tmp_path / "registry"),
           "MIGRATE_LEGACY_ON_START": "0", "BEAMWEFT_MCP_IDLE_SECONDS": "20", "BEAMWEFT_NO_DOTENV": "1", "AI_PROVIDER": "mock",
           "AGENT_SETTINGS_FILE": str(tmp_path / "settings.json")}
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    if INSTALL:
        return StdioServerParameters(command=str(home / "BeamWeft-MCP.exe"), args=[], env=env, cwd=tmp_path)
    return StdioServerParameters(command=sys.executable, args=[str(BRIDGE)], env=env, cwd=tmp_path)


@asynccontextmanager
async def host(server, *, retire=False):
    async with stdio_client(server) as (read, write), ClientSession(read, write) as session:
        assert (await session.initialize()).serverInfo.name == "BeamWeft"
        try:
            yield session
        finally:
            # Retire only the test library before the host closes its Windows process tree.
            if retire:
                for space in discover():
                    if space["headless"]:
                        httpx.post(space["origin"] + "/api/mcp/_retire", trust_env=False,
                                   headers={"X-BeamWeft-MCP": space["token"]}).raise_for_status()
                        marker = Path(server.env["BEAMWEFT_MCP_DIR"]) / (space["workspace_id"] + ".json")
                        deadline = time.monotonic() + 5
                        while marker.exists() and time.monotonic() < deadline:
                            await asyncio.sleep(.1)
                        assert not marker.exists()


async def call(session, tool, **arguments):
    result = await session.call_tool("beamweft_" + tool, arguments)
    assert not result.isError, result.content
    return result.structuredContent or json.loads(result.content[0].text)


async def complete(session, value):
    if "page_id" not in value:
        return value
    text = value["text"]
    while value["next_offset"] is not None:
        value = await call(session, "page", page_id=value["page_id"], offset=value["next_offset"])
        assert value["offset"] == len(text)
        text += value["text"]
    assert len(text) == value["total_chars"]
    return json.loads(text)


def test_live_stdio_project_and_chain(local_server):
    async def exercise():
        async with host(local_server, retire=True) as a:
            annotations = {t.name: t.annotations for t in (await a.list_tools()).tools}
            assert set(annotations) == {"beamweft_" + name for name in (
                "workspaces", "cases", "create_case", "case", "tools", "try", "call", "save_document", "page")}
            assert not annotations["beamweft_try"].destructiveHint and not annotations["beamweft_try"].readOnlyHint
            assert annotations["beamweft_call"].destructiveHint and annotations["beamweft_save_document"].destructiveHint
            assert not discover()  # A handshake alone must not start a second backend.
            spaces = await call(a, "workspaces")
            assert spaces["mode"] == "live"
            library, = spaces["workspaces"]
            assert set(library) == {"workspace_id", "kind", "label", "case_id", "headless"}
            assert library["kind"] == "library" and library["headless"]
            workspace = library["workspace_id"]
            invalid = await a.call_tool("beamweft_cases", {"workspace_id": "unknown"})
            assert invalid.isError
            assert "127.0.0.1" not in invalid.content[0].text
            assert (await call(a, "cases", workspace_id=workspace))["cases"] == []
            initial = await call(a, "create_case", workspace_id=workspace, title="MCP 实验")
            selection = {"workspace_id": workspace, "case_id": initial["case_id"]}
            catalog = await call(a, "tools", workspace_id=workspace)
            assert "save_optical_project" in catalog["operations"]["write"]
            detail = {"workspace_id": workspace, "name": "save_optical_project"}
            compact, = (await call(a, "tools", **detail))["tools"]
            assert compact["schema_view"] == "root" and "OpticalProject" in compact["definitions"]
            project, = (await call(a, "tools", **detail, definition="OpticalProject"))["tools"]
            assert "system" in project["schema"]["required"]
            schema = await call(a, "tools", **detail, full=True)
            assert schema["next_offset"] > 0
            selected = await call(a, "page", page_id=schema["page_id"], path=["tools", 0, "name"])
            assert selected["value"] == "save_optical_project"
            past_end = await a.call_tool("beamweft_page", {"page_id": schema["page_id"], "offset": schema["total_chars"]})
            assert past_end.isError
            operation, = (await complete(a, schema))["tools"]
            assert operation["access"] == "write" and operation["schema"]["$defs"]["OpticalProject"] == project["schema"]
            command = {**selection, "version": initial["version"], "name": "save_optical_project",
                       "arguments": compact["example_arguments"], "request_id": str(uuid4())}
            assert compact["preferred_tool"] == "beamweft_call"
            denied = await a.call_tool("beamweft_try", command)
            assert denied.isError and "403" in denied.content[0].text
            variant, = (await call(a, "tools", workspace_id=workspace, name="save_optical_variant"))["tools"]
            assert variant["preferred_tool"] == "beamweft_try"
            trial = await complete(a, await call(a, "try", **selection, version=initial["version"],
                                                  name=variant["name"], arguments=variant["example_arguments"]))
            assert trial["version"] == initial["version"] and trial["result"]["model_kind"] == "draft"
            unchanged = await complete(a, await call(a, "case", **selection))
            assert unchanged["revision_id"] is None and unchanged["version"] == initial["version"]
            checked = await complete(a, await call(a, "try", **selection, version=initial["version"],
                                                    name="read_optical_project",
                                                    arguments={"revision_id": trial["result"]["revision_id"]}))
            assert checked["result"]["project_revision"]["model_kind"] == "draft"
            saved = await complete(a, await call(a, "call", **command))
            assert saved["version"] != initial["version"]
            assert saved["request_id"] == command["request_id"]
            # Independent free-space Gaussian propagation from a waist. Convert nm to mm.
            expected = 0.3 * hypot(1, 105 * 1064e-6 / (pi * 0.3**2))
            for axis in ("tangential", "sagittal"):
                output = saved["result"]["analysis"]["planes"][axis]["output"]
                assert output["radius_mm"] == pytest.approx(expected, rel=1e-10)
            # A second MCP process sees the same saved state. Repeating the UUID cannot append a revision.
            async with host(local_server) as b:
                expired = await b.call_tool("beamweft_page", {"page_id": schema["page_id"]})
                assert expired.isError
                repeated = await complete(b, await call(b, "call", **command))
                assert repeated["operation_id"] == saved["operation_id"]
                different = await b.call_tool("beamweft_call", {**command, "version": saved["version"]})
                assert different.isError and "409" in different.content[0].text
                stale = await b.call_tool("beamweft_call", {**command, "request_id": str(uuid4())})
                assert stale.isError and "409" in stale.content[0].text
                current = await complete(b, await call(b, "case", **selection))
                assert current["version"] == saved["version"]
                assert current["revision_id"] == saved["result"]["revision_id"]
                assert current["title"] == "MCP 实验"
                definition, = (await call(b, "tools", workspace_id=workspace, name="save_system_chain"))["tools"]
                chain = await complete(b, await call(b, "call", **selection, version=current["version"],
                                                     name="save_system_chain", arguments=definition["example_arguments"]))
                result = await complete(a, await call(a, "try", **selection, version=chain["version"],
                                                      name="run_system_chain", arguments={"chain_id": chain["result"]["id"]}))
                assert result["result"]["status"] == "completed"
                stages = {node["uid"]: node for node in result["result"]["nodes"]}
                assert stages["field"]["connections"]["layout"]["revision_id"] == stages["path"]["revision_id"]
                assert stages["field"]["study_run_id"] > 0
                state = await complete(a, await call(a, "case", **selection))
                assert state["chain_id"] == chain["result"]["id"]
                assert state["revision_id"] == current["revision_id"]
                assert state["operations"]
                wrong_kind = await a.call_tool("beamweft_save_document", {**selection, "version": state["version"]})
                assert wrong_kind.isError

    asyncio.run(exercise())


@pytest.mark.skipif(not (BRIDGE.parents[2] / "frontend/dist/index.html").is_file(),
                    reason="Opening a native desktop document requires a built frontend.")
def test_native_document_stdio_save_reopen_and_disk_conflict(local_server, db, tmp_path):
    from sqlalchemy import create_engine
    from sqlalchemy.engine import URL
    from sqlalchemy.orm import Session
    from app.auth.security import Principal
    from app.case_package import write_package
    from app.models import ExperimentCase
    from app.native_document import fingerprint
    from app.open_case import open_package
    from app.storage_paths import database_path
    from app.mcp.external import state

    archive = tmp_path / "待交接光路.beamweft"
    case = ExperimentCase(title="MCP 文件交接", cavity_type="custom", goal="")
    db.add(case)
    db.commit()
    write_package(db, case, archive, Principal("desktop", "user"))
    original = fingerprint(archive)
    shell = tmp_path / "shell"
    shell.mkdir()
    env = {**get_default_environment(), **local_server.env,
           "BEAMWEFT_SHELL_DIRECTORY": str(shell), "BEAMWEFT_SHELL_CAPABILITY": uuid4().hex}

    async def exercise():
        async with host(local_server) as a:
            spaces = await call(a, "workspaces")
            doc, = spaces["workspaces"]
            assert doc["kind"] == "document" and doc["label"] == archive.name
            selection = {"workspace_id": doc["workspace_id"], "case_id": doc["case_id"]}
            start = await call(a, "case", **selection)
            assert start["title"] == case.title and start["revision_id"] is None
            schema, = (await call(a, "tools", workspace_id=doc["workspace_id"], name="save_optical_project"))["tools"]
            change = await complete(a, await call(a, "call", **selection, name="save_optical_project",
                                                  version=start["version"], arguments=schema["example_arguments"]))
            assert fingerprint(archive) == original
            stale = await a.call_tool("beamweft_save_document", {**selection, "version": start["version"]})
            assert stale.isError and "409" in stale.content[0].text
            assert fingerprint(archive) == original
            save = {**selection, "version": change["version"]}
            receipt = await call(a, "save_document", **save)
            assert receipt["sha256"] == fingerprint(archive) != original
            # Restore from the file in a different data directory, bypassing the original working copy.
            folder, marker = open_package(archive, tmp_path / "reopened")
            assert marker["opening_revision_id"] == change["result"]["revision_id"]
            engine = create_engine(URL.create("sqlite", database=str(database_path(folder))))
            try:
                with Session(engine) as restored:
                    model = state(restored, "reopened", restored.get(ExperimentCase, marker["case_id"]))
                    assert model["project"]["system"]["elements"][0]["length_mm"] == 105
                    assert model["operations"][0]["operation_id"] == change["operation_id"]
            finally:
                engine.dispose()
            # A real external change to the test ZIP must survive the next attempted save.
            with zipfile.ZipFile(archive, "a") as changed:
                changed.comment = b"Independent writer"
            external = fingerprint(archive)
            conflict = await a.call_tool("beamweft_save_document", save)
            assert conflict.isError and "409" in conflict.content[0].text
            assert fingerprint(archive) == external
            assert (await complete(a, await call(a, "case", **selection)))["version"] == change["version"]

    runtime = str(payload / "runtime/python.exe") if INSTALL else sys.executable
    command = [runtime, "-I", "-X", "utf8", str(BRIDGE.with_name("open_case_bundle.py")),
               str(archive), "--no-browser"]
    with subprocess.Popen(command, env=env, cwd=tmp_path, stdout=subprocess.DEVNULL,
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as window:
        try:
            deadline = time.monotonic() + 60
            while not discover():
                assert window.poll() is None and time.monotonic() < deadline, "Document service did not start"
                time.sleep(.1)
            asyncio.run(exercise())
        finally:
            (shell / "closing").touch()
            try:
                window.wait(timeout=10)
            except subprocess.TimeoutExpired:
                window.terminate()

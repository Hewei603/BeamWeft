"""Two independent desktop windows may hold Save As selections for one file."""
import os
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.native_document import NativeDocument, fingerprint


@pytest.mark.parametrize("first", ["red", "blue"])
def test_two_windows_cannot_both_overwrite_selected_digest(tmp_path, monkeypatch, first):
    import sys

    import uvicorn

    from app import main
    from app.document_destinations import DocumentDestinations

    monkeypatch.setattr(sys, "path", sys.path.copy())
    from scripts import open_case_bundle as bundle

    async def skip_server(*args, **kwargs):
        pass

    target = tmp_path / "测量-λ.beamweft"
    target.write_bytes(b"previous")
    (tmp_path / "index.html").write_text("<head></head>", encoding="utf8")
    monkeypatch.setattr(uvicorn.Server, "serve", skip_server)
    monkeypatch.setattr("app.desktop_session.watch_shell", lambda *args: None)
    monkeypatch.setattr("app.desktop_session.bind_shell", lambda *args: None)
    monkeypatch.setattr(bundle, "saved_opening_marker", lambda path: {})
    monkeypatch.setattr("app.api.desktop_documents.launch_document", lambda *args: "synthetic")
    monkeypatch.setattr("app.document_destinations.subprocess.run", lambda *args, **kwargs:
                        SimpleNamespace(returncode=0, stdout=str(target)))
    selected = {}
    second_entered = Event()
    take = DocumentDestinations.take

    def order(self, token):
        item = take(self, token)
        if token == selected[second][1]:
            second_entered.set()
        return item

    second = "blue" if first == "red" else "red"
    for label in [first, second]:
        app = FastAPI()
        monkeypatch.setattr(main, "app", app)
        document = NativeDocument(tmp_path / (label + ".beamweft"), tmp_path / "docs")

        def build(_engine, _case, _principal, path, *args, name=label, **kwargs):
            path.write_bytes(name.encode())

        monkeypatch.setattr("app.api.cases.write_case_snapshot", build)
        bundle.serve(tmp_path, {"case_id": 1, "legacy": False}, 0, False, document, tmp_path)
        origin = "http://127.0.0.1:" + (tmp_path / "desktop-port").read_text()
        client = TestClient(app, base_url=origin, headers={"origin": origin})
        selected[label] = client, client.post("/api/document/save-location").json()["selection"]

    monkeypatch.setattr(DocumentDestinations, "take", order)
    tentative, overlap = Event(), Event()
    replace = os.replace

    def pause_before_publish(src, dest, *args, **kwargs):
        if dest == target:
            if src.read_bytes() == first.encode():
                tentative.set()
                assert second_entered.wait(5)
                overlap.wait(.5)
            else:
                return replace(src, dest, *args, **kwargs)
        return replace(src, dest, *args, **kwargs)

    monkeypatch.setattr(os, "replace", pause_before_publish)

    def publish(label):
        client, token = selected[label]
        response = client.post("/api/document/save", params={"selection": token})
        if label == second:
            overlap.set()
        return response

    with ThreadPoolExecutor(2) as pool:
        winner = pool.submit(publish, first)
        assert tentative.wait(5)
        other = pool.submit(publish, second)
        responses = [winner.result(timeout=10), other.result(timeout=10)]
    assert [r.status_code for r in responses] == [200, 409], [r.text for r in responses]
    assert "已被其他程序改动" in responses[1].json()["detail"]
    assert target.read_bytes() == first.encode()
    assert responses[0].json()["sha256"] == fingerprint(target)
    assert not list(tmp_path.glob(".beamweft-*"))


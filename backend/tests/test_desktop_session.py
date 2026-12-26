from threading import Event

from fastapi import FastAPI

from app.desktop_session import bind_shell, watch_shell


class Server:
    def __init__(self):
        self.closed = Event()

    @property
    def should_exit(self):
        return self.closed.is_set()

    @should_exit.setter
    def should_exit(self, value):
        if value:
            self.closed.set()


def test_close_document_releases_only_its_port_then_exit_releases_library(tmp_path, monkeypatch):
    monkeypatch.setenv("BEAMWEFT_SHELL_DIRECTORY", str(tmp_path))
    monkeypatch.setenv("BEAMWEFT_SHELL_CAPABILITY", "test-window")
    library, document = Server(), Server()
    bind_shell(FastAPI(), 50000)
    bind_shell(FastAPI(), 50001, tmp_path / "实验.beamweft")
    assert (tmp_path / "50001.document").read_text(encoding="utf8").endswith("实验.beamweft")
    watch_shell(library, 50000)
    watch_shell(document, 50001)
    (tmp_path / "closing-50001").touch()
    assert document.closed.wait(3)
    assert not (tmp_path / "50001").exists()
    assert not library.should_exit
    assert (tmp_path / "50000").exists()
    (tmp_path / "closing").touch()
    assert library.closed.wait(3)
    assert not (tmp_path / "50000").exists()


def test_document_picker_requires_native_shell_or_explicit_flag(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from app.api import desktop_documents

    local_request = SimpleNamespace(
        client=SimpleNamespace(host="127.0.0.1"),
        url=SimpleNamespace(hostname="127.0.0.1"),
    )
    monkeypatch.setenv("BEAMWEFT_DESKTOP_UI", "1")
    monkeypatch.delenv("BEAMWEFT_SHELL_DIRECTORY", raising=False)
    monkeypatch.delenv("BEAMWEFT_NATIVE_PICKER", raising=False)

    # Browser session launched with BEAMWEFT_DESKTOP_UI=1 but without native shell:
    assert desktop_documents.available(local_request) is False
    assert desktop_documents.browser_upload_available(local_request) is True

    # Native desktop shell sets BEAMWEFT_SHELL_DIRECTORY:
    monkeypatch.setenv("BEAMWEFT_SHELL_DIRECTORY", str(tmp_path))
    assert desktop_documents.available(local_request) is True
    assert desktop_documents.browser_upload_available(local_request) is True

    # Explicit native picker opt-in flag also enables it when BEAMWEFT_DESKTOP_UI=1:
    monkeypatch.delenv("BEAMWEFT_SHELL_DIRECTORY", raising=False)
    monkeypatch.setenv("BEAMWEFT_NATIVE_PICKER", "1")
    assert desktop_documents.available(local_request) is True

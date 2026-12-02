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

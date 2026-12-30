"""Test configuration."""
import os
import tempfile
import importlib.util
from pathlib import Path

# Ignore any developer .env so the suite never picks up real API keys
# or a different provider. Must be set before app.config is imported.
os.environ["BEAMWEFT_NO_DOTENV"] = "1"
_settings_directory = tempfile.TemporaryDirectory(prefix="beamweft-test-settings-")
os.environ["AGENT_SETTINGS_FILE"] = os.path.join(_settings_directory.name, "initial.json")
# app.main initializes before fixtures. Never import the developer's library into a test DB.
os.environ["MIGRATE_LEGACY_ON_START"] = "0"
if not os.environ.get("RUN_PGVECTOR_TESTS"):
    os.environ["DATABASE_URL"] = "sqlite:///" + (Path(_settings_directory.name) / "app.db").as_posix()
os.environ["UPLOAD_DIR"] = os.path.join(_settings_directory.name, "uploads")
os.environ["VECTOR_STORE_DIR"] = os.path.join(_settings_directory.name, "vectors")

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from app.config import get_settings
from app.database import Base, engine as application_engine
from app import models  # noqa: F401 - register models with Base.metadata
from app.main import app
from app.database import get_db


# Use an in-memory database for API tests.
SQLALCHEMY_DATABASE_URL = "sqlite://"

engine = create_engine(
    SQLALCHEMY_DATABASE_URL,
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def pytest_sessionfinish(session, exitstatus):
    # SQLite keeps an open pool on Windows. Release it before TemporaryDirectory cleanup.
    application_engine.dispose()
    engine.dispose()


@pytest.fixture(scope='session')
def rezonator_reference():
    """Optional external oracle locally; CI explicitly requires its pinned checkout."""
    root = Path(os.environ.get('REZONATOR_REFERENCE_DIR', Path(__file__).resolve().parents[2] / 'rezonator2-master'))
    path = root / 'calc/rezonator.py'
    if not path.is_file():
        if os.environ.get('REQUIRE_REZONATOR_REFERENCE') == '1':
            pytest.fail('Pinned Rezonator reference is required but missing: ' + str(path))
        pytest.skip('External Rezonator reference unavailable; set REZONATOR_REFERENCE_DIR to its checkout.')
    spec = importlib.util.spec_from_file_location('rezonator_reference', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture(autouse=True)
def use_mock_ai_provider(monkeypatch, tmp_path):
    """Keep API tests deterministic even when the app container uses OpenAI."""
    monkeypatch.setenv("UPLOAD_DIR", str(tmp_path / "uploads"))
    monkeypatch.setenv("AI_PROVIDER", "mock")
    monkeypatch.setenv("AGENT_SETTINGS_FILE", str(tmp_path / "agent-settings.json"))
    # Literature search must never hit the network in tests: the mock source
    # returns canned records through the same service path.
    monkeypatch.setenv("LITERATURE_PROVIDERS", "mock")
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    if not os.environ.get("RUN_PGVECTOR_TESTS"):
        monkeypatch.setenv("EMBEDDING_PROVIDER", "local")
        monkeypatch.setenv("RETRIEVAL_BACKEND", "sql_json")
        monkeypatch.setenv("RERANKER_PROVIDER", "none")
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@pytest.fixture
def db():
    """Create a test database session."""
    Base.metadata.create_all(bind=engine)
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()
        Base.metadata.drop_all(bind=engine)


@pytest.fixture
def client(db):
    """Create a test client."""
    from fastapi.testclient import TestClient

    def override_get_db():
        try:
            yield db
        finally:
            pass

    app.dependency_overrides[get_db] = override_get_db
    client = TestClient(app)
    yield client
    app.dependency_overrides.clear()


@pytest.fixture
def workbench(db, client, monkeypatch):
    from app.agent import service
    from app.models import ExperimentCase

    monkeypatch.setattr(service, "SessionLocal", sessionmaker(bind=db.get_bind(), expire_on_commit=False))
    case = ExperimentCase(title="多种任务验收", description="用户只有目标和部分信息", cavity_type="custom", goal="理解任务")
    db.add(case)
    db.commit()
    service.ACTIVE_RUNS.clear()
    yield case, client
    service.ACTIVE_RUNS.clear()

"""A slow pure tool must yield the loop without moving the DB session."""
import asyncio
import threading

import pytest

from app.agent import tools
from app.models import AgentTask, ExperimentCase
from tests.support.harness import plane_cavity


@pytest.mark.asyncio
@pytest.mark.parametrize("tool_name,target", [
    ("search_literature", "run_literature_search"),
    ("analyze_optical_system", "run_study"),
])
async def test_slow_agent_tool_yields_event_loop(db, monkeypatch, tool_name, target):
    case = ExperimentCase(title="Slow tool", cavity_type="linear", goal="Test")
    db.add(case)
    db.commit()
    event_loop_thread = threading.get_ident()
    started, release = threading.Event(), threading.Event()
    loop = asyncio.get_running_loop()
    worker_started = asyncio.Event()

    def slow_tool(*args):
        assert threading.get_ident() != event_loop_thread
        started.set()
        loop.call_soon_threadsafe(worker_started.set)
        assert release.wait(timeout=3), "event loop did not release the worker"
        return {"status": "completed", "summary": "Test tool finished"}

    monkeypatch.setattr(tools, target, slow_tool)
    values = {"query": "LBO"} if tool_name == "search_literature" else plane_cavity()
    args = tools.REGISTRY[tool_name][0].model_validate(values)
    task = asyncio.create_task(tools.execute(
        tool_name, args, db=db, case=case, task=AgentTask(case_id=case.id, mode="workbench"),
        provider=None, session_id=None, attachment_ids=[],
    ))
    try:
        await asyncio.wait_for(worker_started.wait(), timeout=2)
        assert started.is_set() and not task.done()
        # This coroutine can run while the worker is blocked. No timing-based
        # latency threshold is needed to prove the loop is responsive.
        release.set()
        result = await task
    finally:
        release.set()
        if not task.done():
            await task
    assert result["status"] == "completed"

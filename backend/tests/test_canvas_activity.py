from app.workbench.canvas_activity import canvas_activity


def test_edit_target_and_receipt_dont_expose_tool_payload():
    args = {"chain_id": 6, "edits": [{"field": "private"}]}
    start = canvas_activity("update_system_chain_layout", args)
    end = canvas_activity("update_system_chain_layout", args, {"id": 8, "graph": {"title": "secret"}})
    assert start["version"] is None and start["parent"] == 6
    assert end == {"at_ms": end["at_ms"], "kind": "chain", "action": "edit", "version": 8, "parent": 6}
    assert canvas_activity("save_system_chain", {"parent_id": "not an ID"})["parent"] is None
    assert canvas_activity("save_optical_variant", {"source_revision_id": 7}, {"revision_id": 9})["parent"] == 7
    assert set(canvas_activity("read_workspace", {"path": "private"})) == {"at_ms"}


def test_solve_target_distinguishes_run_from_saved_version():
    start = canvas_activity("run_system_chain", {"chain_id": 9})
    end = canvas_activity("run_system_chain", {"chain_id": 9}, {"chain_id": 9, "id": 20})
    assert start["version"] == 9 and start["run"] is None
    assert end["version"] == 9 and end["run"] == 20
    assert canvas_activity("resume_design", {}, {"id": 17, "chain_id": 2})["action"] == "reuse"
    bad = canvas_activity("scan_optical_system", {"revision_id": True})
    assert bad["version"] is None

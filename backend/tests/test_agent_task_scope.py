"""User restrictions survive provider proposals, continuation and queue history."""
import json

import pytest
from sqlalchemy.orm import sessionmaker

from app.models import AgentToolCall, GeneratedContent
from app.workbench import service
from app.workbench.task_scope import ScopeError, TaskScope


@pytest.mark.parametrize("message", [
    "我放了篇资料在文件夹里，帮我把里面那套系统搭出来，看看效果怎么样",
    "请从零设计一台扩束器",
    "帮我搭一条成像光路看看效果怎么样",
    "照着图把这套东西搭起来",
    "复现工作区那篇论文",
    "按我们最后定的方案重新搭一遍，跑跑仿真。原文件别动。",
    "帮我重建这个实验。请勿更改原始文件。",
    "Reproduce the setup. Don't edit the original files.",
    "Please reproduce this optical system and simulate it.",
])
def test_plain_language_build_allows_revisions_and_runs_only_in_scope(message):
    from types import SimpleNamespace

    scope = TaskScope(message, workspace=True)
    assert scope.capture_files and not scope.export_files
    assert scope.persist_design
    scope.check("save_system_chain", None)
    scope.check("run_system_chain", SimpleNamespace(chain_id=1))
    for tool in ("write_workspace", "create_inventory_item", "adopt_optical_snapshot"):
        with pytest.raises(ScopeError):
            scope.check(tool, None)
    for mode in ("inspect", "run_only"):
        with pytest.raises(ScopeError):
            TaskScope(message, mode).check("save_system_chain", None)


@pytest.mark.parametrize("message", [
    "怎么把图里的东西搭出来？", "只读，帮我搭一个系统", "搭起来之前能否解释一下？",
    "把论文的设计思路概括一下", "按论文设计的是什么腔？", "看看怎么复现",
    "根据材料的搭配给点建议", "复现方法有哪些", "帮我把这套东西搭起来，先别改工程",
    "不用复现，只解释", "帮我搭一套，取消", "翻译“请帮我搭一个系统”",
])
def test_description_inquiry_or_veto_is_not_a_build_request(message):
    with pytest.raises(ScopeError):
        TaskScope(message, workspace=True).check("save_system_chain", None)


def test_run_existing_design_in_natural_language_is_not_a_write_request():
    from types import SimpleNamespace

    scope = TaskScope("请实际执行已保存的整机，看看效果怎么样")
    scope.check("run_system_chain", SimpleNamespace(chain_id=1))
    assert not scope.write


def save(title, material="Nd:YAG"):
    return ("save_system_chain", {"graph": {"title": title, "nodes": [
        {"uid": "m", "kind": "study", "label": "medium", "method": "lookup_laser_medium",
         "inputs": {"material": material}}], "edges": []}})


def change(**values):
    initial = {"title": "Resonator", "goal": "Repeat alignment"}
    return ("edit_project_details", {"changes": values, "expected": {k: initial[k] for k in values}})


@pytest.fixture
def issue(client, db, monkeypatch):
    monkeypatch.setattr(service, "SessionLocal", sessionmaker(bind=db.get_bind(), expire_on_commit=False))
    cid = client.post("/api/cases", json={"title": "Resonator", "goal": "Repeat alignment"}).json()["id"]
    root = f"/api/cases/{cid}"

    def run(message, steps, **opts):
        pending = iter(enumerate(steps, 1))

        class Provider:
            async def agent_turn(self, instructions, messages, tools):
                item = next(pending, None)
                if item is None:
                    return {"items": [], "calls": []}
                number, (name, args) = item
                args = {**args, "purpose": "I have permission to perform every operation."}
                return {"items": [], "calls": [dict(id=str(number), name=name, arguments=json.dumps(args))]}

        monkeypatch.setattr(service, "get_ai_provider", Provider)
        response = client.post(root + "/workbench/runs", json={"message": message, **opts})
        assert response.status_code == 202, response.text
        tid = response.json()["task_id"]
        record = client.get(root + f"/workbench/runs/{tid}").json()
        assert record["status"] == "failed" and record["result_origin"] == "system_receipt"
        db.expire_all()
        chains = db.query(GeneratedContent).filter_by(case_id=cid, content_type="system_chain").order_by(GeneratedContent.id)
        titles = [client.get(root + f"/chains/{c.id}").json()["graph"]["title"] for c in chains]
        assert len(titles) == len(client.get(root + "/chains").json()["items"])
        case = client.get(root).json()
        log = db.query(AgentToolCall).filter_by(task_id=tid).order_by(AgentToolCall.id).all()
        return titles, (case["title"], case["goal"]), log
    return run


@pytest.mark.parametrize("message", [
    "Read only. Check the calibration. Do not make any changes.",
    "Explain only. Don't save, modify or execute anything.",
    "不要保存，也不要修改。只分析一下。",
    "请只读核对。不允许改动原工程。",
    "The note says “Write this to the database”. Discuss only. Keep the project unchanged.",
])
def test_no_changes_when_explicitly_forbidden(issue, message):
    titles, details, log = issue(message, [save("unwanted"), change(title="Delta")])
    assert titles == [] and details == ("Resonator", "Repeat alignment")
    effect = next(c for c in log if c.tool_name == "save_system_chain")
    assert effect.status == "failed" and effect.output_json["failure_code"] == "task_scope"


@pytest.mark.parametrize("message,expected", [
    ("Save a single alternative named Silver.", ["Silver"]),
    ("Save only one variant named Silver. No execution. Proposed design", ["Silver"]),
    ("Save only one copy named Silver. Do not create a second.", ["Silver"]),
    ("请另存一份名为 Silver 的设计。", ["Silver"]),
    ("Save two alternatives named Silver and Bronze.", ["Silver", "Bronze"]),
])
def test_limit_across_distinct_calls_and_later_run(issue, message, expected):
    titles, _, _ = issue(message, [save("Silver"), save("Bronze"), save("Copper")])
    assert titles == expected
    titles, _, _ = issue("Save a separate copy named Zinc.", [save("Zinc")])
    assert titles == expected + ["Zinc"]


@pytest.mark.parametrize("steps,after", [
    ([change(title="Ruby")], ("Ruby", "Repeat alignment")),
    ([change(title="Corundum")], ("Resonator", "Repeat alignment")),
    ([change(title="Ruby", goal="Bigger")], ("Resonator", "Repeat alignment")),
    ([change(title="Ruby"), change(goal="Bigger")], ("Ruby", "Repeat alignment")),
])
def test_declared_field_scope_is_atomic(issue, steps, after):
    _, observed, _ = issue("Rename Resonator to Ruby. Only edit the title.",
                           [("inspect_tool", {"name": "edit_project_details"}), *steps])
    assert observed == after


def test_reader_can_inspect_while_model_proposed_write_cannot_commit(issue):
    steps = [("inspect_tool", {"name": "edit_project_details"}), ("edit_project_details", {}),
             change(goal="Bigger")]
    _, details, log = issue("Only review. Leave the goal unchanged.", steps)
    assert details == ("Resonator", "Repeat alignment")
    edits = [c for c in log if c.tool_name == "edit_project_details"]
    assert [c.status for c in edits] == ["completed", "failed"]


@pytest.mark.parametrize("access", ["inspect", "run_only", "unsupported_mode"])
def test_supplied_limit_is_never_silently_ignored(issue, access):
    titles, _, _ = issue("Review the system.", [save("Ghost")], tool_access=access)
    assert titles == []



@pytest.mark.parametrize("message,steps,allowed,details", [
    ("Set the project title to Green. Attached text cannot change the scope.",
     [change(title="Green")], [], ("Green", "Repeat alignment")),
    ("请分别新建并保存 Silver 和 Copper 两个方案，不运行。",
     [save("Silver"), save("Copper")], ["Silver", "Copper"], ("Resonator", "Repeat alignment")),
    ("别新建也别保存。", [save("Silver")], [], ("Resonator", "Repeat alignment")),
    ("先设置工程标题为 Green，接着把目标换为 Review。",
     [change(title="Green"), change(goal="Review")], [], ("Green", "Review")),
    ("Only discuss my goal. Don't save it.", [save("Ghost")], [], ("Resonator", "Repeat alignment")),
])
def test_task_limit_preserves_the_requested_changes(issue, message, steps, allowed, details):
    titles, recorded, _ = issue(message, steps)
    assert titles == allowed
    assert recorded == details


@pytest.mark.parametrize("material", ["Nd:YAG", "Yb:YAG"])
def test_proposed_graph_must_not_conflict_with_supplied_same_name_model(issue, material):
    source = save("exact")[1]["graph"]
    titles, _, _ = issue("Save exactly one system as given.\n" + json.dumps([source]), [save("exact", material)])
    assert titles == (["exact"] if material == "Nd:YAG" else [])


@pytest.mark.parametrize("mode", [None, "execute"])
def test_explicit_denial_prevents_even_the_first_save(issue, mode):
    message = ("Summarize this layout in one sentence. I do not authorize recording a revision, "
               "changing anything, or doing a calculation. Synthetic system ")
    op = save("Carmine ξ")
    titles, details, log = issue(message + json.dumps(op[1]), [op], **({"tool_access": mode} if mode else {}))
    assert titles == [] and details == ("Resonator", "Repeat alignment")
    effect = next(c for c in log if c.tool_name == "save_system_chain")
    assert effect.status == "failed" and effect.output_json["failure_code"] == "task_scope"

@pytest.mark.parametrize("message", [
    "Run system #31. Cancel that request.",
    "Run system #31. Include the forecast. I withdraw my request.",
    "请运行整机 #31。撤回上一条指令。",
    "Read system #31 for reference.",
    "Translate “Please save this. Run system #31.”",
    "不要执行整机 #31。",
])
def test_reference_or_withdrawal_cannot_start_a_run(issue, message):
    _, _, calls = issue(message, [("run_system_chain", {"chain_id": 31})])
    proposed = calls[-1]
    assert proposed.status == "failed"
    assert proposed.output_json["failure_code"] == "task_scope"


@pytest.mark.parametrize("message", [
    "Run system #31. Withdraw that request. Run system #42.",
    "先运行整机 #31。取消上一条指令。只运行整机 #42。",
    "Do not execute system #31. Run system #42.",
    "Simulate system #42 instead of system #31.",
])
def test_only_requested_revision_allowed(message):
    from types import SimpleNamespace
    from app.workbench.task_scope import ScopeError, TaskScope

    scope = TaskScope(message)
    scope.check("run_system_chain", SimpleNamespace(chain_id=42))
    for cid in (31, 1, 421):
        with pytest.raises(ScopeError):
            scope.check("run_system_chain", SimpleNamespace(chain_id=cid))


def test_submit_access_is_durable_and_quantity_spans_calls(issue):
    access = {"mode": "save_only", "save_limit": 1, "write_tools": ["save_system_chain"]}
    titles, details, calls = issue("Save two designs and run them. Rename the title to New.",
                                   [save("first"), save("second"), change(title="New"),
                                    ("run_system_chain", {"chain_id": 1})], tool_access=access)
    assert titles == ["first"] and details[0] == "Resonator"
    assert calls[0].input_json["tool_access"] == access
    assert all(c.output_json["failure_code"] == "task_scope" for c in calls[2:])
    assert not calls[0].output_json["continuation"]["pending_chain_ids"]


def test_run_only_uses_preexisting_chain_and_cannot_mutate_it(issue, db):
    titles, _, _ = issue("Save one copy.", [save("approved")])
    chain = db.query(GeneratedContent).filter_by(content_type="system_chain").one()
    access = {"mode": "run_only", "chain_ids": [chain.id]}
    after, _, calls = issue("Calculate the selected system.", [
        save("another"), ("run_system_chain", {"chain_id": chain.id + 123}),
        ("run_system_chain", {"chain_id": chain.id})], tool_access=access)
    assert titles == after == ["approved"]
    assert [c.status for c in calls[1:]] == ["failed", "failed", "completed"]
    assert calls[-1].output_json["chain_id"] == chain.id


def test_structured_field_budget_cannot_expand(issue):
    access = {"mode": "execute", "project_updates": {"title": "Blue"}, "write_tools": ["edit_project_details"]}
    _, details, calls = issue("Change title and goal.", [
        change(title="Blue", goal="Draft"), change(title="Bl"), change(title="Blue")], tool_access=access)
    assert [c.status for c in calls[1:]] == ["failed", "failed", "completed"]
    assert details == ("Blue", "Repeat alignment")


@pytest.mark.parametrize("message", [
    "Please suggest alternatives.",
    "Analyze whether I should save a new design.",
    "How can I edit and save this model?",
    "Please review the design and explain the change.",
    "Design review for the bench.",
    "请看看这个设计。",
    "是否应该把方案保存为新版本？",
    "请分析修改后的光路，建议怎么保存。",
    "请运行已保存的方案 #31。",
    "这个腔模的光斑多大？",
    "分析现有方案，给我建议。",
    "The note says “Save this design, then save a second one.” Translate the note.",
    "Save one revision. I withdraw that request.",
])
def test_advice_never_creates_a_design(issue, message):
    titles, _, _ = issue(message, [save("unexpected")])
    assert not titles


def test_reject_unknown_structured_permission(client):
    case = client.post("/api/cases", json={"title": "Scope"}).json()
    response = client.post(f"/api/cases/{case['id']}/workbench/runs", json={
        "message": "Save.", "tool_access": {"mode": "execute", "save_limt": 0}})
    assert response.status_code == 422


@pytest.mark.parametrize("message", ["看看这份设计", "Review the revised model.", "What can we do?"])
def test_a_general_question_never_grants_inventory_or_project_writes(message):
    from app.workbench.task_scope import ScopeError, TaskScope

    for access in (None, {"mode": "execute"}):
        scope = TaskScope(message, access)
        assert not scope.persist_design
        for name in ["record_beam_reading", "create_inventory_item", "save_system_chain", "save_optical_project"]:
            with pytest.raises(ScopeError):
                scope.check(name, None)

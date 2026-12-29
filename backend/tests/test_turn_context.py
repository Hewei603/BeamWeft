"""Provider-facing budgets and projections use local fixtures only."""
import asyncio
import json
from types import SimpleNamespace

import pytest
from sqlalchemy.orm import sessionmaker

from app.providers.task_budget import BudgetLimit, MeteredProvider, TaskBudget
from app.providers.tool_calling import _Truncated, _bounded_turn
from app.workbench import service
from app.workbench.task_scope import ScopeError, TaskScope
from app.workbench.turn_context import _short_tool, estimate, packed, prepare_request
from app.workbench.tools import compact, _result_at_path


def _tool(name, length=0):
    return {"name":name, "description":name, "parameters":{
        "type":"object", "title":"Presentation", "properties":{"title":{"type":"string", "default":"x"*length}},
        "required":["title"]}}


def _receipt(num, **result):
    return {"role":"tool", "call_id":str(num),
            "content":packed({"tool_call_id":num,"result":result})}


def test_old_groups_are_atomic_and_only_the_view_is_compacted():
    user = {"role":"user","content":packed({"conversation":[{"role":"user","content":"retain me"}],
              "saved_tool_results":[{"id":54,"input":{"graph":"xyz"*12000}}]})}
    steer = {"role":"user","content":packed({"user_updates":["stop after comparing"]})}
    history = [user]
    for i in range(1, 11):
        history.extend([{"role":"assistant","items":[{"type":"reasoning","encrypted_content":str(i)},
                         {"type":"function_call","call_id":str(i)}]},
                        _receipt(i, status="completed", id=i, attachment_id=990+i, rows=["huge"*9000])])
        if i == 2:
            history.append({"role":"user","content":"image","images":[{"id":99,"data_url":"data:discard"}]})
        if i == 4:
            history.append(steer)
    original = packed(history)
    _, view, _ = prepare_request("guide",history,[])
    assert packed(history) == original
    rendered = packed(view)
    assert steer in view and "retain me" in rendered and "data:discard" not in rendered
    assert len(rendered) < len(original)/8
    assert [m["call_id"] for m in view if m["role"]=="tool"] == ["9","10"]
    assert [m["items"][0]["encrypted_content"] for m in view if m["role"]=="assistant"] == ["9","10"]
    assert [r["tool_call_id"] for m in view if m["role"]=="user"
            for r in json.loads(m["content"]).get("archived_tool_receipts",[])] == list(range(1,9))
    assert "read_tool_result" in rendered


def test_lazy_schemas_load_the_exact_contract_and_preserve_named_fields():
    tools = [_tool("inspect_tool"), _tool("finish"), _tool("large", 30000)]
    messages = [{"role":"user","content":'{"conversation":[]}'}]
    _, _, lean = prepare_request("",messages,tools)
    assert len(lean) == 2 and "large" in lean[0]["description"]
    messages += [{"role":"assistant","items":[]},{"role":"tool","content":packed({
        "tool_call_id":23,"tool":"inspect_tool","result":{"name":"large"}})}]
    _, _, loaded = prepare_request("",messages,tools)
    assert loaded[-1]["parameters"]["properties"] == tools[-1]["parameters"]["properties"]
    assert "title" not in loaded[-1]["parameters"] and tools[-1]["parameters"]["title"] == "Presentation"


def test_twice_paged_result_keeps_real_coordinates():
    source = {"points":[{"t":i, "spectrum":"λ"*2000} for i in range(60)]}
    wire = _short_tool(_receipt(12, **compact(source, tool_call_id=12)), 16000)
    reduced = json.loads(wire["content"])["result"]["points"]
    original = _result_at_path(source, reduced["read_original"]["path"])
    assert original == source["points"] and reduced["total_items"] == 60
    assert reduced["sampled_indices"] and len(reduced["sampled_indices"]) < 24
    assert "omitted_path" not in packed(reduced) or '["points","sampled_items"' not in packed(reduced)
    assert [original[i] for i in reduced["sampled_indices"]] == reduced["sampled_items"]


def test_task_meter_counts_truncation_review_and_extraction():
    class Provider:
        count = 0
        @_bounded_turn
        async def agent_turn(self, instructions, messages, tools):
            self.count += 1
            if self.count == 1:
                raise _Truncated("test")
            return {"_usage":{"input_tokens":210,"output_tokens":11}}

        async def extract_design_facts(self, context, images):
            return {"_usage":{"input_tokens":233,"output_tokens":22}}

    meter = TaskBudget(30000)
    wrapper = MeteredProvider(Provider(),meter,estimate)
    asyncio.run(wrapper.agent_turn("guide",[],[]))
    asyncio.run(wrapper.agent_turn("review",[],[]))
    asyncio.run(wrapper.extract_design_facts({},[]))
    assert meter.calls == 4 and meter.estimated == 1 and meter.output == 7000+11+11+22
    assert meter.input >= 210+210+233


def test_default_meter_does_not_cut_off_a_long_task():
    meter = TaskBudget()
    for _ in range(10):
        meter.reserve(28000, 7000)
        meter.settle(28000, 7000, {"input_tokens": 26000, "output_tokens": 500})
    assert meter.receipt() == {"limit": None, "input": 260000, "output": 5000,
                               "calls": 10, "estimated_calls": 0, "stopped": False}


def test_retry_budget_blocked_before_second_request():
    class Provider:
        count = 0
        @_bounded_turn
        async def agent_turn(self, instructions, messages, tools):
            self.count += 1
            raise _Truncated("test")

    meter = TaskBudget(10000)
    api = Provider()
    with pytest.raises(BudgetLimit):
        asyncio.run(MeteredProvider(api,meter,estimate).agent_turn("guide",[],[]))
    assert api.count == 1 and meter.stopped


def test_stop_before_next_paid_request_is_visible_and_recoverable(client,db,monkeypatch):
    api = SimpleNamespace(calls=0)

    async def agent_turn(instructions, messages, tools):
        api.calls += 1
        return {"calls":[{"name":"search_capabilities","id":"once","arguments":'{"query":"laser"}'}],
                "items":[],"_usage":{"input_tokens":36000,"output_tokens":600}}

    api.agent_turn = agent_turn
    monkeypatch.setattr(service,"SessionLocal",sessionmaker(bind=db.get_bind(),expire_on_commit=False,autoflush=False))
    monkeypatch.setattr(service,"get_ai_provider",lambda:api)
    case = client.post("/api/cases",json={"title":"task budget"}).json()
    root = f"/api/cases/{case['id']}/workbench"
    assert client.post(root+"/runs",json={"message":"help","token_budget":-2}).status_code == 422
    r = client.post(root+"/runs",json={"message":"帮我查查激光计算方法","token_budget":40000})
    assert r.status_code == 202
    full = client.get(root+"/runs/"+str(r.json()["task_id"])).json()
    assert full["result"]["failure_handoff"]["category"] == "token_budget"
    assert full["status"] == "partial" and full["tools"][0]["status"] == "completed"
    assert full["token_budget"]["stopped"] and full["token_budget"]["input"] == 36000
    assert full["result_origin"] == "system_receipt" and api.calls == 1
    assert client.get(root+"?include_latest_tools=false").json()["runs"][0]["token_budget"] == full["token_budget"]


def test_plain_edit_language_and_explicit_limits():
    scope = TaskScope("帮我把后面那片镜子换成焦距长点的，存一版跑一下。")
    assert scope.remaining == 1 and scope.run and scope.write and not scope.export_files
    scope.check("update_system_chain_layout", None)
    scope.applied("update_system_chain_layout", None)
    with pytest.raises(ScopeError):
        scope.check("update_system_chain_layout",None)
    for question in ["把它换成正透镜合适吗？","先别换成透镜，只分析","不存一版，先看看","翻译“存一版”"]:
        assert not TaskScope(question).write

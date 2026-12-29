"""Host policy tests use real persistence and solvers with a deterministic model script."""
import json
from types import SimpleNamespace

import pytest
from sqlalchemy.orm import sessionmaker

from app.models import AgentTask, AgentToolCall, ExperimentCase, GeneratedContent
from app.workbench import service
from app.workbench.continuation import Continuation, compact_old_discovery, context_result
from app.workbench.tools import compact, schemas


def test_exit_reference_follows_length_only_on_explicit_request(db):
    from app.workbench.chain_agent import UpdateSystemChainLayout, update_chain_layout
    from app.workbench.chain_graph import ChainSubmission, read_chain, save_chain
    case = ExperimentCase(title="Section edit", goal="test", cavity_type="custom")
    db.add(case)
    db.commit()
    project = {"title": "section", "system": {"mode": "single_pass", "input_radius_mm": .4,
        "elements": [{"kind": "space", "name": "gap", "uid": "gap", "length_mm": 35}]},
        "observation_planes": [
            {"uid": "meter", "name": "meter", "position_reference": "fixed_z", "z_mm": 3},
            {"uid": "out", "name": "end", "position_reference": "fixed_z", "z_mm": 35}]}
    original = save_chain(db, case.id, ChainSubmission(graph={
        "title": "bench", "nodes": [{"kind": "layout", "uid": "arm", "label": "arm", "project": project}]}))
    def apply(**kwargs):
        return update_chain_layout(db, case.id, UpdateSystemChainLayout(
            chain_id=original["id"], node_uid="arm", **kwargs,
            edits=[{"element_uid": "gap", "parameter": "length_mm", "value": 20}]), None)
    with pytest.raises(ValueError, match="follow_exit_planes"):
        apply()
    with pytest.raises(ValueError, match="原来不在"):
        apply(follow_exit_planes=["meter"])
    with pytest.raises(ValueError, match="同时"):
        apply(follow_exit_planes=["out"], keep_planes=["out"])
    child = apply(follow_exit_planes=["out"], keep_planes=["meter"])
    def positions(record):
        return [p["z_mm"] for p in record["graph"]["nodes"][0]["project"]["observation_planes"]]
    assert positions(child) == [3,20]
    assert positions(read_chain(db, case.id, original["id"])) == [3,35]


def cavity(length=50):
    return {"mode":"standing_wave","wavelength_nm":1064,"elements":[
        {"name":"M1","kind":"mirror"},{"name":"air","kind":"space","length_mm":length},
        {"name":"M2","kind":"mirror","radius_mm":200}]}


class ModelScript:
    def __init__(self,script):
        self.script=iter(script)
        self.turns=[]
    async def agent_turn(self,instructions,messages,tools):
        self.turns.append({"messages":json.loads(json.dumps(messages)),"tools":[t["name"] for t in tools]})
        item=next(self.script)
        name,args=item(messages) if callable(item) else item
        return {"items":[],"calls":[{"id":"call"+str(len(self.turns)),"name":name,"arguments":json.dumps(args)}]}


def finish(messages,status="completed"):
    data=[json.loads(m["content"]) for m in messages if m["role"]=="tool"]
    ids=[r["tool_call_id"] for r in data if r["result"].get("status","completed") in {"completed","partial"} and not r["result"].get("host_execution_checkpoint")]
    return "finish",{"status":status,"summary":"基于保存的真实记录交付结果。","evidence_tool_call_ids":ids}


@pytest.fixture
def runner(client,db,monkeypatch):
    monkeypatch.setattr(service,"SessionLocal",sessionmaker(bind=db.get_bind(),expire_on_commit=False))
    case=ExperimentCase(title="空白 Agent 编排验收",goal="真实计算",cavity_type="custom")
    db.add(case)
    db.commit()
    def run(script, *, system_graph=None, start_empty=False):
        endpoint=f"/api/cases/{case.id}"
        binding={"viewed_empty_project":True} if start_empty else {}
        if system_graph is not None:
            saved=client.post(endpoint+"/chains",json={"graph":system_graph})
            assert saved.status_code==200,saved.text
            system_id=saved.json()["id"]
            baseline=client.post(f"{endpoint}/chains/{system_id}/run",json={})
            assert baseline.status_code==200,baseline.text
            binding={"context_refs":{"system_chain_id":system_id}}
            script=script(system_id,baseline.json())
        provider=ModelScript(script)
        monkeypatch.setattr(service,"get_ai_provider",lambda:provider)
        response=client.post(endpoint+"/workbench/runs",json={"message":"执行全部指定计算并给出依据",**binding})
        assert response.status_code==202,response.text
        result=client.get(f"/api/cases/{case.id}/workbench/runs/{response.json()['task_id']}").json()
        artifact=db.get(GeneratedContent,result["final_content_id"])
        return result,artifact.content.get("execution_receipt"),provider
    yield run
    service.ACTIVE_RUNS.clear()


def test_attached_system_is_updated_and_rerun_as_one_graph(runner,db):
    def layout(uid,length):
        elements=[{"uid":"air","name":"空气","kind":"space","length_mm":length}]
        return {"uid":uid,"kind":"layout","label":uid,"project":{
            "title":uid,"system":{"mode":"single_pass","wavelength_nm":532,"input_radius_mm":.42,"elements":elements},
            "observation_planes":[{"uid":"in","name":"入口","target_uid":"air","depth_mm":0},
                                  {"uid":"end","name":"出口","target_uid":"air","depth_mm":length}]}}
    source,receiver=layout("source",10),layout("receiver",260)
    receiver["project"]["system"]["elements"]=[
        {"uid":"pre","name":"镜前","kind":"space","length_mm":160},
        {"uid":"lens","name":"透镜","kind":"lens","focal_mm":45},
        {"uid":"air","name":"镜后","kind":"space","length_mm":100},
    ]
    receiver["project"]["observation_planes"][0]["target_uid"]="pre"
    receiver["project"]["observation_planes"][1]["depth_mm"]=100
    link={"from":{"node":"source","plane_uid":"end"},
          "to":{"node":"receiver","plane_uid":"in"},"basis":"同一轴线和参考面"}
    graph={"title":"待优化整机","nodes":[source,receiver],"physical_links":[link],"edges":[]}

    def script(system_id,baseline):
        assert baseline["status"]=="completed"
        def execute_updated(messages):
            results=[json.loads(m["content"])["result"] for m in messages if m["role"]=="tool"]
            output=next(result for result in results if result.get("parent_id")==system_id)
            assert output["parent_id"]==system_id
            return "run_system_chain",{"chain_id":output["id"]}
        return [
            ("read_system_chain",{}),
            ("update_system_chain_layout",{"chain_id":system_id,"node_uid":"receiver",
            "edits":[{"element_uid":"pre","parameter":"length_mm","value":225},
                     {"element_uid":"air","parameter":"length_mm","value":35}],"keep_planes":["end"]}),
            finish,
            execute_updated,
            finish,
        ]
    result,receipt,provider=runner(script,system_graph=graph)
    assert result["status"]=="completed",result
    original=result["model_basis"]
    updated=result["result_model"]
    assert original["kind"]==updated["kind"]=="system_chain"
    assert result["request_references"]["context_refs"]["system_chain_id"]==original["chain_id"]
    assert updated["chain_id"]!=original["chain_id"] and updated["chain_run_id"]
    assert not receipt["pending_chain_ids"]
    model_context=json.loads(provider.turns[0]["messages"][0]["content"])
    assert model_context["question_model"]["chain_id"]==original["chain_id"]
    assert all(node["revision_id"] for node in model_context["selected_references"]["system_chain"]["nodes"])
    before=db.get(GeneratedContent,original["chain_id"]).content["graph"]
    after=db.get(GeneratedContent,updated["chain_id"]).content["graph"]
    assert after["physical_links"]==before["physical_links"] and after["nodes"][0]==before["nodes"][0]
    assert after["nodes"][1]["project"]["observation_planes"][1]["depth_mm"]==35
    assert db.get(GeneratedContent,updated["chain_run_id"]).content["chain_id"]==updated["chain_id"]
    assert not db.query(GeneratedContent).filter_by(content_type="optical_project").count()


def test_receiver_field_search_advertises_actual_graph_methods_and_connection_recovery(runner):
    def section(uid, wavelength):
        return {"uid":uid,"label":uid,"kind":"layout","project":{
            "title":uid,"system":{"mode":"single_pass","wavelength_nm":wavelength,"input_radius_mm":.4,
                                "elements":[{"uid":"gap","name":"空气","kind":"space","length_mm":10}]},
            "observation_planes":[{"uid":"face","name":"参考面","position_reference":"fixed_z","z_mm":0}],
        }}
    graph = {"title":"跨频率连接诊断","nodes":[section("source",900),section("receiver",450)],
             "physical_links":[{"from":{"node":"source","plane_uid":"face"},"to":{"node":"receiver","plane_uid":"face"},
                                "basis":"需识别无转换模型的跨波长连接"}],"edges":[]}
    run, _, provider = runner([
        ("search_capabilities", {"query":"nonlinear spatial field receiver system chain","limit":8}),
        ("inspect_tool", {"name":"save_system_chain"}),
        ("save_system_chain", {"graph":graph}),
        lambda m: finish(m,"partial"),
    ], start_empty=True)
    search, inspected, invalid = run["tools"][:3]
    assert "resolved_crystal_pulse" in {item["name"] for item in search["output"]["items"]}
    assert "resolved_crystal_pulse" in provider.turns[1]["tools"]
    contract = inspected["output"]["system_field_contract"]
    assert contract == search["output"]["system_field_contract"]
    assert "scan_bound_thermal_cavity" in contract["methods"]["layout_hot_cavity"]
    assert "v1/primary/element/<element_uid>/length" in contract["contracts"]["three_wave"]
    assert invalid["status"]=="failed"
    assert "same-wavelength" in invalid["output"]["recovery"]
    assert "exit plane" in invalid["output"]["recovery"]
    assert "system_field_contract" in invalid["output"]["recovery"]


def test_distinct_executed_physics_earns_same_task_continuation(runner,monkeypatch,db):
    monkeypatch.setattr(service,"MAX_ROUNDS",3)
    run,receipt,provider=runner([*(('analyze_optical_system',cavity(n)) for n in (50,51,52)),finish])
    assert run["status"]=="completed" and len(provider.turns)==4
    assert db.query(AgentTask).count()==1
    checkpoint=receipt["checkpoints"][0]
    assert checkpoint["decision"]=="continue" and len(checkpoint["new_evidence"])==2
    assert checkpoint["round_limit"]==6
    assert run["execution_receipt"]==receipt
    assert all(db.get(AgentToolCall,row["tool_call_id"]).status=="completed" for row in checkpoint["new_evidence"])


def test_repeated_identical_requests_do_not_earn_progress_or_another_window(runner,monkeypatch):
    monkeypatch.setattr(service,"MAX_ROUNDS",4)
    run,receipt,provider=runner([('analyze_optical_system',cavity())]*3+[lambda m:finish(m,"partial")])
    assert run["status"]=="partial" and len(receipt["productive_calls"])==1
    assert receipt["checkpoints"][-1]["reason"]=="repeated_request"
    assert provider.turns[-1]["tools"]==["finish"]


def test_comparison_repeats_only_for_the_same_eligible_designs():
    state = Continuation(24, 48)

    def compare(call, ids):
        rows = [{"chain_id": i, "eligible": True} for i in ids]
        rows.append({"chain_id": 100 + call, "eligible": False})
        state.observe("compare_designs", {"metric": "radius", "purpose": str(call)},
                      {"rows": rows, "call_id": call}, "completed", call, computational=True)
        state.end_round()
        return state.checkpoint(call, call)

    for call in range(1, 5):
        assert compare(call, range(1, call + 2)) is None
    assert compare(5, [5, 4, 3, 2, 1]) is None
    assert compare(6, [1, 2, 3, 4, 5])["reason"] == "repeated_request"
    assert len(state.productive) == 4


def test_discovery_never_earns_extension_and_retains_original_schema(runner,monkeypatch):
    monkeypatch.setattr(service,"MAX_ROUNDS",3)
    run,receipt,provider=runner([('inspect_tool',{'name':'analyze_optical_system'}),('inspect_tool',{'name':'scan_optical_system'}),lambda m:finish(m,"partial")])
    assert run["status"]=="partial" and not receipt["productive_calls"]
    assert receipt["checkpoints"][-1]["reason"]=="insufficient_new_results"
    assert "parameters" in run["tools"][0]["output"]
    wire=json.loads(next(m["content"] for m in provider.turns[1]["messages"] if m["role"]=="tool"))
    assert "parameters" not in wire["result"] and wire["result"]["parameter_contract"]
    assert 'analyze_optical_system' in provider.turns[1]["tools"]


def test_continuation_has_a_hard_cap_even_with_new_results(runner,monkeypatch):
    monkeypatch.setattr(service,"MAX_ROUNDS",3)
    monkeypatch.setattr(service,"MAX_AUTO_CONTINUATIONS",1)
    run,receipt,provider=runner([*(('analyze_optical_system',cavity(n)) for n in range(50,55)),finish])
    assert len(provider.turns)==6 and provider.turns[-1]["tools"]==["finish"]
    assert [e["decision"] for e in receipt["checkpoints"]]==["continue","handoff"]
    assert receipt["checkpoints"][-1]["reason"]=="continuation_cap"


@pytest.mark.parametrize("premature_status", ["partial", "completed"])
def test_saved_chain_pending_execution_defers_partial_once_without_extra_budget(runner,db,premature_status):
    graph={"title":"简单腔真实图","nodes":[{"uid":"cavity","label":"腔","kind":"layout",
        "project":{"title":"腔","system":cavity(),"parts":[],"assumptions":[]}}],"edges":[]}
    def run_graph(messages):
        saved=next(json.loads(m["content"])["result"]["id"] for m in messages if m["role"]=="tool" and "graph" in json.loads(m["content"])["result"])
        return "run_system_chain",{"chain_id":saved}
    run,receipt,provider=runner([('save_system_chain',{'graph':graph}),lambda m:finish(m,premature_status),run_graph,finish],start_empty=True)
    assert run["status"]=="completed",run
    assert receipt["checkpoints"][0]["reason"]=="ready_saved_chain"
    assert receipt["checkpoints"][0]["extension"]==0
    assert not receipt["pending_chain_ids"]
    assert run["tools"][1]["name"]=="finish" and run["tools"][1]["status"]=="partial"
    assert run["tools"][2]["output"]["nodes"][0]["revision_id"]
    assert run["model_basis"]["kind"]=="empty" and run["result_model"]["kind"]=="system_chain"
    assert run["result_model"]["title"]==graph["title"]
    assert run["result_model"]["chain_run_id"]==run["tools"][2]["output"]["id"]
    assert run["tools"][0]["output"]["chain_view"]["href"].endswith("?chain="+str(run["tools"][0]["output"]["id"]))
    assert db.query(GeneratedContent).filter_by(content_type="system_chain_run").count()==1


def test_same_immutable_chain_is_not_executed_twice(runner,db):
    graph={"title":"一次执行","nodes":[{"uid":"cavity","label":"腔","kind":"layout",
        "project":{"title":"腔","system":cavity(),"parts":[],"assumptions":[]}}],"edges":[]}
    def execute_graph(messages):
        saved=next(json.loads(m["content"])["result"]["id"] for m in messages if m["role"]=="tool" and "graph" in json.loads(m["content"])["result"])
        return "run_system_chain",{"chain_id":saved}
    run,_,_=runner([('save_system_chain',{'graph':graph}),execute_graph,execute_graph,lambda m:finish(m,"partial")])
    assert run["tools"][2]["status"]=="failed" and "already attempted" in run["tools"][2]["error"]
    assert db.query(GeneratedContent).filter_by(content_type="system_chain_run").count()==1


def test_explicit_resume_relinks_one_case_owned_run_without_solving_again(runner, db):
    from app.workbench.design_harness import ResumeDesign, resume_receipt
    graph={"title":"已有工程","nodes":[{"uid":"cavity","label":"腔","kind":"layout",
        "project":{"title":"腔","system":cavity(82),"parts":[],"assumptions":[]}}],"edges":[]}
    def execute_graph(messages):
        saved=next(json.loads(m["content"])["result"]["id"] for m in messages if m["role"]=="tool")
        return "run_system_chain",{"chain_id":saved}
    run,_,_=runner([("save_system_chain",{"graph":graph}),execute_graph,finish])
    trace=run["tools"][1]
    case_id=db.get(AgentTask,run["id"]).case_id
    args=ResumeDesign(tool_call_id=trace["id"])
    refs={"tool_call_ids":[trace["id"]]}
    chain_id=trace["output"]["chain_id"]
    result=resume_receipt(db,case_id,chain_id,refs,args)
    assert result["reused_from"]["run_id"]==trace["output"]["id"]
    assert result["reused_from"]["task_id"]==run["id"]
    for owner,chain,selected in ((case_id+1,chain_id,refs),(case_id,chain_id+1,refs),(case_id,chain_id,{})):
        with pytest.raises(ValueError):
            resume_receipt(db,owner,chain,selected,args)
    assert db.query(GeneratedContent).filter_by(content_type="system_chain_run").count()==1


def test_idempotent_resave_does_not_requeue_executed_chain(runner,db):
    graph={"title":"幂等保存","nodes":[{"uid":"cavity","label":"腔","kind":"layout",
        "project":{"title":"腔","system":cavity(),"parts":[],"assumptions":[]}}],"edges":[]}
    def execute_graph(messages):
        saved=next(json.loads(m["content"])["result"]["id"] for m in messages if m["role"]=="tool" and "graph" in json.loads(m["content"])["result"])
        return "run_system_chain",{"chain_id":saved}
    def resave(messages):
        # The frozen graph includes persistent element UIDs assigned on first save.
        saved=next(json.loads(m["content"])["result"]["graph"] for m in messages if m["role"]=="tool" and "graph" in json.loads(m["content"])["result"])
        return "save_system_chain",{"graph":saved}
    run,receipt,provider=runner([('save_system_chain',{'graph':graph}),execute_graph,resave,finish])
    assert run["status"]=="completed" and len(provider.turns)==4
    assert not receipt["pending_chain_ids"] and not receipt["checkpoints"]
    assert run["tools"][0]["output"]["id"]==run["tools"][2]["output"]["id"]
    assert db.query(GeneratedContent).filter_by(content_type="system_chain_run").count()==1


def test_progress_policy_rejects_metadata_and_can_stop_repeated_failures():
    state=Continuation(24,48)
    for i in range(3):
        state.observe("bad_tool",{"purpose":str(i)}, {"error":"invalid"},"failed",i)
        state.end_round()
    event=state.checkpoint(3,3)
    assert event["decision"]=="handoff" and event["reason"]=="repeated_request"
    assert not event["new_evidence"]


def test_old_discovery_compaction_preserves_call_pairing_and_durable_ids():
    messages=[]
    for i in range(5):
        messages.extend([{"role":"assistant","items":[{"call_id":str(i)}]},
          {"role":"tool","call_id":str(i),"content":json.dumps({"tool_call_id":i+1,"discovery_tool":"inspect_tool","result":{"name":"tool"+str(i),"parameters":{"huge":"schema"}}})}])
    compact_old_discovery(messages)
    compact_old_discovery(messages)
    assert len(messages)==10 and [m["call_id"] for m in messages if m["role"]=="tool"]==[str(i) for i in range(5)]
    first=json.loads(messages[1]["content"])
    assert first["result"]["names"]==["tool0"] and first["result"]["read_full"]=={"tool_call_id":1}
    assert "parameters" in json.loads(messages[-1]["content"])["result"]


def test_chain_is_available_at_start_with_real_discriminated_schema():
    definitions={row["name"]:row for row in schemas(service.STARTING_TOOLS)}
    assert {"save_system_chain","run_system_chain"} <= definitions.keys()
    schema=definitions["save_system_chain"]["parameters"]
    assert "graph" in schema["properties"] and "LayoutNode" in schema["$defs"]


def test_ready_plan_is_not_forced_forever_or_reported_as_completed(runner,db):
    graph={"title":"尚未执行","nodes":[{"uid":"cavity","label":"腔","kind":"layout",
        "project":{"title":"腔","system":cavity(),"parts":[],"assumptions":[]}}],"edges":[]}
    run,receipt,provider=runner([('save_system_chain',{'graph':graph}),finish,finish])
    assert run["status"]=="partial" and len(provider.turns)==3
    assert [e["decision"] for e in receipt["checkpoints"]]==["continue","handoff"]
    assert receipt["checkpoints"][-1]["reason"]=="pending_chain_not_executed"
    assert not db.query(GeneratedContent).filter_by(content_type="system_chain_run").count()
    assert "不代表已执行" in run["result"]["failure_handoff"]["progress_summary"]
    db.expire_all()
    assert service.recorded_finish(db.query(AgentTask).one())["status"]=="partial"


@pytest.mark.parametrize("lookup", [False, True])
@pytest.mark.parametrize("explanation", [False, True])
def test_explanation_does_not_certify_execution(runner, lookup, explanation):
    def answer(messages):
        name, args = finish(messages)
        if explanation:
            args.update(explanation_only=True, summary="说明该方法的适用范围。")
        return name, args
    actions = [("inspect_tool", {"name":"analyze_optical_system"})] if lookup else []
    run, _, _ = runner([*actions, answer])
    assert run["status"] == ("completed" if explanation else "partial")
    assert ("explanation_only" in run["result"]) == explanation


def test_explanation_cannot_claim_calculated_facts_without_evidence():
    answer = {"status":"completed", "summary":"说明", "explanation_only":True,
              "facts":[{"kind":"calculated", "statement":"输出功率 5 W"}]}
    assert service.validate_finish(answer, {}).status == "partial"


def test_later_tool_output_cannot_retroactively_validate_a_finish():
    finish_call = SimpleNamespace(id=2, tool_name="finish", status="completed", output_json={"status":"completed"},
                                  input_json={"status":"completed","summary":"结果","evidence_tool_call_ids":[3]})
    later = SimpleNamespace(id=3, tool_name="analyze_optical_system", status="completed", output_json={"stable":True})
    assert service.recorded_finish(SimpleNamespace(tool_calls=[later, finish_call])) is None


@pytest.mark.parametrize("retry", [False, True])
def test_only_a_successful_retry_can_clear_a_failed_calculation(runner, db, retry):
    def answer(messages):
        name, args = finish(messages)
        if not retry:
            args["explanation_only"] = True
        return name, args
    attempts = [("analyze_optical_system", {})]
    if retry:
        attempts.append(("analyze_optical_system", cavity()))
    run, _, _ = runner([("inspect_tool", {"name":"analyze_optical_system"}), *attempts, answer])
    assert run["tools"][1]["status"] == "failed"
    assert run["status"] == ("completed" if retry else "partial")
    assert run["result"].get("diagnostic_tool_call_ids", []) == ([] if retry else [run["tools"][1]["id"]])
    db.expire_all()
    assert service.recorded_finish(db.query(AgentTask).one())["status"] == run["status"]


@pytest.mark.parametrize("bound", [False, True])
@pytest.mark.parametrize("complete", [False, True])
def test_chain_outcome_cannot_be_hidden_by_citing_only_its_save(runner, db, bound, complete):
    graph = {"title":"Receiver", "nodes":[
        {"uid":"bench", "kind":"layout", "label":"path", "project":{"title":"path", "system":{
            "mode":"single_pass", "wavelength_nm":1064, "input_radius_mm":0.3,
            "elements":[{"uid":"air","kind":"space","name":"air","length_mm":105}]},
            "observation_planes":[{"uid":"end","name":"exit","target_uid":"air","depth_mm":105}]}},
        {"uid":"field","kind":"study","label":"detector","section":"bench",
         "method":"propagate_coherent_field","inputs":{"samples":128, "plane_uid":"end"}}],
        "edges":[{"from_node":"bench","from_port":"v1/layout" if complete else "v1/missing",
                  "to_node":"field","to_input":"layout","registration":"same axis and plane"}]}

    def execute_saved(messages):
        record = json.loads(messages[-1]["content"])
        return "run_system_chain", {"chain_id":record["result"]["id"]}

    def answer(messages):
        name, args = finish(messages)
        if not complete:
            # Selectively cite the save/read and omit the partial run.
            args["evidence_tool_call_ids"] = args["evidence_tool_call_ids"][:1]
        return name, args

    def attached(chain_id, baseline):
        return [("read_system_chain", {}), ("run_system_chain", {"chain_id":chain_id}), answer]
    if bound:
        run, _, _ = runner(attached, system_graph=graph)
    else:
        run, _, _ = runner([("save_system_chain", {"graph":graph}), execute_saved, answer], start_empty=True)
    expected = "completed" if complete else "partial"
    assert run["tools"][1]["status"] == run["result_model"]["chain_status"] == expected
    assert run["status"] == run["result"]["status"] == expected
    if not complete:
        handoff = run["result"]["failure_handoff"]
        assert "工作台" in handoff["reason"]
        assert handoff["diagnostics"][0]["tool_call_id"] == run["tools"][1]["id"]
    db.expire_all()
    assert service.recorded_finish(db.query(AgentTask).one())["status"] == expected


def test_user_stop_after_extension_prevents_returned_operation(runner,monkeypatch,db):
    monkeypatch.setattr(service,"MAX_ROUNDS",3)
    def stop(messages):
        with service.SessionLocal() as other:
            task=other.query(AgentTask).one()
            task.status="cancelled"
            other.commit()
        return 'analyze_optical_system',cavity(52)
    run,receipt,provider=runner([('analyze_optical_system',cavity(50)),('analyze_optical_system',cavity(51)),stop])
    assert run["status"]=="cancelled" and len(run["tools"])==2
    assert len(provider.turns)==3 and receipt["checkpoints"][0]["decision"]=="continue"
    assert run["result"]["failure_handoff"]["category"]=="cancelled"


def test_explicit_unsupported_is_not_overridden_by_ready_graph(runner):
    graph={"title":"模型范围","nodes":[{"uid":"cavity","label":"腔","kind":"layout",
        "project":{"title":"腔","system":cavity(),"parts":[],"assumptions":[]}}],"edges":[]}
    def unsupported(messages):
        name,args=finish(messages,"unsupported")
        args["next_steps"]=["需要另行提供适用的增益模型。"]
        return name,args
    run,receipt,provider=runner([('save_system_chain',{'graph':graph}),unsupported])
    assert run["status"]=="unsupported" and len(provider.turns)==2 and not receipt["checkpoints"]


def test_stagnation_hands_off_even_when_invalid_requests_are_different():
    state=Continuation(24,48)
    for i in range(6):
        state.observe("invalid",{"argument":i},{"error":"wrong contract"},"failed",i)
        state.end_round()
    assert state.checkpoint(6,6)["reason"]=="no_new_evidence"


def test_receipt_snapshots_do_not_mutate_after_commit():
    state=Continuation(3,48)
    before=state.receipt()
    state.observe("analyze",{}, {"value":42},"completed",1,computational=True)
    assert not before["productive_calls"] and len(state.receipt()["productive_calls"])==1


def test_native_tool_schemas_resolve_references_within_each_definition():
    def local_refs(value):
        if isinstance(value, dict):
            if "$ref" in value:
                yield value["$ref"]
            for item in value.values():
                yield from local_refs(item)
        elif isinstance(value, list):
            for item in value:
                yield from local_refs(item)

    definitions = schemas([*service.STARTING_TOOLS, "save_optical_project"])
    for tool in definitions:
        schema = tool["parameters"]
        for ref in local_refs(schema):
            assert ref.startswith("#/$defs/") and ref.split("/")[-1] in schema["$defs"], tool["name"]


def test_chain_handoff_reports_executed_and_blocked_nodes():
    from app.workbench.handoff import build_handoff,LIMIT
    call=SimpleNamespace(id=1,tool_name="run_system_chain",status="partial",output_json={
        "id":40,"chain_id":30,"status":"partial","nodes":[{"uid":"source","status":"completed","study_run_id":11},
        {"uid":"receiver","status":"blocked","message":"上游未发布所需的光场。"}],"warnings":["source"]})
    receipt=build_handoff(SimpleNamespace(tool_calls=[call]),LIMIT)
    assert "1/2" in receipt["progress_summary"] and "系统链 #30" in receipt["progress_summary"]
    assert "receiver：上游未发布" in receipt["diagnostics"][0]["summary"]


def test_failed_discovery_keeps_actual_failure_and_no_callable_claim():
    failed={"status":"failed","error":"No such method"}
    assert context_result("inspect_tool",failed,1,compact)==failed
    messages=[{"role":"tool","call_id":"a","content":json.dumps({"tool_call_id":1,"discovery_tool":"inspect_tool","result":failed})}]
    for i in range(3):
        messages.append({"role":"tool","call_id":str(i),"content":json.dumps({"tool_call_id":i+2,"discovery_tool":"inspect_tool","result":{"name":"method"+str(i)}})})
    original=messages[0].copy()
    compact_old_discovery(messages)
    assert messages[0]==original

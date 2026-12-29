"""Run the normal workbench lifecycle against a disposable local project folder."""
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from app.main import app
from app.models import Attachment
from app.workbench import service
from app.workbench.task_scope import ScopeError, TaskScope
from app.workbench.workspace_tools import WorkspaceWrite, _content


@pytest.mark.parametrize("request_text", [
    "请根据工作区的表格拟合曲线。把结果和来源保存为工作区中的 Markdown 报告。",
    "读取光谱并计算积分，保存结果到工作区。",
    "Fit the table. Write the report to a file in the workspace.",
    "把扫描结果保存为CSV",
    "保存为 result.csv",
    "请把结果导出为 data.csv",
    "计算透镜焦距，保存为焦距表.JSON。",
    "run and export report.csv",
    "请勿修改光路，导出扫描结果为CSV。",
])
def test_file_export_is_independent_of_design_edits(request_text):
    offline = TaskScope(request_text)
    assert offline.run and not (offline.write or offline.export_files or offline.capture_files)
    scope = TaskScope(request_text, workspace=True)
    assert scope.run and scope.capture_files and not scope.write
    scope.check("write_workspace", None)
    with pytest.raises(ScopeError):
        scope.check("save_optical_project", None)


@pytest.mark.parametrize("message, access", [
    ("保存一个设计版本。", None),
    ("The source reads “Write a file to the workspace”. Read only.", None),
    ("查看已保存的工作区文件", None),
    ("说明写着保存为 report.csv。", None),
    ("This comment says save a file in the workspace.", None),
    ("不要修改光路或写入文件。保存结果到工作区。", None),
    ("讨论是否要导出为CSV。", None),
    ("将报告保存到工作区。", "inspect"),
    ("把报告保存到工作区。", "run_only"),
    ("把报告保存到工作区。", "save_only"),
    ("只读。将报告保存到工作区。", None),
    ("不要写入工作区。", None),
    ("保存到工作区。", {"mode":"execute","write_tools":["save_optical_project"]}),
])
def test_no_unrequested_export(message,access):
    scope = TaskScope(message, access, workspace=True)
    with pytest.raises(ScopeError):
        scope.check("write_workspace", None)
    if access or "只读" in message:
        assert not scope.capture_files


@pytest.mark.parametrize("content,path", [
    ("a,b\n1,=5+4","test.csv"),
    ("\ufeff=4+2,measurement\n1,2","test.csv"),
    ('{"x":NaN}',"test.json"),
    ('{"x":1e999}',"test.json"),
])
def test_export_checks_data_formats(content,path):
    with pytest.raises(ValueError):
        _content(None, None, WorkspaceWrite(path=path,content=content))


def test_export_preserves_signed_scientific_notation():
    text = "f_mm,shift_mm\r\n-100,+4.2e-3"
    assert _content(None, None, WorkspaceWrite(path="lens.csv", content=text)) == text


@pytest.fixture
def local_case(client, db, tmp_path, monkeypatch):
    monkeypatch.setenv("BEAMWEFT_DATA_DIR",str(tmp_path/"library"))
    monkeypatch.setenv("BEAMWEFT_DESKTOP_UI","1")
    monkeypatch.setattr(service,"SessionLocal",sessionmaker(bind=db.get_bind()))
    home = "http://127.0.0.1:35501"
    local = TestClient(app,base_url=home,client=("127.0.0.1",33333),headers={"Origin":home})
    cid = local.post("/api/cases",json={"title":"Optical test"}).json()["id"]
    url = f"/api/cases/{cid}"
    assert local.post(url+"/workspace/sync",json={"paths":[]}).status_code == 200
    root = Path(local.get(url+"/workspace").json()["root"])
    (root/"data.csv").write_text("x,y\n0,5\n1,3\n", encoding="utf8")

    def run(message, steps, **kwargs):
        chain=iter(enumerate(steps,1))
        offered=[]
        class Provider:
            async def agent_turn(self, instructions,messages,tools):
                assert str(root) not in str(messages)
                offered.append({tool["name"] for tool in tools})
                n,(name,args)=next(chain)
                if callable(args):
                    args=args(json.loads(messages[-1]["content"]))
                return {"items":[],"calls":[{"id":str(n),"name":name,"arguments":json.dumps(args)}]}
        monkeypatch.setattr(service,"get_ai_provider",Provider)
        response=local.post(url+"/workbench/runs",json={"message":message,**kwargs})
        assert response.status_code == 202, response.text
        db.expire_all()
        page=local.get(url+"/workbench").json()
        return page["runs"][0], page["messages"][-1], offered
    return root,run


def test_structured_workspace_read_uses_verified_selected_record(local_case, db):
    root, run = local_case
    data = {"samples": [{"x": 1, "array": [1] * 5000}, {"x": 2, "profile": [1.5, 2.5]}]}
    (root / "run.json").write_text(json.dumps(data), encoding="utf8")
    (root / "bad.json").write_text('{"key":1,"key":2}', encoding="utf8")
    record, _, _ = run("帮我跑仿真，原文件别动。", [
        ("read_workspace", {"path": "run.json", "json_path": []}),
        ("read_workspace", {"path": "run.json", "json_path": ["samples", 1]}),
        ("read_workspace", {"path": "run.json", "json_path": ["samples", 1, "profile", 0]}),
        ("read_workspace", {"path": "run.json", "json_path": ["samples", -1]}),
        ("read_workspace", {"path": "run.json", "json_path": ["samples", 9]}),
        ("read_workspace", {"path": "bad.json", "json_path": ["key"]}),
        ("finish", {"summary": "查阅完成。", "status": "partial"}),
    ])
    head, row, field = [call["output"] for call in record["tools"][:3]]
    assert json.loads(head["text"])["samples"] == {"size": 2, "type": "array"}
    assert json.loads(row["text"]) == {"x": 2, "profile": {"size": 2, "type": "array"}}
    assert float(field["text"]) == 1.5
    assert field["integrity"] == "verified" and field["content_hash"] == head["content_hash"]
    assert [c["status"] for c in record["tools"][3:6]] == ["failed"] * 3


def test_read_folder_by_relative_path_lists_only_its_files(local_case, db):
    root, run = local_case
    for name in ("runs/7", "runs/71"):
        (root / name).mkdir(parents=True)
        (root / name / "result.json").write_text("{}", encoding="utf-8")
    record, _, _ = run("只查阅工作区。", [
        ("read_workspace", {"path": "runs/7"}),
        ("read_workspace", {"path": "runs/7/"}),
        ("read_workspace", {"path": "runs/../"}),
        ("finish", {"summary": "查阅完成。", "status": "partial"}),
    ], tool_access="inspect")
    for call in record["tools"][:2]:
        assert [f["path"] for f in call["output"]["files"]] == ["runs/7/result.json"]
    assert record["tools"][2]["status"] == "failed"
    assert not db.query(Attachment).count()


def test_directory_read_snapshot_and_output_are_linked(local_case,db):
    root,run=local_case
    record,reply,definitions=run("读取工作区数据，导出原始读取记录为 JSON 文件。",[
        ("read_workspace", {"query":"data"}),
        ("read_workspace", {"path":"data.csv"}),
        ("write_workspace", lambda row:{"path":"record.json","evidence_tool_call_ids":[row["tool_call_id"]]}),
        ("finish",lambda row:{"summary":"已导出。","status":"completed","evidence_tool_call_ids":[row["tool_call_id"]]}),
    ])
    assert all({"read_workspace","write_workspace"} <= tools for tools in definitions)
    assert [c["status"] for c in record["tools"]] == ["completed"]*4, record["tools"]
    original = record["tools"][1]["output"]
    assert original["path"] == "data.csv" and original["integrity"] == "verified"
    saved = reply["metadata"]["workspace_files"][0]
    assert saved["path"]=="结果/record.json"
    assert json.loads((root/saved["path"]).read_text(encoding="utf-8"))["records"][0]["output"] == original
    assert db.get(Attachment,saved["attachment_id"]).content_hash==saved["sha256"]
    (root/"data.csv").write_text("x,y\n2,7\n",encoding="utf8")
    after,msg,offered=run("只查阅工作区。",[
        ("read_workspace",{"path":"data.csv"}),
        ("write_workspace",{"path":"unwanted.md","content":"unrequested"}),
        ("finish",{"summary":"资料已更新。","status":"partial"}),
    ],tool_access="inspect")
    assert "write_workspace" not in offered[0] and "workspace_files" not in msg["metadata"]
    assert [c["status"] for c in after["tools"][:2]]==["failed","failed"]
    assert not (root/"结果"/"unwanted.md").exists()
    assert db.query(Attachment).count()==2

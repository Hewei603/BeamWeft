"""Regression tests for authorization hardening."""

from app.models import GeneratedContent, User
from tests.support.harness import use_script


def _create_user(db, email, role="user"):
    user = User(email=email, display_name=email, role=role)
    db.add(user)
    db.commit()
    db.refresh(user)
    return user.id


def test_provisioned_user_cannot_escalate_role_via_header(client, db):
    """A user stored with role 'user' stays a user even if they claim admin."""
    eve_id = _create_user(db, "eve@example.com", role="user")

    forged = {"x-user-role": "admin", "x-user-id": str(eve_id), "x-user-email": "eve@example.com"}
    attempt = client.post(
        "/api/inventory/items",
        headers=forged,
        json={"name": "Mirror", "category": "mirror"},
    )
    assert attempt.status_code == 403


def test_admin_role_from_db_is_honored(client, db):
    """A user stored with role 'admin' keeps admin even without an admin header."""
    admin_id = _create_user(db, "realadmin@example.com", role="admin")

    plain = {"x-user-role": "user", "x-user-id": str(admin_id), "x-user-email": "realadmin@example.com"}
    created = client.post(
        "/api/inventory/items",
        headers=plain,
        json={"name": "HR Mirror", "category": "mirror", "roc_is_flat": True},
    )
    assert created.status_code == 201


def test_failed_workbench_run_preserves_only_a_system_receipt(workbench, db, monkeypatch):
    case, client = workbench
    secret = "private-provider-failure-7c14"
    use_script(monkeypatch, [RuntimeError(secret)])
    root = f"/api/cases/{case.id}"
    response = client.post(root + "/workbench/runs", json={"message": "Diagnose no output."})
    assert response.status_code == 202, response.text
    detail = client.get(f"{root}/workbench/runs/{response.json()['task_id']}")
    assert detail.status_code == 200, detail.text
    run = detail.json()
    assert run["status"] == run["result"]["status"] == "failed"
    assert run["result_origin"] == "system_receipt"
    assert not run["result"]["evidence_tool_call_ids"]
    assert secret not in detail.text

    rows = db.query(GeneratedContent).filter_by(case_id=case.id).all()
    assert [item.id for item in rows] == [run["final_content_id"]]
    assert rows[0].content["result_origin"] == "system_receipt"
    assert secret not in str(rows[0].content)

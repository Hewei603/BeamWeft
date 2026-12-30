def _admin_headers():
    return {"x-user-role": "admin", "x-user-id": "99", "x-user-email": "admin@example.com"}


def _user_headers(user_id: int):
    return {"x-user-role": "user", "x-user-id": str(user_id), "x-user-email": f"user{user_id}@example.com"}


def _create_user(client, user_id_hint: int):
    response = client.post(
        "/api/collaboration/users",
        headers=_admin_headers(),
        json={
            "email": f"user{user_id_hint}@example.com",
            "display_name": f"User {user_id_hint}",
            "role": "user",
        },
    )
    assert response.status_code == 201
    return response.json()["id"]


def _create_project_case(client):
    owner_id = _create_user(client, 1)
    outsider_id = _create_user(client, 2)
    project = client.post(
        "/api/collaboration/projects",
        headers=_admin_headers(),
        json={"name": "Restricted project", "visibility": "private"},
    )
    assert project.status_code == 201
    project_id = project.json()["id"]
    member = client.post(
        f"/api/collaboration/projects/{project_id}/members",
        headers=_admin_headers(),
        json={"user_id": owner_id, "role": "viewer"},
    )
    assert member.status_code == 201
    case = client.post(
        "/api/cases",
        headers=_admin_headers(),
        json={
            "project_id": project_id,
            "owner_id": owner_id,
            "title": "Restricted no output cavity",
            "description": "Contains SECRET-ACL-TOKEN for retrieval isolation.",
            "cavity_type": "linear",
            "goal": "Recover output.",
            "visibility": "project",
            "parameters": {"token": "SECRET-ACL-TOKEN"},
            "symptoms": ["no output"],
        },
    )
    assert case.status_code == 201
    return case.json()["id"], owner_id, outsider_id


def test_case_view_requires_acl(client):
    case_id, owner_id, outsider_id = _create_project_case(client)

    allowed = client.get(f"/api/cases/{case_id}", headers=_user_headers(owner_id))
    assert allowed.status_code == 200

    forbidden = client.get(f"/api/cases/{case_id}", headers=_user_headers(outsider_id))
    assert forbidden.status_code == 403
    for uid, expected in [(owner_id, [case_id]), (outsider_id, [])]:
        page = client.get("/api/cases/library", headers=_user_headers(uid)).json()
        assert [case["id"] for case in page["items"]] == expected


def test_an_upload_started_by_another_editor_is_not_resumed_with_current_identity(client):
    case_id, owner, _ = _create_project_case(client)
    url = f"/api/cases/{case_id}"
    owner_scope = client.get(url, headers=_user_headers(owner)).json()["draft_scope"]
    admin_scope = client.get(url, headers=_admin_headers()).json()["draft_scope"]
    assert owner_scope != admin_scope
    for scope, expected in ((owner_scope, 409), (admin_scope, 201)):
        response = client.post(url + "/attachments", headers=_admin_headers(),
                               data={"expected_scope": scope}, files={"file": ("scan.txt", b"12 mV")})
        assert response.status_code == expected, response.text
    assert len(client.get(url + "/attachments", headers=_admin_headers()).json()) == 1


def test_knowledge_search_does_not_leak_inaccessible_case_chunks(client):
    case_id, owner_id, outsider_id = _create_project_case(client)

    owner_search = client.post(
        "/api/knowledge/search",
        headers=_user_headers(owner_id),
        json={"query": "SECRET-ACL-TOKEN", "top_k": 5},
    )
    assert owner_search.status_code == 200
    assert any(result["source_type"] == "case" for result in owner_search.json()["results"])

    outsider_search = client.post(
        "/api/knowledge/search",
        headers=_user_headers(outsider_id),
        json={"query": "SECRET-ACL-TOKEN", "top_k": 5},
    )
    assert outsider_search.status_code == 200
    assert all("SECRET-ACL-TOKEN" not in result["snippet"] for result in outsider_search.json()["results"])

    explicit_forbidden = client.post(
        "/api/knowledge/search",
        headers=_user_headers(outsider_id),
        json={"query": "SECRET-ACL-TOKEN", "case_id": case_id, "top_k": 5},
    )
    assert explicit_forbidden.status_code == 403


def test_workbench_run_requires_case_edit_access(client, db, monkeypatch):
    from sqlalchemy.orm import sessionmaker
    from app.agent import service

    monkeypatch.setattr(service, "SessionLocal", sessionmaker(bind=db.get_bind(), expire_on_commit=False))
    case_id, owner_id, outsider_id = _create_project_case(client)
    runs = f"/api/cases/{case_id}/workbench/runs"
    payload = {"message": "Create a troubleshooting plan."}
    assert client.post(runs, headers=_user_headers(outsider_id), json=payload).status_code == 403

    owner_run = client.post(runs, headers=_user_headers(owner_id), json=payload)
    assert owner_run.status_code == 202, owner_run.text
    detail = f"{runs}/{owner_run.json()['task_id']}"
    assert client.get(detail, headers=_user_headers(owner_id)).status_code == 200
    assert client.get(detail, headers=_user_headers(outsider_id)).status_code == 403
    assert client.post(detail + "/stop", headers=_user_headers(outsider_id)).status_code == 403


def test_case_modules_follow_case_acl(client):
    case_id, owner_id, outsider_id = _create_project_case(client)

    created = client.post(
        f"/api/cases/{case_id}/modules",
        headers=_user_headers(owner_id),
        json={"module_type": "components", "title": "Restricted components"},
    )
    assert created.status_code == 201
    module_id = created.json()["id"]

    forbidden_list = client.get(f"/api/cases/{case_id}/modules", headers=_user_headers(outsider_id))
    assert forbidden_list.status_code == 403

    forbidden_run = client.post(
        f"/api/cases/modules/{module_id}/run",
        headers=_user_headers(outsider_id),
        json={"config_json": {}},
    )
    assert forbidden_run.status_code == 403

    allowed_run = client.post(
        f"/api/cases/modules/{module_id}/run",
        headers=_user_headers(owner_id),
        json={"config_json": {}},
    )
    assert allowed_run.status_code == 200

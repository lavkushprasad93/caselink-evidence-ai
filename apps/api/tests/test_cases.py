import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth.tokens import get_key_resolver
from app.db import get_db
from app.main import app
from tests.helpers import PRIVATE, auth, make_token


@pytest.fixture()
def env(conn) -> Iterator[dict[str, Any]]:
    if conn.execute(text("SELECT to_regclass('public.pipeline_stage')")).scalar() is None:
        pytest.skip("Run `alembic upgrade head` first (migration 0005)")

    def _db() -> Iterator[Session]:
        yield Session(bind=conn)

    app.dependency_overrides[get_key_resolver] = lambda: (lambda _t: PRIVATE.public_key())
    app.dependency_overrides[get_db] = _db
    yield {"client": TestClient(app), "conn": conn}
    app.dependency_overrides.clear()


def as_user(sub: str, *roles: str) -> dict[str, str]:
    return auth(make_token(list(roles) or ["investigator"], sub=sub))


def create(env, title="Online fraud ring", sub="alice", *roles):
    return env["client"].post("/cases", json={"title": title}, headers=as_user(sub, *roles))


def add_document(env, case_id, name="fir.pdf", sha="a" * 64, uploader="alice") -> uuid.UUID:
    return (
        env["conn"]
        .execute(
            text(
                "INSERT INTO document (case_id, sha256, storage_uri, uploaded_by, original_filename, size_bytes, content_type) "
                "VALUES (:c, :s, :u, :by, :n, 1234, 'application/pdf') RETURNING id"
            ),
            {
                "c": case_id,
                "s": sha,
                "u": f"s3://originals/{case_id}/{sha}/{name}",
                "by": uploader,
                "n": name,
            },
        )
        .scalar()
    )


# ---- creating and listing ---------------------------------------------------


def test_create_case_makes_the_creator_a_member(env):
    r = create(env, "  Spaced title  ")
    assert r.status_code == 201
    body = r.json()
    assert (
        body["title"] == "Spaced title"
        and body["my_role"] == "investigator"
        and body["document_count"] == 0
    )
    member = (
        env["conn"]
        .execute(
            text("SELECT user_id, role FROM case_member WHERE case_id = :c"), {"c": body["id"]}
        )
        .one()
    )
    assert (member.user_id, member.role) == ("alice", "investigator")


def test_supervisor_only_user_becomes_a_supervisor_member(env):
    assert create(env, "x", "sam", "supervisor").json()["my_role"] == "supervisor"


@pytest.mark.parametrize("title", ["", "   ", "x" * 201])
def test_bad_titles_are_rejected(env, title):
    assert create(env, title).status_code == 422


@pytest.mark.parametrize("roles", [["auditor"], ["admin"]])
def test_roles_without_case_access_cannot_create_or_list(env, roles):
    assert create(env, "t", "u", *roles).status_code == 403
    assert env["client"].get("/cases", headers=as_user("u", *roles)).status_code == 403


def test_listing_shows_only_my_cases_newest_first_with_counts(env):
    first = create(env, "First").json()
    second = create(env, "Second").json()
    create(env, "Bob's case", "bob")
    add_document(env, first["id"])
    add_document(env, first["id"], sha="b" * 64)

    rows = env["client"].get("/cases", headers=as_user("alice")).json()
    assert [r["title"] for r in rows][:2] in (["Second", "First"], ["First", "Second"])
    assert "Bob's case" not in {r["title"] for r in rows}
    by_title = {r["title"]: r for r in rows}
    assert by_title["First"]["document_count"] == 2 and by_title["Second"]["document_count"] == 0
    assert by_title["First"]["id"] == first["id"] and by_title["Second"]["id"] == second["id"]


def test_creating_a_case_is_written_to_the_audit_log(env):
    start = env["conn"].execute(text("SELECT coalesce(max(id), 0) FROM audit_log")).scalar()
    case = create(env).json()
    actions = (
        env["conn"]
        .execute(
            text("SELECT action, resource FROM audit_log WHERE id > :s ORDER BY id"), {"s": start}
        )
        .all()
    )
    assert ("CASE_CREATE", f"case:{case['id']}") in [tuple(a) for a in actions]
    assert ("API_POST", "/cases") in [tuple(a) for a in actions]


def test_no_token_is_401(env):
    assert env["client"].get("/cases").status_code == 401
    assert env["client"].post("/cases", json={"title": "x"}).status_code == 401


# ---- one case ---------------------------------------------------------------


def test_member_can_read_the_case_and_others_get_404(env):
    case = create(env).json()
    ok = env["client"].get(f"/cases/{case['id']}", headers=as_user("alice"))
    assert ok.status_code == 200 and ok.json()["title"] == "Online fraud ring"
    assert env["client"].get(f"/cases/{case['id']}", headers=as_user("mallory")).status_code == 404
    assert env["client"].get(f"/cases/{uuid.uuid4()}", headers=as_user("alice")).status_code == 404
    assert env["client"].get("/cases/not-a-uuid", headers=as_user("alice")).status_code == 422


# ---- documents --------------------------------------------------------------


def test_document_list_is_scoped_to_the_case_and_its_members(env):
    mine, theirs = create(env).json(), create(env, "Other", "bob").json()
    doc = add_document(env, mine["id"], "mine.pdf")
    add_document(env, theirs["id"], "theirs.pdf", uploader="bob")

    rows = env["client"].get(f"/cases/{mine['id']}/documents", headers=as_user("alice")).json()
    assert [r["original_filename"] for r in rows] == ["mine.pdf"] and rows[0]["id"] == str(doc)
    assert rows[0]["sha256"] == "a" * 64 and rows[0]["size_bytes"] == 1234
    assert (
        env["client"].get(f"/cases/{theirs['id']}/documents", headers=as_user("alice")).status_code
        == 404
    )


def test_document_page_has_intake_done_and_pipeline_queued_by_default(env):
    case = create(env).json()
    doc = add_document(env, case["id"])
    r = env["client"].get(f"/cases/{case['id']}/documents/{doc}", headers=as_user("alice"))
    assert r.status_code == 200
    body = r.json()
    status = {s["stage"]: s["status"] for s in body["stages"]}
    assert status == {
        "upload": "done", "malware_scan": "done", "hash_and_store": "done",
        "pages": "queued", "ocr": "queued", "normalize": "queued", "segment": "queued", "identifiers": "queued",
    }  # fmt: skip
    assert body["storage_uri"].startswith("s3://originals/") and body["sha256"] == "a" * 64


def test_recorded_worker_progress_is_reported(env):
    case = create(env).json()
    doc = add_document(env, case["id"])
    for stage, st, detail in [
        ("pages", "done", None),
        ("ocr", "failed", "engine crashed"),
        ("normalize", "running", None),
    ]:
        env["conn"].execute(
            text(
                "INSERT INTO pipeline_stage (document_id, stage, status, detail) VALUES (:d, :s, :st, :de)"
            ),
            {"d": doc, "s": stage, "st": st, "de": detail},
        )
    body = (
        env["client"].get(f"/cases/{case['id']}/documents/{doc}", headers=as_user("alice")).json()
    )
    stages = {s["stage"]: s for s in body["stages"]}
    assert stages["pages"]["status"] == "done" and stages["ocr"]["status"] == "failed"
    assert (
        stages["ocr"]["detail"] == "engine crashed" and stages["normalize"]["status"] == "running"
    )
    assert stages["segment"]["status"] == "queued"


def test_invalid_stage_status_is_refused_by_the_database(env):
    case = create(env).json()
    doc = add_document(env, case["id"])
    bad_insert = text(
        "INSERT INTO pipeline_stage (document_id, stage, status) VALUES (:d, 'ocr', 'banana')"
    )
    with pytest.raises(IntegrityError), env["conn"].begin_nested():
        env["conn"].execute(bad_insert, {"d": doc})


def test_a_document_cannot_be_read_through_another_case(env):
    mine, theirs = create(env).json(), create(env, "Mine too").json()
    doc = add_document(env, theirs["id"])
    r = env["client"].get(f"/cases/{mine['id']}/documents/{doc}", headers=as_user("alice"))
    assert r.status_code == 404  # right user, wrong case


def test_non_member_cannot_read_a_document(env):
    case = create(env).json()
    doc = add_document(env, case["id"])
    assert (
        env["client"]
        .get(f"/cases/{case['id']}/documents/{doc}", headers=as_user("mallory"))
        .status_code
        == 404
    )


def test_document_page_includes_its_provenance(env):
    case = create(env).json()
    doc = add_document(env, case["id"])
    env["conn"].execute(
        text(
            "INSERT INTO provenance_event (object_type, object_id, action, actor, tool, tool_version, input_hash, output_hash) "
            "VALUES ('document', :d, 'UPLOAD', 'alice', 'api', '0.1.0', :h, :h)"
        ),
        {"d": doc, "h": "a" * 64},
    )
    body = (
        env["client"].get(f"/cases/{case['id']}/documents/{doc}", headers=as_user("alice")).json()
    )
    assert [p["action"] for p in body["provenance"]] == ["UPLOAD"] and body["provenance"][0][
        "actor"
    ] == "alice"

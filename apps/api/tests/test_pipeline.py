"""The pages stage and the worker, against PostgreSQL with in-memory storage."""

import hashlib
import io
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any, BinaryIO

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from app.auth.tokens import get_key_resolver
from app.config import settings
from app.db import get_db
from app.main import app
from app.pipeline import worker
from app.pipeline.stages import lock_key, run_pages
from app.pipeline.worker import run_document
from app.storage import StorageUnavailable
from tests.helpers import PRIVATE, auth, make_token

FIX = Path(__file__).parent / "fixtures"


class MemStore:
    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}
        self.puts: list[str] = []

    def put(self, key: str, stream: BinaryIO, size: int, content_type: str) -> str:
        data = stream.read()
        assert len(data) == size
        self.objects[key] = data
        self.puts.append(key)
        return f"s3://derived/{key}"

    def get(self, key: str) -> bytes:
        try:
            return self.objects[key]
        except KeyError:
            raise StorageUnavailable(f"missing {key}") from None


@pytest.fixture()
def env(conn) -> Iterator[dict[str, Any]]:
    if conn.execute(text("SELECT to_regclass('public.pipeline_stage')")).scalar() is None:
        pytest.skip("Run `alembic upgrade head` first")
    if (
        conn.execute(
            text(
                "SELECT 1 FROM information_schema.columns WHERE table_name='page' AND column_name='source'"
            )
        ).first()
        is None
    ):
        pytest.skip("Run `alembic upgrade head` first (migration 0006)")
    # create_savepoint: a rollback inside the code under test must not wipe this test's setup rows
    db = Session(bind=conn, join_transaction_mode="create_savepoint")
    yield {"db": db, "conn": conn, "originals": MemStore(), "derived": MemStore()}
    db.close()


def add_document(
    env, data: bytes, name="fir.pdf", content_type="application/pdf"
) -> dict[str, Any]:
    conn = env["conn"]
    case_id = conn.execute(
        text("INSERT INTO investigation_case (title, created_by) VALUES ('t', 't') RETURNING id")
    ).scalar()
    sha = hashlib.sha256(data).hexdigest()
    key = f"{case_id}/{sha}/{name}"
    env["originals"].objects[key] = data
    doc_id = conn.execute(
        text(
            "INSERT INTO document (case_id, sha256, storage_uri, uploaded_by, original_filename, size_bytes, content_type) "
            "VALUES (:c, :s, :u, 'alice', :n, :z, :t) RETURNING id"
        ),
        {
            "c": case_id,
            "s": sha,
            "u": f"s3://originals/{key}",
            "n": name,
            "z": len(data),
            "t": content_type,
        },
    ).scalar()
    return {"id": doc_id, "case_id": case_id, "sha": sha, "key": key}


def rows(env, sql, **params):
    return env["conn"].execute(text(sql), params).all()


def run(env, doc):
    return run_document(doc["id"], db=env["db"], originals=env["originals"], derived=env["derived"])


def stage(env, doc, name="pages"):
    return rows(
        env,
        "SELECT status, detail FROM pipeline_stage WHERE document_id = :d AND stage = :s",
        d=doc["id"],
        s=name,
    )[0]


# ---- the happy path -----------------------------------------------------------


def test_digital_pdf_is_split_stored_and_recorded(env):
    doc = add_document(env, (FIX / "digital_en.pdf").read_bytes())
    assert run(env, doc) == {"pages": "done"}

    [page] = rows(env, "SELECT * FROM page WHERE document_id = :d", d=doc["id"])
    assert (page.page_no, page.source, page.dpi) == (1, "text_layer", 300)
    assert page.text_chars > 1000 and page.text_flags == {} and abs(page.width_px - 2480) <= 2

    image_key = f"{doc['case_id']}/{doc['sha']}/pages/page-001.png"
    png = env["derived"].objects[image_key]
    assert png.startswith(b"\x89PNG") and hashlib.sha256(png).hexdigest() == page.image_sha256
    assert page.image_uri == f"s3://derived/{image_key}"

    prov = rows(
        env,
        "SELECT * FROM provenance_event WHERE object_type = 'page' AND object_id = :p",
        p=page.id,
    )
    assert [(p.action, p.actor, p.input_hash, p.output_hash) for p in prov] == [
        ("RENDER_PAGE_IMAGE", "worker", doc["sha"], page.image_sha256)
    ]

    status, detail = stage(env, doc)
    assert status == "done" and detail == "1 page: 1 with embedded text"


def test_scanned_pdf_pages_are_marked_for_ocr(env):
    doc = add_document(env, (FIX / "scanned_en_2pages.pdf").read_bytes())
    run(env, doc)
    assert [(p.page_no, p.source, p.text_chars) for p in rows(env, "SELECT * FROM page WHERE document_id = :d ORDER BY page_no", d=doc["id"])] == [
        (1, "scanned", 0), (2, "scanned", 0),
    ]  # fmt: skip
    assert stage(env, doc).detail == "2 pages: 2 to be read with OCR"


def test_broken_hindi_text_layer_is_recorded_with_its_flags(env):
    doc = add_document(env, (FIX / "digital_hi_broken_layer.pdf").read_bytes())
    run(env, doc)
    first = rows(env, "SELECT * FROM page WHERE document_id = :d AND page_no = 1", d=doc["id"])[0]
    assert first.source == "text_layer_suspect" and first.text_flags["unmapped_glyphs"] > 20
    assert "damaged embedded text" in stage(env, doc).detail


def test_image_upload_becomes_an_image_page(env):
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (800, 600), "white").save(buf, "PNG", dpi=(150, 150))
    doc = add_document(env, buf.getvalue(), "scan.png", "image/png")
    run(env, doc)
    [page] = rows(env, "SELECT * FROM page WHERE document_id = :d", d=doc["id"])
    assert (page.source, page.width_px, page.height_px, page.dpi) == ("image", 800, 600, 150)


# ---- running twice ------------------------------------------------------------


def test_running_twice_changes_nothing(env):
    doc = add_document(env, (FIX / "scanned_en_2pages.pdf").read_bytes())
    run(env, doc)
    puts_after_first = len(env["derived"].puts)
    first = rows(
        env,
        "SELECT id, image_sha256 FROM page WHERE document_id = :d ORDER BY page_no",
        d=doc["id"],
    )

    assert run(env, doc) == {"pages": "done"}
    assert len(env["derived"].puts) == puts_after_first  # no image was stored again
    assert (
        rows(
            env,
            "SELECT id, image_sha256 FROM page WHERE document_id = :d ORDER BY page_no",
            d=doc["id"],
        )
        == first
    )
    assert (
        rows(
            env,
            "SELECT count(*) FROM provenance_event WHERE object_type = 'page' AND input_hash = :h",
            h=doc["sha"],
        )[0][0]
        == 2
    )
    assert (
        rows(
            env,
            "SELECT count(*) FROM pipeline_stage WHERE document_id = :d AND stage = 'pages'",
            d=doc["id"],
        )[0][0]
        == 1
    )


def test_a_changed_page_image_is_stored_again_and_gets_a_new_provenance_event(env):
    doc = add_document(env, (FIX / "digital_en.pdf").read_bytes())
    run(env, doc)
    env["conn"].execute(
        text("UPDATE page SET image_sha256 = repeat('0', 64) WHERE document_id = :d"),
        {"d": doc["id"]},
    )
    run(env, doc)
    assert len(env["derived"].puts) == 2
    assert rows(env, "SELECT count(*) FROM provenance_event WHERE object_type = 'page'")[0][0] >= 2


# ---- when things go wrong -----------------------------------------------------


def test_a_tampered_original_is_not_processed(env):
    doc = add_document(env, (FIX / "digital_en.pdf").read_bytes())
    env["originals"].objects[doc["key"]] += b"\n% tampered"
    assert run(env, doc) == {"pages": "failed"}
    assert "no longer matches its recorded SHA-256" in stage(env, doc).detail
    assert (
        rows(env, "SELECT 1 FROM page WHERE document_id = :d", d=doc["id"]) == []
        and env["derived"].objects == {}
    )


def test_a_corrupt_pdf_fails_the_stage_with_a_clear_message(env):
    doc = add_document(env, b"%PDF-1.7 this is not really a pdf")
    assert run(env, doc) == {"pages": "failed"}
    assert "could not be read" in stage(env, doc).detail


def test_failure_after_some_pages_leaves_no_half_finished_rows(env, monkeypatch):
    doc = add_document(env, (FIX / "scanned_en_2pages.pdf").read_bytes())
    real_put = env["derived"].put
    calls = []

    def flaky(key, stream, size, ctype):
        calls.append(key)
        if len(calls) == 2:
            raise StorageUnavailable("disk full")
        return real_put(key, stream, size, ctype)

    env["derived"].put = flaky
    assert run(env, doc) == {"pages": "failed"}
    assert "storage was unavailable" in stage(env, doc).detail
    assert rows(env, "SELECT 1 FROM page WHERE document_id = :d", d=doc["id"]) == []
    env["derived"].put = real_put
    assert run(env, doc) == {"pages": "done"}  # a retry then completes normally
    assert len(rows(env, "SELECT 1 FROM page WHERE document_id = :d", d=doc["id"])) == 2


def test_unexpected_errors_are_recorded_without_leaking_internals(env):
    doc = add_document(env, (FIX / "digital_en.pdf").read_bytes())

    class Exploding(MemStore):
        def get(self, key):
            raise RuntimeError("secret internal path /srv/keys/minio.pem")

    outcome = run_document(doc["id"], db=env["db"], originals=Exploding(), derived=env["derived"])
    assert outcome == {"pages": "failed"}
    detail = stage(env, doc).detail
    assert "unexpected error" in detail and "secret" not in detail and "minio.pem" not in detail


def test_a_job_for_a_missing_document_is_ignored_not_crashed(env):
    ghost = {"id": uuid.uuid4()}
    assert run(env, ghost) == {"error": "document not found"}
    assert rows(env, "SELECT 1 FROM pipeline_stage WHERE document_id = :d", d=ghost["id"]) == []


def test_a_document_another_worker_is_handling_is_skipped(env):
    doc = add_document(env, (FIX / "digital_en.pdf").read_bytes())
    engine = create_engine(settings.database_url)
    other = engine.connect()
    try:
        other.execute(text("SELECT pg_advisory_lock(:k)"), {"k": lock_key(doc["id"])})
        assert run_pages(env["db"], env["originals"], env["derived"], doc["id"]) is None
        assert rows(env, "SELECT 1 FROM page WHERE document_id = :d", d=doc["id"]) == []
        assert run(env, doc) == {"pages": "busy"}
    finally:
        other.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": lock_key(doc["id"])})
        other.close()
        engine.dispose()
    assert run(env, doc) == {"pages": "done"}


# ---- the Celery task ----------------------------------------------------------


def test_the_celery_task_runs_the_pipeline(env, monkeypatch):
    doc = add_document(env, (FIX / "digital_en.pdf").read_bytes())
    monkeypatch.setattr(worker, "get_store", lambda: env["originals"])
    monkeypatch.setattr(worker, "get_derived_store", lambda: env["derived"])
    monkeypatch.setattr(worker, "SessionLocal", lambda: env["db"])
    assert worker.process_document.name == "pipeline.process_document"
    result = worker.process_document.apply(args=[str(doc["id"])])
    assert result.get() == {"pages": "done"}


def test_legacy_task_name_routes_to_the_page_pipeline(monkeypatch):
    document_id = uuid.uuid4()
    monkeypatch.setattr(worker, "run_document", lambda _document_id: {"pages": "done"})

    assert worker.process_legacy_document.name == "app.jobs.process_document"
    result = worker.process_legacy_document.apply(args=[str(document_id)])
    assert result.get() == {"pages": "done"}


# ---- what the API shows -------------------------------------------------------


def test_the_document_page_shows_real_progress_and_pages(env):
    conn = env["conn"]

    def _db() -> Iterator[Session]:
        yield Session(bind=conn)

    app.dependency_overrides[get_key_resolver] = lambda: (lambda _t: PRIVATE.public_key())
    app.dependency_overrides[get_db] = _db
    try:
        doc = add_document(env, (FIX / "digital_hi_broken_layer.pdf").read_bytes())
        conn.execute(
            text(
                "INSERT INTO case_member (case_id, user_id, role) VALUES (:c, 'alice', 'investigator')"
            ),
            {"c": doc["case_id"]},
        )
        before = (
            TestClient(app)
            .get(
                f"/cases/{doc['case_id']}/documents/{doc['id']}",
                headers=auth(make_token(["investigator"], sub="alice")),
            )
            .json()
        )
        assert (
            before["pages"] == []
            and {s["stage"]: s["status"] for s in before["stages"]}["pages"] == "queued"
        )

        run(env, doc)
        after = (
            TestClient(app)
            .get(
                f"/cases/{doc['case_id']}/documents/{doc['id']}",
                headers=auth(make_token(["investigator"], sub="alice")),
            )
            .json()
        )
        by_stage = {s["stage"]: s for s in after["stages"]}
        assert (
            by_stage["pages"]["status"] == "done"
            and "damaged embedded text" in by_stage["pages"]["detail"]
        )
        assert [p["page_no"] for p in after["pages"]] == [1, 2]
        assert (
            after["pages"][0]["source"] == "text_layer_suspect"
            and after["pages"][0]["text_flags"]["unmapped_glyphs"] > 20
        )
        assert "image_uri" not in after["pages"][0]  # internal storage paths are not exposed
        assert by_stage["ocr"]["status"] == "queued"  # later stages are still waiting
    finally:
        app.dependency_overrides.clear()

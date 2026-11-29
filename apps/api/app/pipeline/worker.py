"""The background worker.

Run it from apps/api with:
    celery -A app.pipeline.worker:celery_app worker --loglevel=info
On Windows add:  --pool=solo
"""

import logging
import uuid
from collections.abc import Callable

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.db import SessionLocal
from app.jobs import celery_app
from app.pipeline.pages import PageError
from app.pipeline.stages import StageError, run_pages, set_stage
from app.storage import ObjectStore, StorageUnavailable, get_derived_store, get_store

log = logging.getLogger(__name__)

celery_app.conf.worker_prefetch_multiplier = 1  # one job at a time per worker process
celery_app.conf.task_soft_time_limit = 540
celery_app.conf.task_time_limit = 600

StageFn = Callable[[Session, ObjectStore, ObjectStore, uuid.UUID], str | None]

# Later steps add OCR, language, sections and identifiers here, in order.
STAGES: list[tuple[str, StageFn]] = [("pages", run_pages)]


def run_document(
    document_id: uuid.UUID,
    *,
    db: Session | None = None,
    originals: ObjectStore | None = None,
    derived: ObjectStore | None = None,
) -> dict[str, str]:
    """Run every stage for one document, recording progress. Stops at the first failure.

    Failures are recorded on the stage (so the web app shows them) and not raised.
    """
    if db is None:
        with SessionLocal() as own:
            return run_document(document_id, db=own, originals=originals, derived=derived)

    if db.scalar(text("SELECT 1 FROM document WHERE id = :d"), {"d": document_id}) is None:
        log.warning("Ignoring a job for document %s: it does not exist", document_id)
        return {"error": "document not found"}

    originals = originals or get_store()
    derived = derived or get_derived_store()
    outcome: dict[str, str] = {}

    for name, fn in STAGES:
        set_stage(db, document_id, name, "running")
        try:
            detail = fn(db, originals, derived, document_id)
        except (PageError, StageError) as exc:
            db.rollback()
            set_stage(db, document_id, name, "failed", str(exc))
            outcome[name] = "failed"
            return outcome
        except StorageUnavailable:
            db.rollback()
            log.exception("Storage unavailable during %s for %s", name, document_id)
            set_stage(
                db,
                document_id,
                name,
                "failed",
                "File storage was unavailable. Run this step again later.",
            )
            outcome[name] = "failed"
            return outcome
        except Exception:
            db.rollback()
            log.exception("Unexpected error during %s for %s", name, document_id)
            set_stage(
                db, document_id, name, "failed", "An unexpected error occurred. See the worker log."
            )
            outcome[name] = "failed"
            return outcome

        if detail is None:  # another worker holds this document; it will record the result
            outcome[name] = "busy"
            return outcome
        set_stage(db, document_id, name, "done", detail)
        outcome[name] = "done"
    return outcome


@celery_app.task(name="pipeline.process_document", acks_late=True)
def process_document(document_id: str) -> dict[str, str]:
    return run_document(uuid.UUID(document_id))


@celery_app.task(name="app.jobs.process_document", acks_late=True)
def process_legacy_document(document_id: str) -> dict[str, str]:
    return run_document(uuid.UUID(document_id))

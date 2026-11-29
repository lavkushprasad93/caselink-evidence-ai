"""Pipeline stages. Each stage reads from the database and storage and records what it did.

Stages must be safe to run twice (the queue can deliver a job more than once), so they use fixed
storage keys, upserts, and skip work whose result has not changed.
"""

import hashlib
import io
import json
import logging
import uuid
from collections import Counter

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.pipeline.pages import split_document
from app.provenance import record_provenance
from app.storage import ObjectStore

log = logging.getLogger(__name__)

PAGES_STAGE_VERSION = "1"
OCR_SOURCES = ("scanned", "text_layer_suspect", "image")


class StageError(Exception):
    """A stage could not finish. The message is safe to show to the user."""


def lock_key(document_id: uuid.UUID) -> int:
    """A stable 64-bit number for a document, used for the advisory lock."""
    return int.from_bytes(document_id.bytes[:8], "big", signed=True)


def set_stage(
    db: Session, document_id: uuid.UUID, stage: str, status: str, detail: str | None = None
) -> None:
    """Record a stage's status. Committed immediately so the web app can show progress."""
    db.execute(
        text("""
            INSERT INTO pipeline_stage (document_id, stage, status, detail, updated_at)
            VALUES (:d, :s, :st, :de, now())
            ON CONFLICT (document_id, stage)
            DO UPDATE SET status = EXCLUDED.status, detail = EXCLUDED.detail, updated_at = now()
            """),
        {"d": document_id, "s": stage, "st": status, "de": detail},
    )
    db.commit()


def _key_from_uri(storage_uri: str) -> str:
    # s3://<bucket>/<key>
    return storage_uri.removeprefix("s3://").split("/", 1)[1]


def _summary(counts: Counter[str]) -> str:
    total = sum(counts.values())
    with_text = counts["text_layer"]
    needs_ocr = sum(counts[s] for s in OCR_SOURCES)
    parts = []
    if with_text:
        parts.append(f"{with_text} with embedded text")
    if needs_ocr:
        parts.append(f"{needs_ocr} to be read with OCR")
    summary = f"{total} {'page' if total == 1 else 'pages'}: " + ", ".join(parts)
    if counts["text_layer_suspect"]:
        summary += f" ({counts['text_layer_suspect']} with damaged embedded text)"
    return summary


def run_pages(
    db: Session, originals: ObjectStore, derived: ObjectStore, document_id: uuid.UUID
) -> str | None:
    """Split a document into page images and decide where each page's text will come from.

    Returns a summary, or None if another worker is already processing this document.
    """
    if not db.scalar(text("SELECT pg_try_advisory_xact_lock(:k)"), {"k": lock_key(document_id)}):
        return None

    doc = (
        db.execute(
            text(
                "SELECT id, case_id, sha256, storage_uri, content_type FROM document WHERE id = :d"
            ),
            {"d": document_id},
        )
        .mappings()
        .first()
    )
    if doc is None:
        raise StageError("The document does not exist.")

    data = originals.get(_key_from_uri(doc["storage_uri"]))
    if hashlib.sha256(data).hexdigest() != doc["sha256"]:
        # Never process a file that no longer matches the fingerprint taken at upload.
        raise StageError(
            "The stored original no longer matches its recorded SHA-256, so it was not processed."
        )

    counts: Counter[str] = Counter()
    for page in split_document(data, doc["content_type"]):
        image_key = f"{doc['case_id']}/{doc['sha256']}/pages/page-{page.page_no:03d}.png"
        image_sha = hashlib.sha256(page.png).hexdigest()
        existing = db.execute(
            text(
                "SELECT image_uri, image_sha256 FROM page WHERE document_id = :d AND page_no = :n"
            ),
            {"d": document_id, "n": page.page_no},
        ).first()

        if existing is not None and existing.image_sha256 == image_sha:
            image_uri, changed = (
                existing.image_uri,
                False,
            )  # same image as last time: nothing to store
        else:
            image_uri = derived.put(image_key, io.BytesIO(page.png), len(page.png), "image/png")
            changed = True

        page_id = db.scalar(
            text(
                """
                INSERT INTO page (document_id, page_no, image_uri, source, width_px, height_px, dpi,
                                  text_chars, text_flags, image_sha256)
                VALUES (:d, :n, :uri, :src, :w, :h, :dpi, :chars, CAST(:flags AS jsonb), :sha)
                ON CONFLICT (document_id, page_no) DO UPDATE SET
                  image_uri = EXCLUDED.image_uri, source = EXCLUDED.source, width_px = EXCLUDED.width_px,
                  height_px = EXCLUDED.height_px, dpi = EXCLUDED.dpi, text_chars = EXCLUDED.text_chars,
                  text_flags = EXCLUDED.text_flags, image_sha256 = EXCLUDED.image_sha256
                RETURNING id
                """
            ),
            {"d": document_id, "n": page.page_no, "uri": image_uri, "src": page.source, "w": page.width_px,
             "h": page.height_px, "dpi": page.dpi, "chars": page.text_chars, "flags": json.dumps(page.flags),
             "sha": image_sha},
        )  # fmt: skip
        if changed:  # one provenance event per new or changed image, not one per rerun
            record_provenance(
                db, "page", page_id, "RENDER_PAGE_IMAGE", "worker", page.tool, PAGES_STAGE_VERSION,
                doc["sha256"], image_sha,
            )  # fmt: skip
        counts[page.source] += 1

    db.commit()
    return _summary(counts)

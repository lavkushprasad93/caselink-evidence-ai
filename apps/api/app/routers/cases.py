"""Cases and their documents: what the web app needs to list, create and inspect them."""

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.audit import append_audit
from app.auth.deps import require_case_access, require_role
from app.db import get_db
from app.netutil import client_ip

router = APIRouter()

# Steps already finished by the time an upload succeeds (the upload route does them in one go).
INTAKE_STAGES = [
    ("upload", "Upload received"),
    ("malware_scan", "Malware scan"),
    ("hash_and_store", "SHA-256 and secure storage"),
]
# Steps done later by background workers (Phase 2). Shown as "queued" until a worker records progress.
PIPELINE_STAGES = [
    ("pages", "Split into pages"),
    ("ocr", "Text recognition (OCR)"),
    ("normalize", "Language and text clean-up"),
    ("segment", "Section detection"),
    ("identifiers", "Identifier extraction and validation"),
]


class NewCase(BaseModel):
    title: str = Field(min_length=1, max_length=200)

    @field_validator("title")
    @classmethod
    def _not_blank(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Title must not be blank")
        return v


@router.get("/cases")
def list_cases(
    user: Annotated[dict[str, Any], Depends(require_role("investigator", "supervisor"))],
    db: Annotated[Session, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
) -> list[dict[str, Any]]:
    """Only the cases this user is a member of."""
    rows = db.execute(
        text("""
            SELECT c.id, c.title, c.status, c.created_at, m.role AS my_role,
                   (SELECT count(*) FROM document d WHERE d.case_id = c.id) AS document_count
            FROM investigation_case c
            JOIN case_member m ON m.case_id = c.id
            WHERE m.user_id = :u
            ORDER BY c.created_at DESC, c.id
            LIMIT :n
            """),
        {"u": user["sub"], "n": limit},
    ).mappings()
    return [dict(r) for r in rows]


@router.post("/cases", status_code=201)
def create_case(
    body: NewCase,
    request: Request,
    user: Annotated[dict[str, Any], Depends(require_role("investigator", "supervisor"))],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    roles = set(user.get("realm_access", {}).get("roles", []))
    my_role = (
        "supervisor" if "supervisor" in roles and "investigator" not in roles else "investigator"
    )
    row = (
        db.execute(
            text(
                "INSERT INTO investigation_case (title, created_by) VALUES (:t, :u) "
                "RETURNING id, title, status, created_at"
            ),
            {"t": body.title, "u": user["sub"]},
        )
        .mappings()
        .one()
    )
    db.execute(
        text("INSERT INTO case_member (case_id, user_id, role) VALUES (:c, :u, :r)"),
        {"c": row["id"], "u": user["sub"], "r": my_role},
    )
    append_audit(db, user["sub"], "CASE_CREATE", f"case:{row['id']}", client_ip(request))
    db.commit()
    return {**row, "my_role": my_role, "document_count": 0}


@router.get("/cases/{case_id}")
def get_case(
    case_id: UUID,
    user: Annotated[dict[str, Any], Depends(require_case_access)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    row = (
        db.execute(
            text("""
                SELECT c.id, c.title, c.status, c.created_at, c.created_by, m.role AS my_role,
                       (SELECT count(*) FROM document d WHERE d.case_id = c.id) AS document_count
                FROM investigation_case c
                JOIN case_member m ON m.case_id = c.id AND m.user_id = :u
                WHERE c.id = :c
                """),
            {"c": case_id, "u": user["sub"]},
        )
        .mappings()
        .first()
    )
    if row is None:
        raise HTTPException(404, "Case not found")
    return dict(row)


@router.get("/cases/{case_id}/documents")
def list_documents(
    case_id: UUID,
    _: Annotated[dict[str, Any], Depends(require_case_access)],
    db: Annotated[Session, Depends(get_db)],
) -> list[dict[str, Any]]:
    rows = db.execute(
        text("""
            SELECT id, original_filename, sha256, size_bytes, content_type, uploaded_at, uploaded_by
            FROM document WHERE case_id = :c
            ORDER BY uploaded_at DESC, id
            """),
        {"c": case_id},
    ).mappings()
    return [dict(r) for r in rows]


@router.get("/cases/{case_id}/documents/{document_id}")
def get_document(
    case_id: UUID,
    document_id: UUID,
    _: Annotated[dict[str, Any], Depends(require_case_access)],
    db: Annotated[Session, Depends(get_db)],
) -> dict[str, Any]:
    doc = (
        db.execute(
            text("""
                SELECT id, case_id, original_filename, sha256, size_bytes, content_type,
                       storage_uri, uploaded_at, uploaded_by
                FROM document WHERE id = :d AND case_id = :c
                """),
            {"d": document_id, "c": case_id},
        )
        .mappings()
        .first()
    )
    if doc is None:
        raise HTTPException(404, "Document not found")

    recorded = {
        r["stage"]: r
        for r in db.execute(
            text(
                "SELECT stage, status, detail, updated_at FROM pipeline_stage WHERE document_id = :d"
            ),
            {"d": document_id},
        ).mappings()
    }
    stages: list[dict[str, Any]] = [
        {
            "stage": key,
            "label": label,
            "status": "done",
            "detail": None,
            "updated_at": doc["uploaded_at"],
        }
        for key, label in INTAKE_STAGES
    ]
    for key, label in PIPELINE_STAGES:
        row = recorded.get(key)
        stages.append(
            {
                "stage": key,
                "label": label,
                "status": row["status"] if row else "queued",
                "detail": row["detail"] if row else None,
                "updated_at": row["updated_at"] if row else None,
            }
        )

    provenance = db.execute(
        text("""
            SELECT action, actor, tool, tool_version, input_hash, output_hash, ts
            FROM provenance_event
            WHERE object_type = 'document' AND object_id = :d ORDER BY id
            """),
        {"d": document_id},
    ).mappings()
    pages = db.execute(
        text("""
            SELECT page_no, source, width_px, height_px, dpi, text_chars, text_flags, ocr_confidence
            FROM page WHERE document_id = :d ORDER BY page_no
            """),
        {"d": document_id},
    ).mappings()
    return {
        **doc,
        "stages": stages,
        "pages": [dict(p) for p in pages],
        "provenance": [dict(p) for p in provenance],
    }

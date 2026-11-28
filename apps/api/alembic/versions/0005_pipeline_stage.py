"""pipeline_stage: per-document processing status (queued, running, done, failed)

Revision ID: 0005
Revises: 0004
Create Date: 2026-11-21

Workers added in Phase 2 write one row per (document, stage). Until a row exists the API reports
the stage as 'queued'.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE pipeline_stage (
          document_id uuid NOT NULL REFERENCES document(id),
          stage text NOT NULL,
          status text NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
          detail text,
          updated_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (document_id, stage)
        )
        """)


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS pipeline_stage")

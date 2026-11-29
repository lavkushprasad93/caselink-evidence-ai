"""page: how each page was obtained and what it needs next

Revision ID: 0006
Revises: 0005
Create Date: 2026-11-28

source says where a page's text will come from:
  text_layer          a PDF page whose embedded text looks trustworthy
  text_layer_suspect  embedded text exists but shows signs of damage, so OCR is needed
  scanned             a PDF page with (almost) no embedded text, so OCR is needed
  image               the upload was an image file, so OCR is needed
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE page
          ADD COLUMN source text CHECK (source IN ('text_layer', 'text_layer_suspect', 'scanned', 'image')),
          ADD COLUMN width_px int,
          ADD COLUMN height_px int,
          ADD COLUMN dpi int,
          ADD COLUMN text_chars int,
          ADD COLUMN text_flags jsonb,
          ADD COLUMN image_sha256 char(64)
        """)


def downgrade() -> None:
    op.execute("""
        ALTER TABLE page
          DROP COLUMN IF EXISTS source,
          DROP COLUMN IF EXISTS width_px,
          DROP COLUMN IF EXISTS height_px,
          DROP COLUMN IF EXISTS dpi,
          DROP COLUMN IF EXISTS text_chars,
          DROP COLUMN IF EXISTS text_flags,
          DROP COLUMN IF EXISTS image_sha256
        """)

"""add processing cancellation and correction undo snapshots

Revision ID: 20261204_0027
Revises: 20261127_0026
Create Date: 2026-12-04
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261204_0027"
down_revision = "20261127_0026"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TYPE processing_status_enum ADD VALUE IF NOT EXISTS 'cancelled'")

    op.add_column(
        "ocr_correction_queue",
        sa.Column("submission_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.add_column(
        "ocr_correction_queue",
        sa.Column("undo_snapshot", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )
    op.create_index(
        "ix_ocr_correction_queue_submission_id",
        "ocr_correction_queue",
        ["submission_id"],
    )

    op.add_column(
        "extraction_field_corrections",
        sa.Column("submission_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_index(
        "ix_extraction_field_corrections_submission_id",
        "extraction_field_corrections",
        ["submission_id"],
    )

    op.add_column(
        "training_feedback_events",
        sa.Column("submission_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_index(
        "ix_training_feedback_events_submission_id",
        "training_feedback_events",
        ["submission_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_training_feedback_events_submission_id", table_name="training_feedback_events")
    op.drop_column("training_feedback_events", "submission_id")
    op.drop_index("ix_extraction_field_corrections_submission_id", table_name="extraction_field_corrections")
    op.drop_column("extraction_field_corrections", "submission_id")
    op.drop_index("ix_ocr_correction_queue_submission_id", table_name="ocr_correction_queue")
    op.drop_column("ocr_correction_queue", "undo_snapshot")
    op.drop_column("ocr_correction_queue", "submission_id")
    # PostgreSQL does not support dropping enum values in place.

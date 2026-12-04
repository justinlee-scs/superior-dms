"""add reviewed workflow status

Revision ID: 20261127_0025
Revises: 20261009_0024
Create Date: 2026-11-27
"""

from alembic import op


revision = "20261127_0025"
down_revision = "20261009_0024"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # PostgreSQL requires enum values to be added outside a transaction block.
    op.execute("COMMIT")
    op.execute("ALTER TYPE processing_status_enum ADD VALUE IF NOT EXISTS 'reviewed'")


def downgrade() -> None:
    # PostgreSQL does not support dropping an enum value in place.
    pass

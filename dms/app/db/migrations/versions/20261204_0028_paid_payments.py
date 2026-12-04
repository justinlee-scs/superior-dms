"""track paid invoices and expose recent corrections

Revision ID: 20261204_0028
Revises: 20261204_0027
Create Date: 2026-12-04
"""

from alembic import op
import sqlalchemy as sa


revision = "20261204_0028"
down_revision = "20261204_0027"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("documents", sa.Column("paid_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("documents", "paid_at")

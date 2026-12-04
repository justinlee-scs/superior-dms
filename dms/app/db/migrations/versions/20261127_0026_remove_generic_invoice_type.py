"""remove generic invoice document type

Revision ID: 20261127_0026
Revises: 20261127_0025
Create Date: 2026-11-27
"""

from alembic import op
import sqlalchemy as sa


revision = "20261127_0026"
down_revision = "20261127_0025"
branch_labels = None
depends_on = None


def upgrade() -> None:
    conn = op.get_bind()

    # Generic invoice records have no reliable direction. Clear their type so
    # they can be explicitly assigned incoming_invoice or outgoing_invoice.
    conn.execute(sa.text("""
        UPDATE documents
        SET document_type_tag_id = NULL
        WHERE document_type_tag_id IN (
            SELECT id FROM tag_catalog
            WHERE kind = 'document_type' AND lower(name) = 'invoice'
        )
    """))
    for table in ("documents", "document_versions"):
        json_column = "data" if table == "documents" else "extraction"
        conn.execute(sa.text(f"""
            UPDATE {table}
            SET {json_column} = jsonb_set({json_column}, '{{document_type}}', 'null'::jsonb, true)
            WHERE lower({json_column}->>'document_type') = 'invoice'
        """))
    conn.execute(sa.text("""
        UPDATE document_versions
        SET extraction_raw = jsonb_set(extraction_raw, '{document_type}', 'null'::jsonb, true)
        WHERE lower(extraction_raw->>'document_type') = 'invoice'
    """))
    conn.execute(sa.text("""
        DELETE FROM tag_catalog
        WHERE kind = 'document_type' AND lower(name) = 'invoice'
    """))


def downgrade() -> None:
    # Restoring the generic type would violate the incoming/outgoing-only
    # invoice taxonomy and the former assignments cannot be reconstructed.
    pass

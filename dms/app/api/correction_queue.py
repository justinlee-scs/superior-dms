"""
app/api/correction_queue.py

FastAPI router for the DocTR correction queue - field-value form only,
no bounding-box UI (decided: correction UI is a simple field-value form).

"""
from __future__ import annotations

import logging
import json
import os
import copy
import io
import mimetypes
from datetime import date, datetime, timezone
from typing import Any, Literal, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.db.models.document_versions import DocumentVersion
from app.db.models.ocr_correction import CorrectionStatus, OCRCorrectionQueue, OCRWordBox, ExtractionFieldCorrection
from app.db.models.documents import Document
from app.db.models.enums import ProcessingStatus
from app.db.models.tag_catalog import TagCatalog
from app.db.models.training_feedback_event import TrainingFeedbackEvent
from app.db.models.user import User
from app.auth.deps import get_current_user  # adjust if the real dependency lives elsewhere
from app.services.extraction.field_confidence import compute_field_confidences
from app.services.extraction.classify import classify_document
from app.services.training_feedback import capture_feedback_event
from app.services.extraction.due_dates import parse_date_value
from app.services.extraction.field_extractor import normalize_extracted_fields
from app.services.extraction.tags import normalize_tag
from app.services.extraction.money import normalize_monetary_fields
from app.services.rbac.permission_checker import require_permission
from app.services.rbac.policy import Permissions
from app.db.repositories.documents import load_document_version_bytes
from app.api.documents import OFFICE_EXTENSIONS, _office_preview_response

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/correction-queue", tags=["correction-queue"])

# Same threshold doctr_engine.py flags on - a field is "low confidence"
# if its matched word confidence falls below this, or if no word could
# be matched to it at all (treated as needing review, not assumed fine).
FIELD_CONFIDENCE_THRESHOLD = float(os.getenv("OCR_CONFIDENCE_THRESHOLD", "0.70"))
INVOICE_FIELD_ORDER = (
    "document_type",
    "bill_to",
    "vendor",
    "account_number",
    "invoice_number",
    "document_date",
    "due_date",
    "gst_number",
    "grand_total",
)


def _ordered_fields(fields: dict[str, Any]) -> dict[str, Any]:
    order = {name: index for index, name in enumerate(INVOICE_FIELD_ORDER)}
    return dict(sorted(fields.items(), key=lambda item: order.get(item[0], len(order))))


def _canonical_type_value(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    value = value.strip()
    # A bare "invoice" does not indicate whether it is incoming or outgoing.
    # Keep that ambiguity unresolved; never silently classify it as incoming.
    if value.lower() == "invoice":
        return None
    return value


def _canonical_document_type(document: Document | None) -> str | None:
    if document is None:
        return None
    value = document.document_type or normalize_extracted_fields(document.data).get("document_type")
    return _canonical_type_value(value)


def _resolved_document_type(document: Document | None, fields: dict[str, Any], text: str | None) -> str | None:
    """Return a valid saved/guessed type, resolving generic invoice direction from its parties."""
    explicit = _canonical_document_type(document) or _canonical_type_value(fields.get("document_type"))
    if explicit:
        return explicit
    guess = classify_document(text or "", extracted_fields=fields)
    if getattr(guess, "value", guess) in {"incoming_invoice", "outgoing_invoice"}:
        return str(getattr(guess, "value", guess))
    return None


def _field_confidence_details(
    fields: dict[str, Any],
    word_boxes: list[dict[str, Any]],
    ocr_meta: dict[str, Any] | None,
) -> dict[str, tuple[float | None, str]]:
    scores = compute_field_confidences(fields, word_boxes)
    if word_boxes:
        return {
            name: (score, "word" if score is not None else "unknown")
            for name, score in scores.items()
        }

    # Older queue rows did not persist OCR words for clean documents. Use
    # their document-level OCR score as an explicitly marked fallback until
    # the document is reprocessed and field-level evidence is available.
    average = (ocr_meta or {}).get("confidence_average")
    try:
        average_score = float(average) if average is not None else None
    except (TypeError, ValueError):
        average_score = None
    if average_score is not None and not 0 <= average_score <= 1:
        average_score = None
    return {
        name: (average_score, "document" if average_score is not None else "unknown")
        for name in fields
    }


# --------------------------------------------------------------------------
# Schemas
# --------------------------------------------------------------------------

class QueueItemOut(BaseModel):
    id: str
    document_version_id: str
    status: str
    created_at: datetime
    low_confidence_field_count: int
    total_field_count: int
    filename: str
    document_type: Optional[str]

    class Config:
        from_attributes = True


class FieldOut(BaseModel):
    field_name: str
    value: Any
    confidence: Optional[float]  # None = no matching word found, treat as needs-review
    confidence_source: str
    low_confidence: bool


class DocumentDetailOut(BaseModel):
    document_version_id: str
    status: str
    fields: list[FieldOut]
    document_types: list[str]
    document_data: dict[str, Any]


class FieldResolution(BaseModel):
    field_name: str
    value_corrected: Any
    # "accepted" = value unchanged, user confirmed it's correct
    # "corrected" = user changed the value
    # "rejected" = field doesn't apply / should be cleared
    action: Literal["accepted", "corrected", "rejected"]


class SubmitCorrectionIn(BaseModel):
    fields: list[FieldResolution]


def _correction_text(value) -> Optional[str]:
    """Store correction history values in the table text columns safely."""
    if value is None:
        return None
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False, sort_keys=True)
    return str(value)


# --------------------------------------------------------------------------
# Routes
# --------------------------------------------------------------------------

@router.get("", response_model=list[QueueItemOut])
def list_queue(
    status: Optional[str] = None,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    stmt = select(OCRCorrectionQueue)
    if status:
        stmt = stmt.where(OCRCorrectionQueue.status == status)
    else:
        stmt = stmt.where(OCRCorrectionQueue.status != "confirmed")
    items = db.execute(stmt.order_by(OCRCorrectionQueue.created_at)).scalars().all()

    out = []
    for item in items:
        dv = db.get(DocumentVersion, item.document_version_id)
        fields = dv.extraction or {} if dv else {}
        boxes = db.execute(
            select(OCRWordBox).where(OCRWordBox.document_version_id == item.document_version_id)
        ).scalars().all()
        word_dicts = [{"text_raw": b.text_raw, "confidence": b.confidence} for b in boxes]
        field_confidences = _field_confidence_details(
            fields, word_dicts, dv.ocr_meta if dv else None
        )
        low_conf_count = sum(
            1 for confidence, _source in field_confidences.values()
            if confidence is None or confidence < FIELD_CONFIDENCE_THRESHOLD
        )
        out.append(QueueItemOut(
            id=str(item.id),
            document_version_id=str(item.document_version_id),
            status=item.status,
            created_at=item.created_at,
            low_confidence_field_count=low_conf_count,
            total_field_count=len(fields),
            filename=dv.document.filename if dv and dv.document else "unknown",
            document_type=_canonical_document_type(dv.document if dv else None),
        ))
    return out


@router.get("/{document_version_id}", response_model=DocumentDetailOut)
def get_document_for_review(
    document_version_id: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    dv = db.get(DocumentVersion, document_version_id)
    if not dv:
        raise HTTPException(404, "Document version not found")

    queue_item = db.execute(
        select(OCRCorrectionQueue).where(OCRCorrectionQueue.document_version_id == document_version_id)
    ).scalar_one_or_none()
    if not queue_item:
        raise HTTPException(404, "Not in correction queue")

    if queue_item.status == "pending":
        queue_item.status = "in_review"
        db.commit()

    source_fields = dv.extraction or (dv.document.data if dv.document else {})
    fields = normalize_monetary_fields(normalize_extracted_fields(source_fields))
    # The document row is canonical for type. Always use its value so the
    # correction form and JSON do not disagree with the saved document.
    canonical_type = _resolved_document_type(dv.document, fields, dv.extracted_text)
    if canonical_type:
        fields["document_type"] = canonical_type
    elif "document_type" in fields and _canonical_type_value(fields["document_type"]) is None:
        # Prevent the extractor's generic "INVOICE" label from leaking into
        # the correction form or JSON. The reviewer can choose either direction.
        fields["document_type"] = None
    if fields.get("due_date") is None and dv.document and dv.document.due_date:
        fields["due_date"] = dv.document.due_date.isoformat()
    boxes = db.execute(
        select(OCRWordBox).where(OCRWordBox.document_version_id == document_version_id)
    ).scalars().all()
    word_dicts = [{"text_raw": b.text_raw, "confidence": b.confidence} for b in boxes]
    field_confidences = _field_confidence_details(fields, word_dicts, dv.ocr_meta)

    field_list = [
        FieldOut(
            field_name=name,
            value=value,
            confidence=field_confidences.get(name, (None, "unknown"))[0],
            confidence_source=field_confidences.get(name, (None, "unknown"))[1],
            low_confidence=(
                field_confidences.get(name, (None, "unknown"))[0] is None
                or field_confidences.get(name, (None, "unknown"))[0] < FIELD_CONFIDENCE_THRESHOLD
            ),
        )
        for name, value in _ordered_fields(fields).items()
    ]

    stored_data = normalize_monetary_fields(normalize_extracted_fields(dv.document.data)) if dv.document else {}
    if canonical_type:
        stored_data["document_type"] = canonical_type
    if dv.document and dv.document.due_date:
        stored_data["due_date"] = dv.document.due_date.isoformat()
    if not canonical_type and str(stored_data.get("document_type") or "").strip().lower() == "invoice":
        stored_data.pop("document_type", None)

    return DocumentDetailOut(
        document_version_id=str(document_version_id),
        status=queue_item.status,
        fields=field_list,
        document_types=[
            tag.name
            for tag in db.query(TagCatalog)
            .filter(TagCatalog.kind == "document_type")
            .order_by(TagCatalog.name.asc())
            .all()
        ],
        document_data=_ordered_fields(stored_data),
    )


@router.get("/{document_version_id}/preview")
def preview_document_for_review(
    document_version_id: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Stream a correction-queue document to the inline review preview."""
    version = db.get(DocumentVersion, document_version_id)
    if not version:
        raise HTTPException(status_code=404, detail="Document version not found")
    queued = db.execute(
        select(OCRCorrectionQueue.id).where(
            OCRCorrectionQueue.document_version_id == document_version_id
        )
    ).scalar_one_or_none()
    if not queued:
        raise HTTPException(status_code=404, detail="Not in correction queue")
    filename = version.document.filename if version.document else "document"
    content = load_document_version_bytes(db=db, version_id=version.id)
    if filename.lower().endswith(tuple(OFFICE_EXTENSIONS)):
        try:
            return _office_preview_response(filename, content)
        except Exception:
            logger.exception("Office preview failed for correction version %s", version.id)
    media_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"
    return StreamingResponse(
        io.BytesIO(content),
        media_type=media_type,
        headers={"Content-Disposition": f'inline; filename="{filename}"', "Cache-Control": "no-store"},
    )


@router.post("/documents/{document_id}/manual")
def start_manual_correction(
    document_id: UUID,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_CORRECTION_REVIEW)),
    _user: User = Depends(get_current_user),
):
    """Make an extracted document available for a user-initiated correction."""
    document = db.get(Document, document_id)
    if not document or not document.current_version_id:
        raise HTTPException(status_code=404, detail="Document or current version not found")
    version = db.get(DocumentVersion, document.current_version_id)
    if not version:
        raise HTTPException(status_code=404, detail="Document version not found")
    source_fields = version.extraction or document.data
    if not normalize_extracted_fields(source_fields):
        raise HTTPException(status_code=409, detail="This document has no extracted fields to correct yet")

    queue_item = db.execute(
        select(OCRCorrectionQueue).where(
            OCRCorrectionQueue.document_version_id == version.id
        )
    ).scalar_one_or_none()
    if queue_item is None:
        queue_item = OCRCorrectionQueue(
            document_version_id=version.id,
            status=CorrectionStatus.pending,
        )
        db.add(queue_item)
    elif queue_item.status == CorrectionStatus.confirmed:
        queue_item.status = CorrectionStatus.pending
        queue_item.confirmed_at = None
        queue_item.confirmed_by = None
    db.commit()
    return {"document_version_id": str(version.id), "status": queue_item.status.value}


@router.post("/{document_version_id}/submit")
def submit_correction(
    document_version_id: str,
    payload: SubmitCorrectionIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    dv = db.get(DocumentVersion, document_version_id)
    if not dv:
        raise HTTPException(404, "Document version not found")

    queue_item = db.execute(
        select(OCRCorrectionQueue).where(OCRCorrectionQueue.document_version_id == document_version_id)
    ).scalar_one_or_none()
    if not queue_item:
        raise HTTPException(404, "Not in correction queue")

    source_fields = dv.extraction or (dv.document.data if dv.document else {})
    original_fields = normalize_monetary_fields(normalize_extracted_fields(source_fields))
    canonical_type = _resolved_document_type(dv.document, original_fields, dv.extracted_text)
    if canonical_type:
        original_fields["document_type"] = canonical_type
    elif "document_type" in original_fields and _canonical_type_value(original_fields["document_type"]) is None:
        original_fields["document_type"] = None
    if original_fields.get("due_date") is None and dv.document and dv.document.due_date:
        original_fields["due_date"] = dv.document.due_date.isoformat()

    # --- Hard gate: EVERY field must have a resolution. Zero tolerance
    #     means no partial saves - matches "0 of N fields resolved"
    #     tracking in the UI. A field counts as resolved once it has
    #     any entry here, whether accepted as-is or corrected. ---
    vendor_aliases = {"company", "company_name", "vendor_name", "supplier", "supplier_name"}
    def canonical_field_name(name: str) -> str:
        normalized_name = name.strip().lower().replace(" ", "_")
        return "vendor" if normalized_name in vendor_aliases else name

    resolved_names = {
        canonical_field_name(field.field_name)
        for field in payload.fields
    }
    missing = set(original_fields.keys()) - resolved_names
    if missing:
        raise HTTPException(
            400,
            f"{len(missing)} field(s) not resolved: {sorted(missing)} - "
            f"every extracted field must be accepted, corrected, or rejected before submit.",
        )

    submission_id = uuid4()
    corrected_fields = dict(original_fields)
    for fr in payload.fields:
        field_name = canonical_field_name(fr.field_name)
        raw_value = original_fields.get(field_name)
        if fr.action == "rejected":
            corrected_value = None
        elif fr.action == "accepted":
            # Preserve the normalized original value when it is confirmed.
            corrected_value = raw_value
        elif field_name == "grand_total":
            corrected_value = normalize_monetary_fields({field_name: fr.value_corrected})[field_name]
        else:
            corrected_value = fr.value_corrected
        db.add(ExtractionFieldCorrection(
            document_version_id=document_version_id,
            field_name=field_name,
            value_raw=_correction_text(raw_value),
            value_corrected=_correction_text(corrected_value),
            submission_id=submission_id,
        ))
        corrected_fields[field_name] = corrected_value

    document = dv.document
    updates_document = bool(
        document
        and (
            document.current_version_id is None
            or document.current_version_id == dv.id
        )
    )
    queue_item.submission_id = submission_id
    queue_item.undo_snapshot = {
        "extraction": copy.deepcopy(dv.extraction),
        "processing_status": dv.processing_status.value,
        "updates_document": updates_document,
        "document_data": copy.deepcopy(document.data or {}) if document else {},
        "document_type_tag_id": (
            str(document.document_type_tag_id)
            if document and document.document_type_tag_id
            else None
        ),
        "due_date": document.due_date.isoformat() if document and document.due_date else None,
        "label_tags": list(document.label_tags or []) if document else [],
    }
    if document and updates_document:
        # documents.data is the queryable, canonical field snapshot for the
        # active version. Keep it in sync with the corrected version JSON.
        document_data = normalize_extracted_fields(document.data)
        document_data.update(corrected_fields)

        if "document_type" in corrected_fields:
            type_value = corrected_fields["document_type"]
            if type_value is None or (isinstance(type_value, str) and not type_value.strip()):
                document.document_type_tag = None
                document_data["document_type"] = None
            elif not isinstance(type_value, str):
                raise HTTPException(422, "Document type must be a type name")
            else:
                normalized_type = normalize_tag(type_value)
                if normalized_type == "invoice":
                    raise HTTPException(
                        422,
                        "Use incoming_invoice or outgoing_invoice instead of invoice.",
                    )
                type_tag = db.query(TagCatalog).filter_by(
                    name=normalized_type, kind="document_type"
                ).one_or_none()
                if type_tag is None:
                    raise HTTPException(
                        422,
                        f"Unknown document type '{type_value}'. Choose a type from the available list.",
                    )
                document.document_type_tag = type_tag
                document_data["document_type"] = type_tag.name

        if "due_date" in corrected_fields:
            due_date_value = corrected_fields["due_date"]
            parsed_due_date = parse_date_value(due_date_value)
            if due_date_value not in (None, "") and parsed_due_date is None:
                raise HTTPException(422, "Due date must be a valid calendar date")
            document.due_date = parsed_due_date
            document_data["due_date"] = parsed_due_date.isoformat() if parsed_due_date else None

        # Keep the namespaced labels shown by the document list aligned with
        # corrected issuer fields. These are labels; document type and due
        # date remain their dedicated canonical columns.
        labels = set(document.label_tags or [])
        if "vendor" in corrected_fields:
            labels = {
                label for label in labels
                if not label.startswith(("company:", "vendor:"))
            }
            vendor_value = corrected_fields.get("vendor")
            vendor_tag = normalize_tag(f"vendor:{vendor_value}") if isinstance(vendor_value, str) and vendor_value.strip() else None
            if vendor_tag:
                labels.add(vendor_tag)
            document.label_tags = sorted(labels)

        document.data = document_data

    dv.extraction = corrected_fields
    dv.processing_status = ProcessingStatus.reviewed
    queue_item.status = "confirmed"
    queue_item.confirmed_at = datetime.now(timezone.utc)
    queue_item.confirmed_by = user.id

    db.commit()

    # --- Feed the EXISTING nightly-retrain gate. TrainingFeedbackEvent is
    #     tag/classification-centric - this call just registers "a
    #     correction happened" for the threshold check in
    #     nightly_retrainer.py. The training payload itself comes from
    #     extraction_field_corrections, already committed above.
    try:
        capture_feedback_event(
            db,
            document_id=dv.document_id,
            document_version_id=dv.id,
            edited_by_user_id=user.id,
            event_type="ocr_field_correction",
            predicted_tags=None,
            final_tags=None,
            predicted_document_type=None,
            final_document_type=None,
            extracted_text_snapshot=dv.extracted_text,
            model_confidence=(dv.ocr_meta or {}).get("confidence_average"),
            model_version=(dv.ocr_meta or {}).get("model_version"),
            source="correction_queue",
            include_in_training=True,
            submission_id=submission_id,
        )
    except Exception:
        logger.warning(
            "Feedback event capture failed for version %s - correction saved, "
            "but this correction won't count toward the nightly retrain threshold.",
            document_version_id,
        )

    return {
        "status": "confirmed",
        "document_version_id": document_version_id,
        "document_updated": updates_document,
        "document_type": document.document_type if document else None,
        "due_date": document.due_date.isoformat() if document and document.due_date else None,
        "tags": document.label_tags if document else [],
        "document_data": document.data if document else {},
        "extraction": corrected_fields,
    }


@router.post("/{document_version_id}/undo")
def undo_correction(
    document_version_id: str,
    db: Session = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    dv = db.get(DocumentVersion, document_version_id)
    if not dv:
        raise HTTPException(404, "Document version not found")

    queue_item = db.execute(
        select(OCRCorrectionQueue).where(
            OCRCorrectionQueue.document_version_id == document_version_id
        )
    ).scalar_one_or_none()
    if not queue_item:
        raise HTTPException(404, "Not in correction queue")
    if queue_item.status != CorrectionStatus.confirmed:
        raise HTTPException(409, "This correction has not been accepted")
    if not queue_item.undo_snapshot or not queue_item.submission_id:
        raise HTTPException(409, "This correction cannot be undone")

    snapshot = queue_item.undo_snapshot
    dv.extraction = copy.deepcopy(snapshot.get("extraction"))
    try:
        dv.processing_status = ProcessingStatus(snapshot["processing_status"])
    except (KeyError, ValueError):
        dv.processing_status = ProcessingStatus.needs_review

    document = dv.document
    still_current = bool(
        document
        and (
            document.current_version_id is None
            or document.current_version_id == dv.id
        )
    )
    if document and snapshot.get("updates_document") and still_current:
        document.data = copy.deepcopy(snapshot.get("document_data") or {})
        previous_type_id = snapshot.get("document_type_tag_id")
        document.document_type_tag = (
            db.get(TagCatalog, UUID(previous_type_id)) if previous_type_id else None
        )
        previous_due_date = snapshot.get("due_date")
        document.due_date = date.fromisoformat(previous_due_date) if previous_due_date else None
        document.label_tags = snapshot.get("label_tags") or []

    feedback_event = db.query(TrainingFeedbackEvent).filter_by(
        submission_id=queue_item.submission_id
    ).one_or_none()
    if feedback_event:
        feedback_event.include_in_training = False

    queue_item.status = CorrectionStatus.pending
    queue_item.confirmed_at = None
    queue_item.confirmed_by = None
    db.commit()

    return {
        "status": "undone",
        "document_version_id": document_version_id,
        "document_updated": bool(
            document and snapshot.get("updates_document") and still_current
        ),
        "document_data": document.data if document and still_current else {},
    }

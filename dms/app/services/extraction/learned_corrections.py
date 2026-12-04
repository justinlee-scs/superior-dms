"""Apply repeated, exact OCR correction patterns to later extractions.

This is a small feedback-memory layer, not a replacement for supervised model
training. It only learns a mapping after independent corrections agree.
"""

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.db.models.ocr_correction import ExtractionFieldCorrection
from app.db.models.training_feedback_event import TrainingFeedbackEvent


MIN_AGREED_CORRECTIONS = 2


def apply_learned_corrections(db: Session, fields: dict[str, object]) -> dict[str, object]:
    mappings = (
        db.query(
            ExtractionFieldCorrection.field_name,
            ExtractionFieldCorrection.value_raw,
            ExtractionFieldCorrection.value_corrected,
            func.count(ExtractionFieldCorrection.id),
        )
        .filter(ExtractionFieldCorrection.value_raw.isnot(None))
        .filter(ExtractionFieldCorrection.value_corrected.isnot(None))
        .filter(ExtractionFieldCorrection.value_raw != ExtractionFieldCorrection.value_corrected)
        .join(
            TrainingFeedbackEvent,
            TrainingFeedbackEvent.submission_id == ExtractionFieldCorrection.submission_id,
        )
        .filter(TrainingFeedbackEvent.include_in_training.is_(True))
        .group_by(
            ExtractionFieldCorrection.field_name,
            ExtractionFieldCorrection.value_raw,
            ExtractionFieldCorrection.value_corrected,
        )
        .having(func.count(ExtractionFieldCorrection.id) >= MIN_AGREED_CORRECTIONS)
        .all()
    )
    learned: dict[tuple[str, str], set[str]] = {}
    for field_name, raw, corrected, _count in mappings:
        if isinstance(raw, str) and isinstance(corrected, str):
            learned.setdefault((field_name, raw.strip().casefold()), set()).add(corrected)

    result = dict(fields)
    for field_name, value in fields.items():
        if not isinstance(value, str):
            continue
        candidates = learned.get((field_name, value.strip().casefold()), set())
        if len(candidates) == 1:
            result[field_name] = next(iter(candidates))
    return result

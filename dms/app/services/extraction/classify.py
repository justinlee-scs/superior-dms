from __future__ import annotations

import os
import re
from functools import lru_cache
from typing import Any, Mapping

from app.db.models.enums import DocumentClass


def _recipient_is_superior_city_services(lowered: str) -> bool:
    aliases = (
        "superior city services",
        "superior city",
    )
    recipient_markers = (
        "bill to",
        "invoice to",
        "customer",
        "ship to",
        "sold to",
    )
    if not any(alias in lowered for alias in aliases):
        return False
    return any(marker in lowered for marker in recipient_markers)


def _sender_is_superior_city_services(lowered: str) -> bool:
    aliases = (
        "superior city services",
        "superior city",
    )
    sender_markers = (
        "vendor",
        "supplier",
        "remit to",
        "pay to",
        "from",
    )
    if not any(alias in lowered for alias in aliases):
        return False
    return any(marker in lowered for marker in sender_markers)


def _is_superior_city_services(value: Any) -> bool:
    tokens = re.findall(r"[a-z0-9]+", str(value or "").lower())
    known_names = (
        ("superior", "city", "services"),
        ("superior", "city", "contracting", "services"),
    )
    return any(
        len(tokens) >= len(name)
        and any(
            all(_ocr_token_matches(actual, expected) for actual, expected in zip(tokens[start:start + len(name)], name))
            for start in range(len(tokens) - len(name) + 1)
        )
        for name in known_names
    )


def _ocr_token_matches(actual: str, expected: str) -> bool:
    """Accept a single OCR insertion, deletion, substitution, or transposition."""
    if actual == expected:
        return True
    if abs(len(actual) - len(expected)) > 1:
        return False
    if len(actual) == len(expected):
        mismatches = [i for i, (left, right) in enumerate(zip(actual, expected)) if left != right]
        if len(mismatches) == 2:
            first, second = mismatches
            return second == first + 1 and actual[first] == expected[second] and actual[second] == expected[first]
        return len(mismatches) == 1

    longer, shorter = (actual, expected) if len(actual) > len(expected) else (expected, actual)
    long_index = short_index = edits = 0
    while long_index < len(longer) and short_index < len(shorter):
        if longer[long_index] == shorter[short_index]:
            long_index += 1
            short_index += 1
            continue
        edits += 1
        if edits > 1:
            return False
        long_index += 1
    return True


def _invoice_direction_from_fields(fields: Mapping[str, Any] | None) -> DocumentClass | None:
    if not fields:
        return None
    normalized = {
        str(key).strip().lower().replace(" ", "_"): value
        for key, value in fields.items()
    }
    vendor = normalized.get("vendor") or normalized.get("supplier") or normalized.get("issuer")
    bill_to = normalized.get("bill_to") or normalized.get("customer") or normalized.get("recipient")
    vendor_is_scs = _is_superior_city_services(vendor)
    bill_to_is_scs = _is_superior_city_services(bill_to)
    if bill_to_is_scs and not vendor_is_scs:
        return DocumentClass.INCOMING_INVOICE
    if vendor_is_scs and not bill_to_is_scs:
        return DocumentClass.OUTGOING_INVOICE
    return None


def _has_invoice_signal(text: str, fields: Mapping[str, Any] | None) -> bool:
    if "invoice" in (text or "").lower():
        return True
    if not fields:
        return False
    normalized = {
        str(key).strip().lower().replace(" ", "_"): value
        for key, value in fields.items()
    }
    document_type = str(normalized.get("document_type") or "").strip().lower()
    return (
        document_type in {"invoice", "incoming_invoice", "outgoing_invoice"}
        or normalized.get("invoice_number") not in (None, "")
    )


@lru_cache(maxsize=1)
def _load_model() -> dict[str, Any] | None:
    path = os.getenv("DOC_CLASS_MODEL_PATH", "").strip()
    if not path:
        return None
    try:
        import joblib
    except Exception:
        return None
    return joblib.load(path)


def classify_document(
    text: str,
    extracted_fields: Mapping[str, Any] | None = None,
) -> DocumentClass:
    """Very simple heuristic classifier.

    Parameters:
        text (type=str): Function argument used by this operation.
    """

    lowered = (text or "").lower()

    # The extracted parties are the strongest direction evidence for an
    # invoice, even if the OCR text missed the word "invoice".
    if _has_invoice_signal(text, extracted_fields):
        field_direction = _invoice_direction_from_fields(extracted_fields)
        if field_direction is not None:
            return field_direction

    # Business rule overrides for your company.
    if "invoice" in lowered:
        if _recipient_is_superior_city_services(lowered):
            return DocumentClass.INCOMING_INVOICE
        if _sender_is_superior_city_services(lowered):
            return DocumentClass.OUTGOING_INVOICE

    model_bundle = _load_model()
    if model_bundle:
        vectorizer = model_bundle.get("vectorizer")
        model = model_bundle.get("model")
        labels = model_bundle.get("labels")
        if vectorizer is not None and model is not None and labels:
            features = vectorizer.transform([text or ""])
            prediction = model.predict(features)[0]
            try:
                return DocumentClass(prediction)
            except Exception:
                pass

    if "invoice" in lowered:
        incoming_signals = (
            "vendor",
            "supplier",
            "remit to",
            "pay to",
            "amount due",
        )
        outgoing_signals = (
            "bill to",
            "invoice to",
            "customer",
            "ship to",
            "sold to",
        )
        has_incoming = any(signal in lowered for signal in incoming_signals)
        has_outgoing = any(signal in lowered for signal in outgoing_signals)
        if has_incoming and not has_outgoing:
            return DocumentClass.INCOMING_INVOICE
        if has_outgoing and not has_incoming:
            return DocumentClass.OUTGOING_INVOICE
        # Without a reliable direction signal, leave the invoice unclassified
        # rather than inventing a third, generic invoice document type.
        return DocumentClass.UNKNOWN

    if "receipt" in lowered:
        return DocumentClass.RECEIPT

    if "agreement" in lowered or "contract" in lowered:
        return DocumentClass.CONTRACT

    return DocumentClass.UNKNOWN


def classify_document_with_score(text: str) -> tuple[DocumentClass, float]:
    """Return classification plus confidence score when model supports it."""
    model_bundle = _load_model()
    if model_bundle:
        vectorizer = model_bundle.get("vectorizer")
        model = model_bundle.get("model")
        labels = model_bundle.get("labels")
        if vectorizer is not None and model is not None and labels:
            features = vectorizer.transform([text or ""])
            if hasattr(model, "predict_proba"):
                probs = model.predict_proba(features)[0]
                best_idx = int(probs.argmax())
                best_label = labels[best_idx]
                try:
                    return DocumentClass(best_label), float(probs[best_idx])
                except Exception:
                    return DocumentClass.UNKNOWN, float(probs[best_idx])
            prediction = model.predict(features)[0]
            try:
                return DocumentClass(prediction), 0.0
            except Exception:
                return DocumentClass.UNKNOWN, 0.0

    return classify_document(text), 0.0


def clear_classifier_cache() -> None:
    _load_model.cache_clear()

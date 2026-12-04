from __future__ import annotations

import re
from decimal import Decimal, InvalidOperation
from typing import Any


def format_currency(value: Any) -> Any:
    """Format a monetary value as dollars with grouped thousands."""
    if value is None or value == "":
        return value
    raw = str(value).strip()
    negative = raw.startswith("(") and raw.endswith(")")
    numeric = re.sub(r"[^0-9.\-]", "", raw)
    try:
        amount = Decimal(numeric)
    except (InvalidOperation, ValueError):
        return value
    if negative:
        amount = -abs(amount)
    amount = amount.quantize(Decimal("0.01"))
    if amount == amount.to_integral_value():
        formatted = f"{abs(amount):,.0f}"
    else:
        formatted = f"{abs(amount):,.2f}"
    return f"{'-' if amount < 0 else ''}${formatted}"


def normalize_monetary_fields(fields: dict[str, Any]) -> dict[str, Any]:
    normalized = dict(fields)
    if "grand_total" in normalized:
        normalized["grand_total"] = format_currency(normalized["grand_total"])
    return normalized

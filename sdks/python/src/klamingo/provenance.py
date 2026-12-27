"""RFC 8785 JCS canonicalization and SHA-256 row digests (`klamingo.cpi-row.v1`)."""

from __future__ import annotations

import hashlib
import json
import re
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

CPI_ROW_CANONICALIZATION_VERSION = "klamingo.cpi-row.v1"

_EXACT_DECIMAL_RE = re.compile(r"^-?[0-9]+(?:\.[0-9]+)?$")
_ISO_TIMESTAMP_RE = re.compile(
    r"^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|z|[+-]\d{2}:\d{2})$"
)


def canonicalize_decimal_string(value: Decimal | str) -> str:
    """Canonicalize an exact decimal to a normalized non-exponential string."""
    if isinstance(value, (bool, float)):
        raise TypeError(f"Exact decimal string or Decimal required, got {type(value).__name__}.")
    if isinstance(value, Decimal):
        if not value.is_finite():
            raise ValueError(f"Non-finite Decimal cannot be canonicalized: {value!r}.")
        raw = format(value, "f")
    elif isinstance(value, str):
        raw = value
    else:
        raise TypeError(f"Unsupported decimal type: {type(value).__name__}.")

    if not _EXACT_DECIMAL_RE.fullmatch(raw):
        raise ValueError(f"Invalid exact decimal string {raw!r}; must match ^-?[0-9]+(?:\\.[0-9]+)?$.")

    neg = raw.startswith("-")
    unsigned = raw[1:] if neg else raw
    if "." in unsigned:
        int_part, frac_part = unsigned.split(".", 1)
    else:
        int_part, frac_part = unsigned, ""

    norm_int = int_part.lstrip("0") or "0"
    norm_frac = frac_part.rstrip("0")
    if norm_int == "0" and not norm_frac:
        return "0"
    sign = "-" if neg else ""
    return f"{sign}{norm_int}.{norm_frac}" if norm_frac else f"{sign}{norm_int}"


def canonicalize_utc_timestamp(value: datetime | str | None) -> str | None:
    """Canonicalize an offset-aware timestamp to `YYYY-MM-DDTHH:MM:SS.ffffffZ` (or None)."""
    if value is None:
        return None
    if isinstance(value, datetime):
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("Naive datetime is not allowed for canonical timestamp.")
        dt = value.astimezone(UTC)
    elif isinstance(value, str):
        match = _ISO_TIMESTAMP_RE.fullmatch(value)
        if not match:
            raise ValueError(
                f"Invalid offset-aware ISO-8601 timestamp {value!r}; explicit offset or Z required."
            )
        frac = match.group(3)
        if frac is not None and len(frac) > 6:
            raise ValueError(
                f"Timestamp precision exceeds microseconds ({len(frac)} digits): {value!r}."
            )
        dt = datetime.fromisoformat(value.replace("z", "Z")).astimezone(UTC)
    else:
        raise TypeError(f"Unsupported timestamp type: {type(value).__name__}.")
    return dt.strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _canonicalize_iso_date(value: date | str) -> str:
    if isinstance(value, datetime):
        raise TypeError("Expected date or YYYY-MM-DD string, got datetime.")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, str):
        return date.fromisoformat(value).isoformat()
    raise TypeError(f"Unsupported date type: {type(value).__name__}.")


def canonical_cpi_row_projection(
    *,
    series_id: str,
    observation_start: date | str,
    observation_end: date | str,
    unit: str,
    value_numeric: Decimal | str,
    published_monthly_change: Decimal | str | None,
    published_monthly_change_unit: str | None,
    release_id: str | None,
    release_stage: str | None,
    published_at: datetime | str | None,
    timestamp_basis: str,
    timestamp_precision: str,
    original_release_verified: bool,
    canonicalization_version: str = CPI_ROW_CANONICALIZATION_VERSION,
) -> dict[str, Any]:
    """Build the exact 14-field flat ASCII-sorted projection for `klamingo.cpi-row.v1`."""
    if canonicalization_version != CPI_ROW_CANONICALIZATION_VERSION:
        raise ValueError(f"Unsupported canonicalization_version: {canonicalization_version!r}.")
    if not isinstance(original_release_verified, bool):
        raise TypeError("original_release_verified must be a boolean.")

    norm_val = canonicalize_decimal_string(value_numeric)
    if published_monthly_change is None:
        norm_mom: str | None = None
        norm_mom_unit: str | None = None
    else:
        norm_mom = canonicalize_decimal_string(published_monthly_change)
        norm_mom_unit = published_monthly_change_unit

    return {
        "canonicalization_version": canonicalization_version,
        "observation_end": _canonicalize_iso_date(observation_end),
        "observation_start": _canonicalize_iso_date(observation_start),
        "original_release_verified": original_release_verified,
        "published_at": canonicalize_utc_timestamp(published_at),
        "published_monthly_change": norm_mom,
        "published_monthly_change_unit": norm_mom_unit,
        "release_id": release_id,
        "release_stage": release_stage,
        "series_id": series_id,
        "timestamp_basis": timestamp_basis,
        "timestamp_precision": timestamp_precision,
        "unit": unit,
        "value_numeric": norm_val,
    }


def canonical_cpi_row_json(**kwargs: Any) -> str:
    """Serialize a CPI observation row to compact RFC 8785 JCS UTF-8 JSON (no trailing newline)."""
    projection = canonical_cpi_row_projection(**kwargs)
    return json.dumps(projection, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def canonical_cpi_row_sha256(**kwargs: Any) -> tuple[str, str]:
    """Return `(canonical_json_str, lowercase_hex_sha256)` for a CPI observation row."""
    canonical = canonical_cpi_row_json(**kwargs)
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    return canonical, digest

"""Numéros de téléphone : normalisation E.164 et détection des mobiles français."""

from __future__ import annotations

import re

_E164 = re.compile(r"\+[1-9]\d{7,14}")
_FR_MOBILE = re.compile(r"\+33[67]\d{8}")


def normalize_phone(phone: str | None) -> str | None:
    """'04 65 71 00 00' -> '+33465710000' ; None si le numéro n'est pas exploitable."""
    if not phone:
        return None
    digits = re.sub(r"[^\d+]", "", phone)
    if digits.startswith("0") and len(digits) == 10:
        digits = "+33" + digits[1:]
    return digits if _E164.fullmatch(digits) else None


def is_mobile(phone_e164: str | None) -> bool:
    """Mobile français (+336 / +337) : seul type de numéro éligible au SMS. Les fixes vont en appel direct."""
    return bool(phone_e164) and _FR_MOBILE.fullmatch(phone_e164 or "") is not None

"""Module SMS : translittération GSM-7, septets, segments."""

from __future__ import annotations

import pytest

from core.sms import GSM7_BASIC, MAX_SEGMENTS, MAX_SEPTETS, is_gsm7, septets, sms_segments, to_gsm7


def test_french_sentence_is_transliterated() -> None:
    text = "Vous êtes là ? Ça, c’est l’œuvre de « Dahlia » – très bien… À bientôt, Ôde !"
    out = to_gsm7(text)
    assert out == "Vous etes là ? Ça, c'est l'oeuvre de \"Dahlia\" - très bien... A bientot, Ode !"
    assert is_gsm7(out)


def test_nbsp_glued_to_french_quotes_is_removed() -> None:
    assert to_gsm7("«\u00a0x\u202f»") == '"x"'
    assert to_gsm7("a\u00a0b\u2009c") == "a b c"


@pytest.mark.parametrize(("src", "dst"), [("œ", "oe"), ("Œ", "OE"), ("ÿ", "y"), ("Ÿ", "Y"), ("ç", "c"), ("’", "'"), ("―", "-")])
def test_single_characters(src: str, dst: str) -> None:
    assert to_gsm7(src) == dst


def test_other_characters_untouched() -> None:
    assert to_gsm7("é è ù à ñ 😀") == "é è ù à ñ 😀"


def test_septets_count_extended_twice() -> None:
    assert septets("10 €") == 5
    assert septets("[a]") == 5
    assert is_gsm7("10 € {x}") and not is_gsm7("ç")
    assert "é" in GSM7_BASIC


def test_gsm7_segments() -> None:
    assert sms_segments("") == 1
    assert sms_segments("a" * 160) == 1
    assert sms_segments("a" * 161) == 2
    assert sms_segments("a" * 306) == 2
    assert sms_segments("a" * 307) == 3
    assert sms_segments("€" * 80) == 1 and sms_segments("€" * 81) == 2  # 160 puis 162 septets


def test_unicode_segments() -> None:
    assert sms_segments("ç" * 70) == 1
    assert sms_segments("ç" * 71) == 2
    assert sms_segments("ç" * 134) == 2
    assert sms_segments("ç" * 135) == 3
    assert sms_segments("😀" * 35) == 1  # 70 unités UTF-16
    assert sms_segments("😀" * 36) == 2


def test_limits() -> None:
    assert MAX_SEGMENTS == 2 and MAX_SEPTETS == 306

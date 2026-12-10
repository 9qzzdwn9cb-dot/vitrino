"""Utilitaires SMS : alphabet GSM-7 (03.38), translittération et décompte des segments.

Fonctions pures. Un SMS reste en GSM-7 (160 caractères par segment, 153 en multi-segments) tant qu'il n'utilise
que l'alphabet standard ; un seul caractère hors alphabet le fait passer en Unicode (70 / 67 par segment).
"""

from __future__ import annotations

import math
import re

GSM7_BASIC = (
    "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
)
GSM7_EXTENDED = "^{}\\[~]|€"  # comptent pour 2 septets

MAX_SEGMENTS = 2
MAX_SEPTETS = 306  # 2 segments concaténés de 153 septets

_BASIC_SET = frozenset(GSM7_BASIC)
_EXTENDED_SET = frozenset(GSM7_EXTENDED)

_FOLD = {
    "â": "a", "ê": "e", "î": "i", "ô": "o", "û": "u", "ë": "e", "ï": "i", "ÿ": "y", "ç": "c",
    "á": "a", "í": "i", "ó": "o", "ú": "u",
    "À": "A", "Â": "A", "È": "E", "Ê": "E", "Ë": "E", "Î": "I", "Ï": "I", "Ô": "O", "Û": "U", "Ù": "U", "Ÿ": "Y",
    "œ": "oe", "Œ": "OE",
    "’": "'", "‘": "'", "‚": "'", "′": "'",
    "“": '"', "”": '"', "„": '"', "«": '"', "»": '"',
    "–": "-", "—": "-", "―": "-",
    "…": "...",
    " ": " ", " ": " ", " ": " ",
}
_NBSP = "   "


_QUOTE_SPACES_RE = re.compile(r"«[ \u00a0\u202f\u2009]*|[ \u00a0\u202f\u2009]*»")


def to_gsm7(text: str) -> str:
    """Remplace les caractères courants hors GSM-7 par leur équivalent (é, è, à, ù, Ç restent : ils sont en GSM-7).
    Les espaces collées aux guillemets français sont supprimées : « x » -> "x"."""
    text = _QUOTE_SPACES_RE.sub('"', text)
    return "".join(_FOLD.get(ch, ch) for ch in text)


def is_gsm7(text: str) -> bool:
    return all(ch in _BASIC_SET or ch in _EXTENDED_SET for ch in text)


def septets(text: str) -> int:
    """Longueur en septets GSM-7 (les caractères étendus comptent 2). Hors GSM-7 : 1 par caractère (approximation)."""
    return sum(2 if ch in _EXTENDED_SET else 1 for ch in text)


def sms_segments(text: str) -> int:
    """Nombre de SMS facturés pour ce texte (au moins 1)."""
    if is_gsm7(text):
        n = septets(text)
        return 1 if n <= 160 else math.ceil(n / 153)
    n = len(text.encode("utf-16-le")) // 2
    return 1 if n <= 70 else math.ceil(n / 67)

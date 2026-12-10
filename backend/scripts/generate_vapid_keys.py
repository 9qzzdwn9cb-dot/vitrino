"""Génère une paire de clés VAPID (Web Push) et l'affiche. N'écrit aucun fichier.

Usage : ``PYTHONPATH=. .venv/bin/python scripts/generate_vapid_keys.py`` puis coller les lignes dans ``.env``.
Ajouter aussi ``VITRO_VAPID_SUBJECT=mailto:<adresse de contact>`` (à fournir par le fondateur).
"""

from __future__ import annotations

import base64

from cryptography.hazmat.primitives import serialization
from py_vapid import Vapid


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def generate_vapid_keys() -> tuple[str, str]:
    """Retourne ``(clé publique, clé privée)`` en base64url (formats attendus par le navigateur et pywebpush)."""
    vapid = Vapid()
    vapid.generate_keys()
    private = vapid.private_key.private_numbers().private_value.to_bytes(32, "big")
    public = vapid.public_key.public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    return _b64url(public), _b64url(private)


def main() -> None:
    public, private = generate_vapid_keys()
    print(f"VITRO_VAPID_PUBLIC_KEY={public}")
    print(f"VITRO_VAPID_PRIVATE_KEY={private}")


if __name__ == "__main__":
    main()

"""Liste d'opposition durable (table ``do_not_contact``, migration 009).

Depuis la migration 020, les colonnes contiennent des empreintes (HMAC calculé par la base) : on compare des
empreintes, obtenues via la RPC ``dnc_digests`` (``DoNotContact.prepare``). Seule l'absence de la table est tolérée
(avertissement, liste vide) ; toute autre erreur est propagée (échec fermé).
"""

from __future__ import annotations

import logging
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any

from supabase import AsyncClient

logger = logging.getLogger("vitro.dnc")


def phone_key(phone: str | None) -> str:
    """Clé de comparaison d'un téléphone : 9 derniers chiffres (+33612345678 == 06 12 34 56 78)."""
    digits = re.sub(r"\D", "", phone or "")
    return digits[-9:] if len(digits) >= 9 else ""


def siren_of(siret: str | None) -> str:
    value = re.sub(r"\D", "", siret or "")
    return value[:9] if len(value) >= 9 else ""


def siret_key(siret: str | None) -> str:
    value = re.sub(r"\D", "", siret or "")
    return value if len(value) == 14 else ""


def place_key(place_id: str | None) -> str:
    """Fiche Google : valeur brute, 1 à 300 caractères (sinon la base ne pourrait ni l'écrire ni la hacher)."""
    value = place_id or ""
    return value if 1 <= len(value) <= PLACE_ID_MAX else ""


PLACE_ID_MAX = 300
DIGEST_BATCH = 5000  # plafond de la RPC dnc_digests
KINDS = ("siren", "siret", "place_id", "phone")
_DIGEST_RE = re.compile(r"^[0-9a-f]{64}$")


class DncError(RuntimeError):
    """Erreur de la liste d'opposition (échec fermé : jamais de liste vide silencieuse)."""


class DncNotPrepared(DncError):
    """``blocks`` appelé sur une clé dont l'empreinte n'a pas été calculée (appeler ``prepare`` avant)."""


class DncRpcMissing(DncError):
    """RPC ``dnc_digests`` absente : migration 020 non appliquée."""


def _is_missing_rpc(exc: Exception) -> bool:
    text = f"{getattr(exc, 'code', '')} {exc}".lower()
    return "pgrst202" in text or "42883" in text or "could not find the function" in text


@dataclass
class DoNotContact:
    """Ensembles d'EMPREINTES (HMAC calculé par la base, migration 020), jamais de valeurs en clair.
    ``sirens`` : OPT_OUT et anciennes lignes CONTACTED (SIREN seul) ; ``sirets`` / ``place_ids`` / ``phone_keys`` :
    établissements contactés et téléphones. ``cache`` : valeur normalisée -> empreinte, par type."""

    sirens: set[str] = field(default_factory=set)
    sirets: set[str] = field(default_factory=set)
    place_ids: set[str] = field(default_factory=set)
    phone_keys: set[str] = field(default_factory=set)
    cache: dict[str, dict[str, str]] = field(default_factory=lambda: {kind: {} for kind in KINDS})

    @property
    def is_empty(self) -> bool:
        return not (self.sirens or self.sirets or self.place_ids or self.phone_keys)

    @staticmethod
    def _keys(siret: str | None, phone: str | None, place_id: str | None) -> list[tuple[str, str]]:
        pairs = [("siren", siren_of(siret)), ("siret", siret_key(siret)), ("place_id", place_key(place_id)),
                 ("phone", phone_key(phone))]
        return [(kind, value) for kind, value in pairs if value]

    async def prepare(self, db: AsyncClient, *, sirets: Iterable[str | None] = (), phones: Iterable[str | None] = (),
                      place_ids: Iterable[str | None] = ()) -> None:
        """Calcule (par lots de 5000, via la RPC ``dnc_digests``) les empreintes manquantes des candidats.
        Liste vide : rien à comparer, aucun appel. Une erreur de la RPC se propage (échec fermé)."""
        if self.is_empty:
            return
        wanted: dict[str, set[str]] = {kind: set() for kind in KINDS}
        for siret in sirets:
            for kind, value in self._keys(siret, None, None):
                wanted[kind].add(value)
        for phone in phones:
            if key := phone_key(phone):
                wanted["phone"].add(key)
        for place_id in place_ids:
            if key := place_key(place_id):
                wanted["place_id"].add(key)
        missing = [(kind, value) for kind in KINDS for value in sorted(wanted[kind]) if value not in self.cache[kind]]
        for i in range(0, len(missing), DIGEST_BATCH):
            batch = missing[i:i + DIGEST_BATCH]
            try:
                result = await db.rpc("dnc_digests", {"p_kinds": [k for k, _ in batch],
                                                     "p_values": [v for _, v in batch]}).execute()
            except Exception as exc:
                if _is_missing_rpc(exc):
                    raise DncRpcMissing("RPC dnc_digests absente : appliquez database/migrations/020_dnc_hash.sql "
                                        "(prospection arrêtée, liste d'opposition non comparable)") from exc
                raise
            for row in result.data or []:
                digest = str(row.get("digest") or "")
                if not _DIGEST_RE.match(digest):
                    raise DncError("dnc_digests a renvoyé une empreinte invalide")
                self.cache[str(row["kind"])][str(row["value"])] = digest
            if any(value not in self.cache[kind] for kind, value in batch):
                raise DncError("dnc_digests n'a pas renvoyé toutes les empreintes demandées")

    def blocks(self, *, siret: str | None = None, phone: str | None = None, place_id: str | None = None) -> bool:
        """Compare les empreintes du cache. Clé non vide non préparée : ``DncNotPrepared`` (jamais de faux « non »)."""
        if self.is_empty:
            return False
        keys = self._keys(siret, phone, place_id)
        digests: dict[str, str] = {}
        for kind, value in keys:
            if value not in self.cache[kind]:
                raise DncNotPrepared(f"empreinte non préparée pour une clé « {kind} » : appeler prepare() avant blocks()")
            digests[kind] = self.cache[kind][value]
        sets = {"siren": self.sirens, "siret": self.sirets, "place_id": self.place_ids, "phone": self.phone_keys}
        return any(digest in sets[kind] for kind, digest in digests.items())

    async def check(self, db: AsyncClient, *, siret: str | None = None, phone: str | None = None,
                    place_id: str | None = None) -> bool:
        """``prepare`` + ``blocks`` pour un appel unitaire."""
        await self.prepare(db, sirets=[siret], phones=[phone], place_ids=[place_id])
        return self.blocks(siret=siret, phone=phone, place_id=place_id)


def build_dnc(rows: list[dict[str, Any]]) -> DoNotContact:
    """Construit la liste à partir de lignes déjà hachées (colonnes de ``do_not_contact`` après migration 020)."""
    dnc = DoNotContact()
    for row in rows:
        if row.get("siren"):
            dnc.sirens.add(str(row["siren"]))
        if row.get("siret"):
            dnc.sirets.add(str(row["siret"]))
        if row.get("place_id"):
            dnc.place_ids.add(str(row["place_id"]))
        if row.get("phone"):
            dnc.phone_keys.add(str(row["phone"]))
    return dnc


PAGE = 1000
_MISSING_TABLE_MARKERS = ("42p01", "pgrst205", "does not exist", "could not find the table")


async def record_opt_out(db: AsyncClient, *, siren: str | None = None, place_id: str | None = None) -> int:
    """Inscrit une opposition définitive (``OPT_OUT``) : valeurs normalisées en clair, le déclencheur de la base les
    remplace par leur empreinte (migration 020). Une clé déjà inscrite (index unique) est ignorée. Lève si l'écriture
    échoue (échec fermé : l'appelant ne crée rien). Renvoie le nombre de clés écrites ou déjà présentes."""
    keys = [(column, value) for column, value in (("siren", siren_of(siren)), ("place_id", place_key(place_id))) if value]
    for column, value in keys:
        try:
            await db.table("do_not_contact").insert({column: value, "reason": "OPT_OUT"}).execute()
        except Exception as exc:  # noqa: BLE001
            text = str(exc).lower()
            if "23505" not in text and "duplicate" not in text:
                raise
    return len(keys)


def is_missing_column(exc: Exception) -> bool:
    """Colonne absente (migration 010 non appliquée) : code 42703 / PGRST204, ou message qui nomme explicitement
    la colonne ``siret`` ou ``place_id``. Toute autre erreur (même « does not exist ») n'est pas tolérée."""
    text = f"{getattr(exc, 'code', '')} {exc}".lower()
    if "42703" in text or "pgrst204" in text:
        return True
    return "column" in text and "does not exist" in text and ("siret" in text or "place_id" in text)


def is_missing_table(exc: Exception) -> bool:
    text = f"{getattr(exc, 'code', '')} {exc}".lower()
    return not is_missing_column(exc) and any(marker in text for marker in _MISSING_TABLE_MARKERS)


COLUMNS = "siren, siret, place_id, phone, reason"
LEGACY_COLUMNS = "siren, phone, reason"


async def _read_rows(db: AsyncClient, columns: str, reason: str | None) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    start = 0
    while True:
        query = db.table("do_not_contact").select(columns)
        if reason is not None:
            query = query.eq("reason", reason)
        batch = (await query.order("id").range(start, start + PAGE - 1).execute()).data
        rows += batch
        if len(batch) < PAGE:
            return rows
        start += PAGE


async def load_do_not_contact(db: AsyncClient, *, reason: str | None = None) -> DoNotContact:
    """Charge la liste (``reason`` : ne garder que ce motif ; None = tous), paginée par 1000.

    N'est tolérée que l'ABSENCE de la table (migration 009 non appliquée : warning, liste vide).
    Une colonne absente (migration 010) déclenche une relecture avec les anciennes colonnes.
    Toute autre erreur est propagée : on n'écrit jamais sans avoir lu la liste (échec fermé).
    """
    try:
        try:
            rows = await _read_rows(db, COLUMNS, reason)
        except Exception as exc:
            if not is_missing_column(exc):
                raise
            logger.warning("Colonnes siret/place_id absentes de do_not_contact (migration 010 non appliquée) : "
                           "lecture avec les anciennes colonnes (%s)", exc)
            rows = await _read_rows(db, LEGACY_COLUMNS, reason)
    except Exception as exc:
        if not is_missing_table(exc):
            raise
        logger.warning("Table do_not_contact absente (migration 009 non appliquée) : liste vide (%s)", exc)
        return DoNotContact()
    return build_dnc(rows)

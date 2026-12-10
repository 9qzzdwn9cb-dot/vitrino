"""E-mail au commerçant à chaque nouvelle demande de devis (API HTTP de Resend).

Une passe lit les demandes ``NEW`` non notifiées (20 dernières heures, 5 tentatives au plus), pose la tentative par une mise à
jour conditionnelle (une seule passe prend la ligne), envoie, puis marque ``notified_at``. Un commerce sans adresse
(``businesses.quote_notify_email`` NULL) n'est jamais contacté et sa ligne n'est pas modifiée. Aucun journal ne contient
l'adresse du commerçant ni les données du visiteur.
"""

from __future__ import annotations

import html
import logging
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import httpx

from core.config import Settings, get_settings
from core.database import fetch_all, is_missing_column_error
from integrations.resend_email import ResendError, send_email

logger = logging.getLogger("vitro.quote_mailer")

PARIS = ZoneInfo("Europe/Paris")
MAX_ATTEMPTS = 5
MAX_AGE = timedelta(hours=20)  # marge dans la fenêtre d'idempotence de Resend (24 h)
LIVE_STATUSES = frozenset({"TRIAL", "ACTIVE", "PAST_DUE"})
ID_BATCH = 100
SUBJECT = "Nouvelle demande de devis via votre site"
REPLY_LINE = "Répondez directement à cette personne par téléphone ou par e-mail."
_warned_disabled = False


def mailer_available(settings: Settings | None = None) -> bool:
    """Vrai si Resend est configuré ; sinon un seul log INFO pour toute la durée du processus."""
    global _warned_disabled
    s = settings or get_settings()
    if s.quote_email_enabled:
        return True
    if not _warned_disabled:
        _warned_disabled = True
        logger.info("E-mail des demandes de devis désactivé (VITRO_RESEND_API_KEY / VITRO_QUOTE_EMAIL_FROM absents)")
    return False


def _parse(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def build_message(quote: dict[str, Any], business_name: str, brand: str) -> tuple[str, str]:
    """Retourne (texte, html). Toutes les valeurs insérées dans le HTML sont échappées."""
    created = _parse(quote.get("created_at"))
    when = created.astimezone(PARIS).strftime("%d/%m/%Y à %H:%M") if created else "date inconnue"
    fields: list[tuple[str, str]] = [("Commerce", business_name), ("Reçue le", f"{when} (heure de Paris)")]
    fields.append(("Nom", str(quote.get("name") or "")))
    for label, key in (("Téléphone", "phone"), ("E-mail", "email"), ("Prestation", "service")):
        value = quote.get(key)
        if value:
            fields.append((label, str(value)))
    fields.append(("Message", str(quote.get("message") or "")))
    footer = (
        f"Message envoyé par {brand}, qui héberge votre site. "
        "Pour votre compte, la demande est conservée sur nos serveurs 12 mois au plus, et supprimée 30 jours "
        "après la fin de l'essai ou du contrat."
    )
    text = "\n".join(f"{label} : {value}" for label, value in fields) + f"\n\n{REPLY_LINE}\n\n{footer}\n"
    rows = "".join(
        f"<p><strong>{html.escape(label)} :</strong><br>{html.escape(value).replace(chr(10), '<br>')}</p>"
        for label, value in fields
    )
    body = f"<p>{html.escape(REPLY_LINE)}</p><hr><p><small>{html.escape(footer)}</small></p>"
    return text, f"<html><body>{rows}{body}</body></html>"


async def _business_info(db: Any, ids: set[str]) -> dict[str, dict[str, Any]]:
    info: dict[str, dict[str, Any]] = {}
    ordered = sorted(ids)
    for i in range(0, len(ordered), ID_BATCH):
        query = db.table("businesses").select("id,name,status,quote_notify_email").in_("id", ordered[i : i + ID_BATCH])
        for r in await fetch_all(query, "id"):
            info[r["id"]] = r
    return info


async def notify_quotes_once(
    db: Any,
    now: datetime | None = None,
    *,
    settings: Settings | None = None,
    client: httpx.AsyncClient | None = None,
) -> int:
    """Une passe : retourne le nombre d'e-mails envoyés. Ne lève que si la lecture initiale échoue."""
    s = settings or get_settings()
    if not mailer_available(s) or s.resend_api_key is None:
        return 0
    now = now or datetime.now(UTC)
    since = (now - MAX_AGE).isoformat()
    try:
        quotes = await fetch_all(
            db.table("quote_requests")
            .select("id,business_id,created_at,name,phone,email,service,message,notify_attempts")
            .eq("status", "NEW")
            .is_("notified_at", "null")
            .lt("notify_attempts", MAX_ATTEMPTS)
            .gte("created_at", since),
            "created_at",
            "id",
        )
    except Exception as exc:  # noqa: BLE001
        if is_missing_column_error(exc):
            logger.warning("E-mail des devis : migration 031 non appliquée, rien n'est envoyé")
            return 0
        raise
    if not quotes:
        return 0
    info = await _business_info(db, {q["business_id"] for q in quotes})
    api_key = s.resend_api_key.get_secret_value().strip()
    sender = (s.quote_email_from or "").strip()
    own_client = client is None
    http = client or httpx.AsyncClient()
    sent = 0
    try:
        for q in quotes:
            biz = info.get(q["business_id"])
            to = (biz or {}).get("quote_notify_email")
            if not biz or not to or biz.get("status") not in LIVE_STATUSES:
                continue  # pas d'adresse ou commerce hors essai/client : on ne touche pas la ligne
            attempts = int(q.get("notify_attempts") or 0)
            try:
                claimed = (
                    await db.table("quote_requests")
                    .update({"notify_attempts": attempts + 1})
                    .eq("id", q["id"])
                    .eq("notify_attempts", attempts)
                    .is_("notified_at", "null")
                    .execute()
                ).data
                if not claimed:
                    continue  # une autre passe l'a prise
                text, body = build_message(q, str(biz.get("name") or ""), s.brand_name)
                await send_email(
                    http,
                    api_key,
                    sender=sender,
                    to=str(to),
                    subject=SUBJECT,
                    text=text,
                    html=body,
                    idempotency_key=f"quote-{q['id']}",
                    reply_to=str(q["email"]) if q.get("email") else None,
                    log_ref=str(q["id"]),
                )
                await db.table("quote_requests").update({"notified_at": now.isoformat()}).eq("id", q["id"]).execute()
                sent += 1
            except ResendError as exc:
                logger.warning("E-mail devis %s non envoyé (HTTP %s)", q["id"], exc.status_code or "réseau")
            except Exception as exc:  # noqa: BLE001 - une demande en échec n'empêche pas les suivantes
                logger.warning("E-mail devis %s en échec (%s)", q["id"], type(exc).__name__)
    finally:
        if own_client:
            await http.aclose()
    return sent

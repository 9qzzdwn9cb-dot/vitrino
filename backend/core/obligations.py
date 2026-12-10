"""Calendrier des obligations du fondateur (étape 65) : calcul PUR, sans aucun accès réseau ni base.

Les échéances ne sont pas stockées : elles sont recalculées à chaque lecture à partir des réglages
(``obligation_settings``) et des obligations déjà faites (``obligation_events``). Choix prudents : date nominale,
aucun report de week-end ou de jour férié supposé. Dates et seuils vérifiés le ``VERIFIED_ON`` sur les sources
officielles listées ci-dessous ; à revérifier chaque 1er janvier (item ``rules_check``).
"""

from __future__ import annotations

import calendar
import re
from collections.abc import Sequence
from datetime import date, timedelta
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator
from pydantic.alias_generators import to_camel

from integrations.webpush import PushPayload

VERIFIED_ON = "2026-11-30"
HORIZON_DAYS = 400
DONE_VISIBLE_DAYS = 365
SOON_DAYS = 7
SOON_DAYS_DOMAIN = 30
DIGEST_KIND = "digest_sent"  # marqueur d'envoi du résumé quotidien : jamais une obligation

VAT_BASE_CENTS = 3_750_000
VAT_UPPER_CENTS = 4_125_000
VAT_WATCH_PERCENT = 80

SRC_URSSAF = "https://www.autoentrepreneur.urssaf.fr/portail/accueil/sinformer-sur-le-statut/lessentiel-du-statut.html"
SRC_URSSAF_FIRST = "https://www.autoentrepreneur.urssaf.fr/portail/accueil/une-question/questions-frequentes.html"
SRC_VAT = "https://www.impots.gouv.fr/professionnel/questions/en-tant-que-micro-entrepreneur-puis-je-etre-redevable-de-la-tva"
SRC_CFE = "https://www.impots.gouv.fr/professionnel/questions/je-suis-micro-entrepreneur-dois-je-payer-une-cotisation-fonciere-des"
SRC_IR = "https://www.impots.gouv.fr/les-modalites-de-la-declaration-de-revenus-en-2026"
SRC_ROADMAP = "Feuille de route"
SRC_LEGAL = "Documents juridiques"

KINDS: frozenset[str] = frozenset(
    {"urssaf", "cfe_declaration", "cfe_payment", "income_tax", "domain_renewal", "key_rotation", "legal_review", "rules_check"}
)
PERIOD_RE = re.compile(r"^[0-9A-Za-z-]{1,20}$")
MIN_DATE = date(2020, 1, 1)
MAX_DATE = date(2100, 1, 1)

NOMINAL_NOTE = (
    "Date nominale : si elle tombe un week-end, l'Urssaf peut la reporter, sauf avis contraire ; ne comptez pas dessus."
)
URSSAF_ZERO = "Déclaration obligatoire même à 0 € ; oubli = pénalité forfaitaire d'environ 50 à 60 €."

State = Literal["upcoming", "soon", "due_today", "overdue", "done", "pending"]
Certainty = Literal["high", "medium", "low"]
VatLevel = Literal["ok", "watch", "over_base", "over_upper"]
Periodicity = Literal["MONTHLY", "QUARTERLY"]

MONTHS_FR = ("janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre")


class _Model(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", alias_generator=to_camel, populate_by_name=True, frozen=True)


class ObligationSettings(_Model):
    company_created_on: date | None = None
    urssaf_periodicity: Periodicity = "QUARTERLY"
    domain_renewal_on: date | None = None


class ObligationEvent(_Model):
    kind: str
    period: str
    done_on: date
    amount_cents: int | None = None


class ObligationItem(_Model):
    kind: str
    period: str
    title: str
    detail: str
    due_on: date | None
    days_left: int | None
    state: State
    done_on: date | None
    amount_cents: int | None
    needs_amount: bool
    certainty: Certainty
    source_url: str
    verified_on: str = VERIFIED_ON


class VatGauge(_Model):
    year: int
    revenue_cents: int
    base_threshold_cents: int = VAT_BASE_CENTS
    upper_threshold_cents: int = VAT_UPPER_CENTS
    level: VatLevel
    note: str


class ObligationsView(_Model):
    today: date
    settings: ObligationSettings
    items: list[ObligationItem]
    vat: VatGauge
    missing: list[str]


# --- Corps des requêtes (strict, extra interdit, erreurs en français) -------------------------------


def _parse_date(value: object, label: str) -> object:
    if value is None or isinstance(value, date):
        return value
    if isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        try:
            return date.fromisoformat(value)
        except ValueError:
            pass
    raise ValueError(f"{label} : date au format AAAA-MM-JJ attendue")


class _Body(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", alias_generator=to_camel, populate_by_name=True)


class SettingsIn(_Body):
    company_created_on: date | None
    urssaf_periodicity: Periodicity
    domain_renewal_on: date | None

    @field_validator("company_created_on", "domain_renewal_on", mode="before")
    @classmethod
    def _dates(cls, value: object) -> object:
        parsed = _parse_date(value, "Date")
        if isinstance(parsed, date) and not MIN_DATE <= parsed <= MAX_DATE:
            raise ValueError("Date hors de la plage 2020-2100")
        return parsed


class DoneIn(_Body):
    kind: str
    period: str = Field(min_length=1, max_length=20)
    done_on: date
    amount_cents: int | None = Field(default=None, ge=0, le=100_000_000)

    @field_validator("kind")
    @classmethod
    def _kind(cls, value: str) -> str:
        return check_kind(value)

    @field_validator("period")
    @classmethod
    def _period(cls, value: str) -> str:
        return check_period(value)

    @field_validator("done_on", mode="before")
    @classmethod
    def _done_on(cls, value: object) -> object:
        parsed = _parse_date(value, "Date de réalisation")
        if parsed is None:
            raise ValueError("Date de réalisation obligatoire")
        return parsed


def check_kind(value: str) -> str:
    if value not in KINDS:
        raise ValueError("Type d'obligation inconnu")
    return value


def check_period(value: str) -> str:
    if not PERIOD_RE.fullmatch(value):
        raise ValueError("Période invalide")
    return value


# --- Calcul -----------------------------------------------------------------------------------------


def _add_months(d: date, n: int) -> date:
    index = d.year * 12 + (d.month - 1) + n
    year, month = divmod(index, 12)
    month += 1
    return date(year, month, min(d.day, calendar.monthrange(year, month)[1]))


def _month_end(year: int, month: int) -> date:
    return date(year, month, calendar.monthrange(year, month)[1])


def _state(due: date | None, days_left: int | None, *, soon_days: int) -> State:
    if due is None or days_left is None:
        return "pending"
    if days_left < 0:
        return "overdue"
    if days_left == 0:
        return "due_today"
    return "soon" if days_left <= soon_days else "upcoming"


class _Builder:
    def __init__(self, today: date, events: Sequence[ObligationEvent]) -> None:
        self.today = today
        self.horizon = today + timedelta(days=HORIZON_DAYS)
        self.done: dict[tuple[str, str], ObligationEvent] = {
            (e.kind, e.period): e for e in events if e.kind in KINDS
        }
        self.items: list[ObligationItem] = []

    def add(
        self,
        kind: str,
        period: str,
        title: str,
        detail: str,
        due: date | None,
        certainty: Certainty,
        source: str,
        *,
        needs_amount: bool = False,
        soon_days: int = SOON_DAYS,
    ) -> None:
        if due is not None and due > self.horizon:
            return
        event = self.done.get((kind, period))
        days_left = (due - self.today).days if due is not None else None
        state: State = "done" if event is not None else _state(due, days_left, soon_days=soon_days)
        self.items.append(
            ObligationItem(
                kind=kind, period=period, title=title, detail=detail, due_on=due, days_left=days_left, state=state,
                done_on=event.done_on if event else None, amount_cents=event.amount_cents if event else None,
                needs_amount=needs_amount, certainty=certainty, source_url=source,
            )
        )


def _urssaf(b: _Builder, created: date, periodicity: Periodicity) -> None:
    if periodicity == "QUARTERLY":
        first_year, first_quarter = {0: (created.year, 2), 1: (created.year, 3), 2: (created.year, 4)}.get(
            (created.month - 1) // 3, (created.year + 1, 1)
        )
        first_period = f"{first_year}-T{first_quarter}"
        due_of = {1: (4, 30), 2: (7, 31), 3: (10, 31)}
        for year in range(first_year, b.horizon.year + 1):
            for q in (1, 2, 3, 4):
                period = f"{year}-T{q}"
                due = date(year + 1, 1, 31) if q == 4 else date(year, *due_of[q])
                if year == first_year and q < first_quarter:
                    continue
                first = period == first_period
                detail = f"{URSSAF_ZERO} {NOMINAL_NOTE}"
                if first:
                    detail = (
                        "Première déclaration (règle des 90 jours) : elle couvre depuis la création. "
                        f"{detail} Règle à confirmer sur votre espace Urssaf."
                    )
                b.add(
                    "urssaf", period, f"Déclaration Urssaf {period.split('-')[1]} {year}", detail, due,
                    "medium" if first else "high", SRC_URSSAF_FIRST if first else SRC_URSSAF, needs_amount=True,
                )
        return
    threshold = created + timedelta(days=90)
    year, month = created.year, created.month
    started = False
    while True:
        due = _month_end(year, month + 1) if month < 12 else _month_end(year + 1, 1)
        if due > b.horizon:
            break
        if not started and due >= threshold:
            started = True
            first = True
        else:
            first = False
        if started:
            detail = f"{URSSAF_ZERO} {NOMINAL_NOTE} Règle mensuelle à confirmer sur votre espace Urssaf."
            if first:
                detail = "Première déclaration : elle couvre depuis la création. " + detail
            b.add(
                "urssaf", f"{year}-{month:02d}", f"Déclaration Urssaf de {MONTHS_FR[month - 1]} {year}", detail, due,
                "medium", SRC_URSSAF_FIRST if first else SRC_URSSAF, needs_amount=True,
            )
        month += 1
        if month == 13:
            year, month = year + 1, 1


def _chain(
    b: _Builder, kind: str, *, initial_title: str, initial_detail: str, next_title: str, next_detail: str, source: str
) -> None:
    """Obligation « avant la production » (item sans date) puis revue 12 mois après la dernière réalisation."""
    events = sorted((e for (k, _), e in b.done.items() if k == kind), key=lambda e: (e.done_on, e.period))
    if not events:
        b.add(kind, "initial", initial_title, initial_detail, None, "high", source)
        return
    for e in events:
        done_title = initial_title if e.period == "initial" else next_title
        b.add(kind, e.period, done_title, initial_detail if e.period == "initial" else next_detail,
              None if e.period == "initial" else e.done_on, "high", source)
    due = _add_months(events[-1].done_on, 12)
    period = str(due.year)
    if (kind, period) not in b.done:
        b.add(kind, period, next_title, next_detail, due, "high", source)


def _build(today: date, settings: ObligationSettings, events: Sequence[ObligationEvent]) -> list[ObligationItem]:
    b = _Builder(today, events)
    created = settings.company_created_on
    if created is not None:
        _urssaf(b, created, settings.urssaf_periodicity)
        b.add(
            "cfe_declaration", str(created.year), "CFE : déclaration initiale (1447-C-SD)",
            "À déposer avant le 31 décembre de l'année de création, par courrier au SIE ; aucune CFE due l'année de création.",
            date(created.year, 12, 31), "high", SRC_CFE,
        )
        for year in range(created.year + 1, b.horizon.year + 1):
            b.add(
                "cfe_payment", str(year), f"CFE : paiement {year}",
                "À payer au plus tard le 15 décembre. Cotisation minimum exonérée si le chiffre d'affaires de N-2 est ≤ 5 000 €.",
                date(year, 12, 15), "high", SRC_CFE,
            )
            b.add(
                "income_tax", str(year), f"Impôt sur le revenu : déclaration {year}",
                "Déclaration 2042-C-PRO. Date estimée : en ligne fin mai-début juin selon le département ; "
                "vérifier la date de l'année sur impots.gouv ; résidence fiscale à confirmer.",
                date(year, 5, 19), "low", SRC_IR,
            )
    if settings.domain_renewal_on is not None:
        due = settings.domain_renewal_on
        b.add(
            "domain_renewal", str(due.year), "Renouvellement du nom de domaine",
            "À renouveler chez le registrar avant l'échéance ; un domaine expiré coupe les démos et l'e-mail.",
            due, "high", SRC_ROADMAP, soon_days=SOON_DAYS_DOMAIN,
        )
    _chain(
        b, "key_rotation",
        initial_title="Rotation de toutes les clés avant la production",
        initial_detail=(
            "Supabase, Gemini, Apify, PageSpeed, REVALIDATE_SECRET, VAPID ; secrets GitHub SUPABASE_DB_URL et "
            "SUPABASE_SECRET_KEY."
        ),
        next_title="Rotation annuelle des clés",
        next_detail="Supabase, Gemini, Apify, PageSpeed, REVALIDATE_SECRET, VAPID, secrets GitHub (SUPABASE_DB_URL, SUPABASE_SECRET_KEY).",
        source=SRC_ROADMAP,
    )
    _chain(
        b, "legal_review",
        initial_title="Double relecture juridique avant les premiers vrais SMS et paiements",
        initial_detail="Mentions légales, confidentialité, clause art. 28, CGV : double relecture.",
        next_title="Revue annuelle des textes juridiques",
        next_detail="Relire les documents juridiques et les mettre à jour si la loi ou l'activité ont changé.",
        source=SRC_LEGAL,
    )
    for year in range(2027, b.horizon.year + 1):
        b.add(
            "rules_check", str(year), "Revérifier les dates et seuils officiels de ce calendrier (URSSAF, TVA, CFE, impôt)",
            "À faire chaque 1er janvier : les dates et seuils de ce calendrier ont été vérifiés le "
            f"{VERIFIED_ON} et peuvent changer.",
            date(year, 1, 1), "high", SRC_ROADMAP,
        )
    return b.items


def _period_year(period: str) -> int | None:
    m = re.fullmatch(r"(\d{4})-(?:T[1-4]|\d{2})", period)
    return int(m.group(1)) if m else None


def _vat(today: date, events: Sequence[ObligationEvent]) -> VatGauge:
    year = today.year
    revenue = sum(
        e.amount_cents or 0 for e in events if e.kind == "urssaf" and _period_year(e.period) == year
    )
    previous = sum(
        e.amount_cents or 0 for e in events if e.kind == "urssaf" and _period_year(e.period) == year - 1
    )
    # Art. 293 B CGI : la franchise est perdue quand le chiffre d'affaires DÉPASSE le seuil (égalité = franchise).
    level: VatLevel
    if revenue > VAT_UPPER_CENTS:
        level = "over_upper"
        verdict = "Seuil majoré dépassé : franchise perdue dès le jour du dépassement, il faut facturer la TVA."
    elif previous > VAT_BASE_CENTS:
        level = "over_base"
        verdict = (
            f"Chiffre d'affaires {year - 1} déclaré au-dessus de 37 500 € : franchise perdue depuis le 1er janvier "
            f"{year}, il faut facturer la TVA."
        )
    elif revenue > VAT_BASE_CENTS:
        level = "over_base"
        verdict = "Seuil de base dépassé : franchise perdue au 1er janvier suivant."
    elif revenue * 100 >= VAT_BASE_CENTS * VAT_WATCH_PERCENT:
        level = "watch"
        verdict = "Plus de 80 % du seuil de base : à surveiller."
    else:
        level = "ok"
        verdict = "Sous 80 % du seuil de base."
    note = (
        f"{verdict} Chiffre d'affaires {year} déclaré à l'Urssaf (décalé d'un trimestre par rapport à la réalité) : "
        "le vrai chiffre d'affaires peut déjà être plus élevé. Seuils (37 500 € / 41 250 € pour les prestations de "
        f"services) à revérifier chaque 1er janvier. Source : {SRC_VAT}"
    )
    last_period_done = any(
        e.kind == "urssaf" and e.period in (f"{year - 1}-T4", f"{year - 1}-12") for e in events
    )
    if today.month <= 2 and not last_period_done and level != "over_upper":
        note = (
            f"Attention : chiffre d'affaires {year - 1} incomplet tant que sa dernière déclaration n'est pas marquée "
            f"faite ; vérifiez qu'il ne dépasse pas 37 500 € (sinon franchise perdue au 1er janvier {year}). " + note
        )
    return VatGauge(year=year, revenue_cents=revenue, level=level, note=note)


def _sort_key(item: ObligationItem) -> tuple[int, date, str, str]:
    """En retard d'abord, puis « avant la production » (sans date), puis par échéance croissante."""
    group = 0 if item.state == "overdue" else 1 if item.state == "pending" else 2
    return (group, item.due_on or date.max, item.kind, item.period)


def compute(today: date, settings: ObligationSettings, events: Sequence[ObligationEvent]) -> ObligationsView:
    candidates = _build(today, settings, events)
    recent = today - timedelta(days=DONE_VISIBLE_DAYS)
    items = [i for i in candidates if i.state != "done" or (i.done_on is not None and i.done_on >= recent)]
    open_items = sorted((i for i in items if i.state != "done"), key=_sort_key)
    done_items = sorted((i for i in items if i.state == "done"), key=lambda i: (i.done_on or date.min, i.kind), reverse=True)
    missing: list[str] = []
    if settings.company_created_on is None:
        missing.append("Date de création de la micro-entreprise")
    if settings.domain_renewal_on is None:
        missing.append("Date d'échéance du domaine")
    return ObligationsView(
        today=today, settings=settings, items=open_items + done_items, vat=_vat(today, events), missing=missing
    )


def due_period_exists(
    today: date, settings: ObligationSettings, events: Sequence[ObligationEvent], kind: str, period: str
) -> bool:
    """Vrai si le calcul produit cette échéance (faite, en retard ou à venir dans les 400 jours)."""
    return any(i.kind == kind and i.period == period for i in _build(today, settings, events))


# --- Notification groupée du jour -------------------------------------------------------------------


def digest(view: ObligationsView) -> PushPayload | None:
    titles: list[str] = []
    for item in view.items:
        left = item.days_left
        if item.state in ("done", "pending") or left is None:
            continue
        thirty = item.kind == "domain_renewal" and left == 30
        # En retard : le lendemain de l'échéance, puis tous ensemble chaque lundi (rappel hebdomadaire groupé).
        weekly = left == -1 or (left < 0 and view.today.weekday() == 0)
        if left in (7, 1, 0) or thirty or weekly:
            titles.append(item.title)
    if view.vat.level != "ok" and view.today.day == 1:
        titles.append(f"TVA : jauge {view.vat.year} à surveiller")
    if not titles:
        return None
    body = " ; ".join(t if len(t) <= 80 else t[:79] + "…" for t in titles[:3])
    if len(titles) > 3:
        rest = len(titles) - 3
        body += f" … et {rest} autre{'s' if rest > 1 else ''}"
    return PushPayload(title=f"Obligations : {len(titles)} à traiter", body=body, url="/obligations")

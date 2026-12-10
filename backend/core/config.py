"""Configuration du backend, chargée depuis l'environnement et le `.env` racine.

Toutes les variables sont préfixées par ``VITRO_`` afin qu'une variable globale
du shell (ex. ``GEMINI_API_KEY``) ne puisse pas écraser la configuration.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

import re

from pydantic import AliasChoices, Field, HttpUrl, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# backend/core/config.py -> racine du dépôt
REPO_ROOT = Path(__file__).resolve().parents[2]


_HOSTNAME_RE = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="VITRO_",
        env_file=REPO_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",  # le .env contient aussi les variables du front
        frozen=True,
    )

    # --- Général -------------------------------------------------------------
    env: Literal["development", "production"] = "development"
    # Domaine des sites de démonstration (<slug>.<domaine>). Ancien nom accepté : VITRO_ROOT_DOMAIN.
    # Avec un alias, le préfixe d'environnement n'est pas appliqué : les noms complets sont donnés.
    preview_base_domain: str = Field(
        default="vitrino.test",
        validation_alias=AliasChoices("VITRO_PREVIEW_BASE_DOMAIN", "VITRO_ROOT_DOMAIN"),
    )
    brand_name: str = Field(default="Vitrino", min_length=1, max_length=40)
    marketing_domain: str | None = None  # vide = même domaine que les démos
    site_template_url: HttpUrl = HttpUrl("http://localhost:3000")
    dashboard_origin: HttpUrl = HttpUrl("http://localhost:3001")

    # --- Supabase (obligatoire) ---------------------------------------------
    supabase_url: HttpUrl
    supabase_secret_key: SecretStr

    # --- Gemini (obligatoire) -----------------------------------------------
    gemini_api_key: SecretStr
    gemini_model: str = "gemini-3.8-flash"
    # Tarifs USD / million de tokens, pour estimer le coût de chaque appel (suivi financier).
    # Valeurs prudentes (hors promotion) : à ajuster sur la page de tarifs Gemini.
    gemini_input_usd_per_m: float = Field(default=1.50, ge=0)
    gemini_output_usd_per_m: float = Field(default=7.50, ge=0)  # tokens de réflexion inclus

    # --- Hunter ---------------------------------------------------------------
    apify_api_token: SecretStr | None = None
    apify_gmaps_actor_id: str = "compass/crawler-google-places"
    pagespeed_api_key: SecretStr | None = None
    pagespeed_max_score: int = Field(default=35, ge=0, le=100)
    hunter_max_charge_usd: float = Field(default=0.50, gt=0, le=10)  # plafond Apify par recherche

    # --- Stockage des photos (bucket public Supabase Storage) ---------------------
    site_media_bucket: str = "site-media"

    # --- Stripe ---------------------------------------------------------------
    stripe_secret_key: SecretStr | None = None
    stripe_webhook_secret: SecretStr | None = None

    # --- WhatsApp Cloud API ---------------------------------------------------
    whatsapp_access_token: SecretStr | None = None
    whatsapp_phone_number_id: str | None = None
    whatsapp_verify_token: SecretStr | None = None
    whatsapp_app_secret: SecretStr | None = None

    # --- Outreach -------------------------------------------------------------
    outreach_sender_name: str = Field(default="Alex", min_length=1, max_length=40)  # signature des messages

    # --- API pour le dashboard -------------------------------------------------
    # Secret partagé : seul le dashboard (côté serveur) peut appeler l'API.
    dashboard_api_secret: SecretStr | None = None
    # Secret distinct pour le site-template (routes /merchant/* seulement) ; ni le QG ni ce secret ne s'échangent.
    merchant_api_secret: SecretStr | None = None
    # Plafond de dépenses API (Apify + Gemini) par jour, toutes missions confondues.
    daily_budget_usd: float = Field(default=1.0, gt=0, le=50)

    # --- Domaines clients -----------------------------------------------------
    # Cible du CNAME que le commerçant crée pour www.<son-domaine> (hostname, sans point final).
    custom_domain_cname_target: str | None = None
    # Cloudflare for SaaS : jeton limité à la zone (permission « SSL and Certificates : Edit ») et identifiant de la
    # zone (32 caractères hexadécimaux). Les deux absents : certificats à créer à la main dans Cloudflare.
    cloudflare_api_token: SecretStr | None = None
    cloudflare_zone_id: str | None = None

    # --- Notifications Web Push (étape 45) --------------------------------------
    # Paire VAPID (scripts/generate_vapid_keys.py). Sujet : « mailto:… » ou URL https, fourni par l'environnement
    # (jamais en dur). Une valeur manquante désactive l'envoi, sans erreur.
    vapid_public_key: str | None = None
    vapid_private_key: SecretStr | None = None
    vapid_subject: str | None = None
    push_poll_seconds: int = Field(default=60, ge=10, le=3600)

    # --- E-mail au commerçant (demandes de devis, API HTTP de Resend) --------------
    # Fonction active si et seulement si les deux valeurs sont renseignées ; ex. « Vitrino <devis@mail.vitrino.test> ».
    resend_api_key: SecretStr | None = None
    quote_email_from: str | None = None

    # --- Revalidation ISR -----------------------------------------------------
    revalidate_secret: SecretStr | None = None

    @field_validator("custom_domain_cname_target", mode="before")
    @classmethod
    def _check_cname_target(cls, value: object) -> str | None:
        if value is None:
            return None
        if not isinstance(value, str):
            raise ValueError("VITRO_CUSTOM_DOMAIN_CNAME_TARGET doit être un nom d'hôte")
        host = value.strip().lower()
        if not host:
            return None
        if host.endswith("."):
            raise ValueError("VITRO_CUSTOM_DOMAIN_CNAME_TARGET : sans point final")
        if len(host) > 253 or not _HOSTNAME_RE.fullmatch(host):
            raise ValueError("VITRO_CUSTOM_DOMAIN_CNAME_TARGET doit être un nom d'hôte valide (ex. cname.exemple.fr)")
        return host

    @field_validator("cloudflare_zone_id", mode="before")
    @classmethod
    def _check_zone_id(cls, value: object) -> str | None:
        if value is None:
            return None
        if not isinstance(value, str):
            raise ValueError("VITRO_CLOUDFLARE_ZONE_ID doit être une chaîne")
        zone = value.strip().lower()
        if not zone:
            return None
        if not re.fullmatch(r"[0-9a-f]{32}", zone):
            raise ValueError("VITRO_CLOUDFLARE_ZONE_ID : 32 caractères hexadécimaux (Cloudflare → la zone → Overview)")
        return zone

    @property
    def custom_hostnames_enabled(self) -> bool:
        """Certificats des domaines clients automatiques : jeton Cloudflare et identifiant de zone renseignés."""
        token = self.cloudflare_api_token.get_secret_value().strip() if self.cloudflare_api_token else ""
        return bool(token and self.cloudflare_zone_id)

    @property
    def push_enabled(self) -> bool:
        """Envoi Web Push possible : clés VAPID renseignées et sujet valide (« mailto:… » ou « https://… »)."""
        # Formats attendus (base64url sans « = ») : clé publique P-256 non compressée = 87 caractères,
        # clé privée brute = 43. Une clé mal copiée désactive l'envoi au lieu d'échouer sur l'appareil.
        private = self.vapid_private_key.get_secret_value().strip() if self.vapid_private_key else ""
        return bool(
            re.fullmatch(r"[A-Za-z0-9_-]{87}", (self.vapid_public_key or "").strip())
            and re.fullmatch(r"[A-Za-z0-9_-]{43}", private)
            and (self.vapid_subject or "").strip().startswith(("mailto:", "https://"))
        )

    @property
    def quote_email_enabled(self) -> bool:
        """Envoi des demandes de devis par e-mail possible : clé Resend et expéditeur renseignés."""
        key = self.resend_api_key.get_secret_value().strip() if self.resend_api_key else ""
        return bool(key and (self.quote_email_from or "").strip())

    @property
    def effective_marketing_domain(self) -> str:
        """Domaine de la vitrine de la marque ; retombe sur le domaine des démos si non défini."""
        return (self.marketing_domain or "").strip() or self.preview_base_domain

    @property
    def brand_token(self) -> str:
        """Nom de marque sans espaces (User-Agent, identifiants)."""
        return "".join(self.brand_name.split())

    def demo_url(self, slug: str) -> str:
        """URL publique du site de démonstration d'un commerçant."""
        return f"https://{slug}.{self.preview_base_domain}"


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Instance unique, validée au premier appel (erreur explicite si clé manquante)."""
    return Settings()  # type: ignore[call-arg]  # champs requis lus depuis l'env


def config_issues(settings: Settings) -> list[str]:
    """Variables oubliées dont une valeur par défaut est appliquée en silence (aucune n'est obligatoire).

    « Non défini » = absent de ``model_fields_set`` (vrai aussi pour l'alias VITRO_ROOT_DOMAIN).
    """
    issues: list[str] = []
    if "preview_base_domain" not in settings.model_fields_set or not settings.preview_base_domain.strip():
        issues.append(
            f"VITRO_PREVIEW_BASE_DOMAIN non défini : valeur par défaut « {settings.preview_base_domain} » utilisée"
        )
    if "brand_name" not in settings.model_fields_set or not settings.brand_name.strip():
        issues.append(f"VITRO_BRAND_NAME non défini : valeur par défaut « {settings.brand_name} » utilisée")
    if settings.revalidate_secret is None or not settings.revalidate_secret.get_secret_value().strip():
        issues.append("VITRO_REVALIDATE_SECRET absent : revalidation du site impossible")
    if settings.custom_domain_cname_target is None:
        issues.append("VITRO_CUSTOM_DOMAIN_CNAME_TARGET absent : guide de branchement sans cible")
    return issues

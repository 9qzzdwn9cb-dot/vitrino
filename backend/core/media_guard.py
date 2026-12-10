"""Garde-fou d'écriture : un ``site_config`` enregistré en base ne contient que des images du bucket ``site-media``.

Règle (CLAUDE.md §7) : les photos sont toujours copiées dans notre stockage, jamais hotlinkées. Le schéma
``SiteConfig`` reste permissif (lecture des anciennes configs) ; ce contrôle est appelé juste avant chaque écriture.
Seuls les champs qui sont des images affichées sont contrôlés (pas la carte Google, les liens de réservation, etc.).
"""

from __future__ import annotations

from typing import Any

from core.config import get_settings
from schemas.site_config import SiteConfig


class ExternalImageError(ValueError):
    """Le site_config référence des images hors du bucket public ``site-media``."""

    def __init__(self, urls: list[str]) -> None:
        self.urls = urls
        super().__init__(
            "Images externes refusées (elles doivent être copiées dans site-media) : " + ", ".join(urls)
        )


def site_media_prefix() -> str:
    """Préfixe public du bucket (même construction que ``SupabaseMediaStore.put``)."""
    settings = get_settings()
    return f"{str(settings.supabase_url).rstrip('/')}/storage/v1/object/public/{settings.site_media_bucket}/"


def _get(node: Any, camel: str, snake: str) -> Any:
    if not isinstance(node, dict):
        return None
    return node[camel] if camel in node else node.get(snake)


def external_images(
    config: SiteConfig | dict[str, Any], allowed_prefix: str, allowed_urls: frozenset[str] = frozenset()
) -> list[str]:
    """URLs des champs image hors ``allowed_prefix`` (ordre d'apparition, sans doublon).

    ``allowed_urls`` : URLs exactes tolérées (images d'illustration de repli connues), comparaison stricte."""
    data: dict[str, Any] = (
        config.model_dump(mode="json", by_alias=True) if isinstance(config, SiteConfig) else config
    )
    candidates: list[Any] = [_get(_get(data, "hero", "hero"), "heroImage", "hero_image")]
    services = _get(data, "servicesOrMenu", "services_or_menu")
    if isinstance(services, list):
        candidates += [item.get("image") for item in services if isinstance(item, dict)]
    gallery = data.get("gallery")
    if isinstance(gallery, list):
        candidates += [item.get("url") for item in gallery if isinstance(item, dict)]

    found: list[str] = []
    for url in candidates:
        if isinstance(url, str) and url and not url.startswith(allowed_prefix) and url not in allowed_urls and url not in found:
            found.append(url)
    return found


def image_urls(config: SiteConfig | dict[str, Any] | None) -> frozenset[str]:
    """Toutes les URLs d'image d'un site_config (pour tolérer celles déjà en base lors d'une modification)."""
    if not config:
        return frozenset()
    return frozenset(external_images(config, allowed_prefix="\x00"))  # préfixe impossible : tout est « externe »


def assert_site_media_only(
    config: SiteConfig | dict[str, Any], allowed_urls: frozenset[str] = frozenset()
) -> None:
    """Lève ``ExternalImageError`` si une image n'est pas dans le bucket ``site-media`` du projet."""
    urls = external_images(config, site_media_prefix(), allowed_urls)
    if urls:
        raise ExternalImageError(urls)

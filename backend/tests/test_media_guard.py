"""Garde-fou d'écriture : seules les images du bucket site-media (ou un repli connu) sont acceptées."""

from __future__ import annotations

from typing import Any

import pytest

from agents.copywriter import DEFAULT_HERO_IMAGE, FALLBACK_HERO_IMAGES
from agents.concierge import SupabaseConciergeRepository
from core.config import get_settings
from core.media_guard import ExternalImageError, assert_site_media_only, external_images, site_media_prefix

UNSPLASH = "https://images.unsplash.com/photo-123?w=800"
GOOGLE = "https://lh3.googleusercontent.com/p/abc"
FALLBACKS = frozenset({*FALLBACK_HERO_IMAGES.values(), DEFAULT_HERO_IMAGE})


def _config(hero: str, service_image: str | None = None, gallery: list[str] | None = None) -> dict[str, Any]:
    return {
        "hero": {"heroImage": hero},
        "servicesOrMenu": [{"name": "Pain", "image": service_image}],
        "gallery": [{"url": u, "alt": "x"} for u in gallery or []],
        "practicalInfo": {"googleMapsEmbedUrl": "https://www.google.com/maps/embed?pb=1"},
        "heroCtaLink": "https://www.planity.com/x",
    }


def test_site_media_prefix_uses_settings() -> None:
    s = get_settings()
    assert site_media_prefix() == f"{str(s.supabase_url).rstrip('/')}/storage/v1/object/public/{s.site_media_bucket}/"


def test_site_media_urls_and_google_map_accepted() -> None:
    ok = site_media_prefix() + "a/hero.webp"
    cfg = _config(ok, ok, [ok])
    assert external_images(cfg, site_media_prefix()) == []
    assert_site_media_only(cfg)


def test_config_without_image_is_ok() -> None:
    assert external_images({"hero": {}, "servicesOrMenu": [{"name": "x"}]}, site_media_prefix()) == []
    assert external_images({}, site_media_prefix()) == []


@pytest.mark.parametrize("field", ["hero", "service", "gallery"])
@pytest.mark.parametrize("url", [UNSPLASH, GOOGLE])
def test_external_refused_in_each_image_field(field: str, url: str) -> None:
    ok = site_media_prefix() + "h.webp"
    cfg = _config(
        url if field == "hero" else ok,
        url if field == "service" else None,
        [ok, url] if field == "gallery" else [ok],
    )
    assert external_images(cfg, site_media_prefix()) == [url]
    with pytest.raises(ExternalImageError) as exc:
        assert_site_media_only(cfg)
    assert exc.value.urls == [url]


def test_snake_case_keys_checked() -> None:
    cfg = {"hero": {"hero_image": UNSPLASH}, "services_or_menu": [{"image": GOOGLE}]}
    assert external_images(cfg, site_media_prefix()) == [UNSPLASH, GOOGLE]


def test_known_fallback_accepted_but_other_unsplash_refused() -> None:
    known = FALLBACK_HERO_IMAGES["boulangerie"]
    assert_site_media_only(_config(known), FALLBACKS)
    with pytest.raises(ExternalImageError):
        assert_site_media_only(_config(UNSPLASH), FALLBACKS)
    with pytest.raises(ExternalImageError):
        assert_site_media_only(_config(known))  # sans liste blanche : refusé


class _Table:
    def __init__(self, db: _Db) -> None:
        self._db = db
        self._reading = False

    def select(self, *_: Any) -> _Table:
        self._reading = True
        return self

    def limit(self, *_: Any) -> _Table:
        return self

    def update(self, *_: Any, **__: Any) -> _Table:
        self._db.writes += 1
        return self

    def eq(self, *_: Any) -> _Table:
        return self

    async def execute(self) -> Any:
        class _Res:
            data = [{"site_config": self._db.current}] if self._reading else None
        return _Res()


class _Db:
    def __init__(self, current: dict[str, Any] | None = None) -> None:
        self.writes = 0
        self.current = current

    def table(self, _name: str) -> _Table:
        return _Table(self)


async def test_concierge_write_refused_without_db_call() -> None:
    db = _Db()
    repo = SupabaseConciergeRepository(db)  # type: ignore[arg-type]
    with pytest.raises(ExternalImageError):
        await repo.write_site_config("b", _config(UNSPLASH))
    assert db.writes == 0
    await repo.write_site_config("b", _config(site_media_prefix() + "h.webp"))
    assert db.writes == 1


async def test_concierge_tolerates_images_already_in_base_and_known_fallback() -> None:
    """Relecture : une ancienne démo (image externe déjà en base) reste modifiable par le Concierge."""
    from agents.copywriter import DEFAULT_HERO_IMAGE

    old = "https://lh3.googleusercontent.com/ancienne.jpg"
    repo = SupabaseConciergeRepository(_Db(current=_config(old)))  # type: ignore[arg-type]
    await repo.write_site_config("b", _config(old))  # modification sans rapport : acceptée
    await repo.write_site_config("b", _config(DEFAULT_HERO_IMAGE))  # image de secours connue : acceptée
    with pytest.raises(ExternalImageError):
        await repo.write_site_config("b", _config("https://images.unsplash.com/nouvelle"))  # nouvelle externe

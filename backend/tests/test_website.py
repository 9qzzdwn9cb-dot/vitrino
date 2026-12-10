"""Récupération sûre (SSRF, tailles, robots) et analyse HTML de l'ancien site."""

from __future__ import annotations

from typing import Any

import httpx
import pytest

from core.config import get_settings
from integrations.website import (
    MAX_HTML_BYTES,
    UnsafeUrlError,
    WebFetcher,
    WebFetchError,
    choose_internal_pages,
    collect_image_candidates,
    crawl_site,
    is_candidate_image_url,
    parse_page,
)

PUBLIC_IP = "93.184.216.34"


async def public_resolver(host: str, port: int) -> list[str]:
    return [PUBLIC_IP]


def make_fetcher(handler: httpx.MockTransport | None = None, resolver=public_resolver) -> WebFetcher:  # type: ignore[no-untyped-def]
    transport = handler or httpx.MockTransport(lambda request: httpx.Response(200, text="x"))
    return WebFetcher(httpx.AsyncClient(transport=transport, follow_redirects=False), resolver)


def html_response(body: str, status: int = 200) -> httpx.Response:
    return httpx.Response(status, text=body, headers={"content-type": "text/html; charset=utf-8"})


# --- SSRF ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1/",
        "http://10.0.0.1/",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]/",
        "http://192.168.1.10/",
        "http://localhost/",  # résolu vers 127.0.0.1 par le résolveur ci-dessous
        "http://exemple.fr:8080/",
        "ftp://exemple.fr/",
        "file:///etc/passwd",
        "http://user:pass@exemple.fr/",
        "http://[::ffff:127.0.0.1]/",  # IPv4 mappée
        "http://2130706433/",  # IP décimale = 127.0.0.1
        "http://0x7f.0.0.1/",
        "http://[64:ff9b::7f00:1]/",  # NAT64
        "http://[2002:7f00:1::]/",  # 6to4
        "http://[bad/",  # hôte invalide
        "http:///sans-hote",
    ],
)
async def test_unsafe_urls_are_refused_without_any_request(url: str) -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return html_response("ok")

    async def resolver(host: str, port: int) -> list[str]:
        return ["127.0.0.1"] if host == "localhost" else [PUBLIC_IP]

    fetcher = make_fetcher(httpx.MockTransport(handler), resolver)
    with pytest.raises(UnsafeUrlError):
        await fetcher.get(url, "html")
    assert calls == []


async def test_hostname_resolving_to_private_ip_is_refused() -> None:
    async def resolver(host: str, port: int) -> list[str]:
        return [PUBLIC_IP, "10.1.2.3"]  # une seule adresse privée suffit à refuser

    with pytest.raises(UnsafeUrlError):
        await make_fetcher(resolver=resolver).get("https://piege.example/", "html")


async def test_redirect_to_private_ip_is_refused() -> None:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(302, headers={"location": "http://169.254.169.254/latest/"})

    with pytest.raises(UnsafeUrlError):
        await make_fetcher(httpx.MockTransport(handler)).get("https://exemple.fr/", "html")
    assert seen == ["https://93.184.216.34/"]  # IP épinglée ; la 2e cible n'est jamais jointe


async def test_redirects_are_followed_manually_and_capped() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/a":
            return httpx.Response(301, headers={"location": "/b"})
        if request.url.path == "/b":
            return html_response("fin")
        return httpx.Response(302, headers={"location": str(request.url) + "x"})

    fetched = await make_fetcher(httpx.MockTransport(handler)).get("https://exemple.fr/a", "html")
    assert fetched.url == "https://exemple.fr/b" and fetched.content == b"fin"

    with pytest.raises(WebFetchError, match="redirections"):
        await make_fetcher(httpx.MockTransport(handler)).get("https://exemple.fr/loop", "html")


async def test_standard_ports_are_accepted() -> None:
    fetcher = make_fetcher(httpx.MockTransport(lambda r: html_response("ok")))
    assert (await fetcher.get("https://exemple.fr:443/", "html")).content == b"ok"
    assert (await fetcher.get("http://exemple.fr:80/", "html")).content == b"ok"


# --- Tailles et types ------------------------------------------------------------


async def test_html_size_limit_streaming_abort() -> None:
    big = "a" * (MAX_HTML_BYTES + 10)
    fetcher = make_fetcher(httpx.MockTransport(lambda r: html_response(big)))
    with pytest.raises(WebFetchError, match="volumineux"):
        await fetcher.get("https://exemple.fr/", "html")


async def test_image_size_limit_and_content_types() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/big.jpg":
            return httpx.Response(200, content=b"x" * (8 * 1024 * 1024 + 1), headers={"content-type": "image/jpeg"})
        if request.url.path == "/ok.jpg":
            return httpx.Response(200, content=b"x" * 100, headers={"content-type": "image/jpeg"})
        return html_response("<html></html>")

    fetcher = make_fetcher(httpx.MockTransport(handler))
    with pytest.raises(WebFetchError, match="volumineux"):
        await fetcher.get("https://exemple.fr/big.jpg", "image")
    assert (await fetcher.get("https://exemple.fr/ok.jpg", "image")).content_type == "image/jpeg"
    with pytest.raises(WebFetchError, match="Type de contenu"):
        await fetcher.get("https://exemple.fr/page", "image")  # une page HTML n'est pas une image
    with pytest.raises(WebFetchError, match="Type de contenu"):
        await fetcher.get("https://exemple.fr/ok.jpg", "html")


async def test_http_error_status_raises() -> None:
    fetcher = make_fetcher(httpx.MockTransport(lambda r: httpx.Response(404, text="no")))
    with pytest.raises(WebFetchError, match="404"):
        await fetcher.get("https://exemple.fr/", "html")


async def test_user_agent_is_sent() -> None:
    agents: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        agents.append(request.headers["user-agent"])
        return html_response("ok")

    await make_fetcher(httpx.MockTransport(handler)).get("https://exemple.fr/", "html")
    # Le domaine et la marque viennent de la configuration (.env) : pas de domaine en dur dans le test.
    settings = get_settings()
    assert agents == [f"Mozilla/5.0 (compatible; {settings.brand_token}Bot/1.0; +https://{settings.effective_marketing_domain})"]


# --- robots.txt et exploration -------------------------------------------------------

HOME = """<html><head><title>x</title><meta property="og:image" content="/img/og.jpg"></head><body>
<nav><a href="/carte">Notre carte</a> <a href="/mentions-legales">Mentions légales</a>
<a href="/contact">Contact</a> <a href="/galerie-photos">Galerie</a> <a href="/panier">Panier</a>
<a href="https://autre.fr/carte">Externe</a> <a href="#haut">Haut</a> <a href="mailto:a@b.fr">Mail</a>
<a href="/blog/actu">Blog</a> <a href="/tarifs.pdf">Tarifs</a> <a href="/nos-services">Nos services</a></nav>
<p>Bienvenue chez nous, boulangerie artisanale depuis toujours.</p></body></html>"""


def site_handler(robots: str | None, pages_read: list[str]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/robots.txt":
            return httpx.Response(200, text=robots, headers={"content-type": "text/plain"}) if robots is not None \
                else httpx.Response(404)
        pages_read.append(path)
        return html_response(HOME if path == "/" else f"<html><body><p>Page {path}</p></body></html>")

    return httpx.MockTransport(handler)


async def test_crawl_reads_home_and_relevant_internal_pages_only() -> None:
    read: list[str] = []
    crawl = await crawl_site(make_fetcher(site_handler(None, read)), "https://www.exemple.fr/")
    assert read[0] == "/" and sorted(read[1:]) == ["/carte", "/galerie-photos", "/nos-services"]  # triées par score
    assert len(crawl.pages) == 4 and crawl.errors == []


async def test_robots_disallow_blocks_pages_but_unreachable_robots_allows() -> None:
    read: list[str] = []
    robots = "User-agent: *\nDisallow: /carte\n"
    crawl = await crawl_site(make_fetcher(site_handler(robots, read)), "https://exemple.fr/")
    assert "/carte" not in read and "/galerie-photos" in read
    assert any("robots" in e for e in crawl.errors)

    read.clear()
    crawl = await crawl_site(make_fetcher(site_handler(None, read)), "https://exemple.fr/")  # robots.txt en 404
    assert "/carte" in read

    read.clear()
    blocked = await crawl_site(make_fetcher(site_handler("User-agent: VitrinoBot\nDisallow: /\n", read)),
                               "https://exemple.fr/")
    assert read == [] and blocked.pages == [] and blocked.errors


async def test_unreachable_site_gives_error_not_exception() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("boom")

    crawl = await crawl_site(make_fetcher(httpx.MockTransport(handler)), "https://exemple.fr/")
    assert crawl.pages == [] and crawl.errors


def test_internal_page_choice_ignores_www_and_limits_to_four() -> None:
    links = "".join(f'<a href="/menu-{i}">menu {i}</a>' for i in range(8))
    home = parse_page(f'<a href="https://exemple.fr/produits">p</a>{links}', "https://www.exemple.fr/")
    chosen = choose_internal_pages(home)
    assert len(chosen) == 4
    assert "https://exemple.fr/produits" in chosen or any("menu" in c for c in chosen)


def test_carte_is_not_excluded_as_cart() -> None:
    home = parse_page('<a href="/la-carte">La carte</a><a href="/cart">x</a><a href="/panier">y</a>', "https://e.fr/")
    assert choose_internal_pages(home) == ["https://e.fr/la-carte"]


# --- Analyse HTML ---------------------------------------------------------------------


def test_parse_page_extracts_images_links_and_visible_text() -> None:
    html = """<html><head><meta property="og:image" content="https://cdn.exemple.fr/og.jpg">
    <style>.x{color:red}</style></head><body>
    <img src="/a.jpg" alt="Pain  au levain">
    <img data-src="lazy.jpg" srcset="small.jpg 300w, big.jpg 1200w, mid.jpg 600w">
    <img data-lazy-src="/l.jpg">
    <picture><source srcset="/p1.webp 1x, /p2.webp 2x"><img src="/fallback.jpg"></picture>
    <div style="background-image:url('/bg.jpg')">Texte <b>visible</b></div>
    <script>var secret = 1;</script><noscript>caché</noscript><svg><text>svg</text></svg>
    <a href="/menu">Notre   menu</a>
    </body></html>"""
    page = parse_page(html, "https://exemple.fr/dir/")
    urls = [i.url for i in page.images]
    assert "https://cdn.exemple.fr/og.jpg" in urls
    assert "https://exemple.fr/a.jpg" in urls
    assert "https://exemple.fr/dir/lazy.jpg" in urls
    assert "https://exemple.fr/dir/big.jpg" in urls and "https://exemple.fr/dir/small.jpg" not in urls
    assert "https://exemple.fr/l.jpg" in urls
    assert "https://exemple.fr/p2.webp" in urls and "https://exemple.fr/p1.webp" not in urls
    assert "https://exemple.fr/bg.jpg" in urls
    assert next(i for i in page.images if i.url.endswith("/a.jpg")).alt == "Pain au levain"
    assert "Texte visible" in page.text and "secret" not in page.text and "caché" not in page.text
    assert "svg" not in page.text and "color:red" not in page.text
    assert [(link.url, link.text) for link in page.links] == [("https://exemple.fr/menu", "Notre menu")]


def test_image_url_filters() -> None:
    bad = [
        "data:image/png;base64,AAAA", "https://e.fr/a.svg", "https://e.fr/a.gif", "https://e.fr/favicon.ico",
        "https://e.fr/img/logo-site.png", "https://e.fr/icon-phone.png", "https://e.fr/sprite.png",
        "https://e.fr/avatar.jpg", "https://e.fr/pixel.png", "https://e.fr/placeholder.jpg",
        "https://e.fr/badge.png", "https://e.fr/flag-fr.png", "https://e.fr/visa.png", "https://e.fr/paypal.png",
        "https://e.fr/mastercard.png", "https://www.facebook.com/tr?id=1", "https://www.google-analytics.com/c.png",
        "https://stats.g.doubleclick.net/x.png", "https://e.fr/payment-methods.jpg",
    ]
    for url in bad:
        assert not is_candidate_image_url(url), url
    assert is_candidate_image_url("https://e.fr/uploads/pain.jpg")


def test_candidates_are_deduplicated_keeping_first_non_empty_alt() -> None:
    page = parse_page('<img src="/a.jpg"><img src="/a.jpg" alt="Un pain"><img src="/logo.png"><img src="/b.jpg">',
                      "https://e.fr/")
    candidates = collect_image_candidates([page])
    assert [(c.url, c.alt) for c in candidates] == [("https://e.fr/a.jpg", "Un pain"), ("https://e.fr/b.jpg", None)]


# --- Épinglage de l'IP validée (anti DNS-rebinding) -------------------------------------


async def test_request_goes_to_validated_ip_with_original_host_and_sni() -> None:
    seen: list[tuple[str, str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.url.host, request.headers["host"], request.extensions.get("sni_hostname")))
        return html_response("ok")

    resolutions: list[str] = []

    async def resolver(host: str, port: int) -> list[str]:
        resolutions.append(host)
        return [PUBLIC_IP]

    fetcher = make_fetcher(httpx.MockTransport(handler), resolver)
    await fetcher.get("https://exemple.fr/page", "html")
    await fetcher.get("http://exemple.fr:80/", "html")
    assert seen == [(PUBLIC_IP, "exemple.fr", "exemple.fr"), (PUBLIC_IP, "exemple.fr", None)]
    assert resolutions == ["exemple.fr", "exemple.fr"]


async def test_ipv6_is_bracketed_and_nonstandard_port_kept_in_host_header() -> None:
    seen: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((str(request.url), request.headers["host"]))
        return html_response("ok")

    async def resolver(host: str, port: int) -> list[str]:
        return ["2606:4700::1111"]

    await make_fetcher(httpx.MockTransport(handler), resolver).get("http://exemple.fr:443/x", "html")
    assert seen == [("http://[2606:4700::1111]:443/x", "exemple.fr:443")]


async def test_relative_redirect_is_resolved_against_original_url_and_revalidated() -> None:
    hosts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        hosts.append(request.headers["host"] + request.url.path)
        if request.url.path == "/a":
            return httpx.Response(302, headers={"location": "/b"})
        return html_response("ok")

    await make_fetcher(httpx.MockTransport(handler)).get("https://exemple.fr/a", "html")
    assert hosts == ["exemple.fr/a", "exemple.fr/b"]


async def test_dns_and_url_errors_become_web_fetch_errors() -> None:
    async def bad_dns(host: str, port: int) -> list[str]:
        raise UnicodeError("label trop long")

    with pytest.raises(WebFetchError):
        await make_fetcher(resolver=bad_dns).get("https://exemple.fr/", "html")

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.InvalidURL("bad")

    with pytest.raises(WebFetchError):
        await make_fetcher(httpx.MockTransport(handler)).get("https://exemple.fr/", "html")

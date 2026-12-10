"""Client Resend : en-têtes, retries, erreurs typées (httpx.MockTransport, aucun appel réseau)."""

from __future__ import annotations

import json

import httpx
import pytest

from integrations import resend_email as rs
from integrations.resend_email import ResendError, send_email


@pytest.fixture(autouse=True)
def _no_sleep(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fast(_: float) -> None:
        return None

    monkeypatch.setattr(rs.asyncio, "sleep", fast)


async def _send(handler: httpx.MockTransport, **kw: object) -> None:
    async with httpx.AsyncClient(transport=handler) as client:
        await send_email(client, "re_secret", sender="A <a@x.test>", to="b@y.test", subject="S", text="t", html="<p>t</p>",
                         idempotency_key="quote-1", **kw)  # type: ignore[arg-type]


async def test_success_headers_and_body() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"id": "x"})

    await _send(httpx.MockTransport(handler), reply_to="v@z.test")
    req = seen[0]
    assert str(req.url) == "https://api.resend.com/emails"
    assert req.headers["Authorization"] == "Bearer re_secret"
    assert req.headers["Idempotency-Key"] == "quote-1"
    body = json.loads(req.content)
    assert body == {"from": "A <a@x.test>", "to": ["b@y.test"], "subject": "S", "text": "t", "html": "<p>t</p>",
                    "reply_to": "v@z.test"}


async def test_reply_to_absent() -> None:
    bodies: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(200, json={})

    await _send(httpx.MockTransport(handler))
    assert "reply_to" not in bodies[0]


async def test_429_then_success() -> None:
    calls: list[int] = []

    def handler(_: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(429 if len(calls) == 1 else 200, json={})

    await _send(httpx.MockTransport(handler))
    assert len(calls) == 2


async def test_400_not_retried() -> None:
    calls: list[int] = []

    def handler(_: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(400, json={"message": "bad b@y.test"})

    with pytest.raises(ResendError) as info:
        await _send(httpx.MockTransport(handler))
    assert len(calls) == 1
    assert info.value.status_code == 400 and info.value.retryable is False
    assert "b@y.test" not in str(info.value)


async def test_5xx_gives_up_after_three() -> None:
    calls: list[int] = []

    def handler(_: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(503)

    with pytest.raises(ResendError) as info:
        await _send(httpx.MockTransport(handler))
    assert len(calls) == 3
    assert info.value.status_code == 503 and info.value.retryable is True


async def test_timeout_is_retryable_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    with pytest.raises(ResendError) as info:
        await _send(httpx.MockTransport(handler))
    assert info.value.retryable is True and info.value.status_code is None

"""search_places arrête le run Apify quand l'attente est interrompue."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from integrations import apify_maps
from integrations.apify_maps import search_places


class FakeRun:
    def __init__(self, client: FakeClient) -> None:
        self.c = client

    async def wait_for_finish(self, **_: Any) -> dict[str, Any]:
        return await self.c.wait()

    async def abort(self, **_: Any) -> dict[str, Any]:
        self.c.aborted += 1
        if self.c.abort_mode == "fail":
            raise RuntimeError("abort KO")
        if self.c.abort_mode == "hang":
            await asyncio.sleep(30)
        return {}

    async def get(self) -> dict[str, Any]:
        return {"id": "run1", "usageTotalUsd": 0.01}


class FakeActor:
    def __init__(self, client: FakeClient) -> None:
        self.c = client

    async def start(self, **kwargs: Any) -> dict[str, Any]:
        self.c.start_kwargs = kwargs
        return {"id": "run1", "status": "READY"}


class FakeDataset:
    async def list_items(self) -> Any:
        return type("R", (), {"items": []})()


class FakeClient:
    def __init__(self, mode: str = "ok", abort_mode: str = "ok") -> None:
        self.mode, self.abort_mode, self.aborted = mode, abort_mode, 0
        self.start_kwargs: dict[str, Any] = {}

    async def wait(self) -> dict[str, Any]:
        if self.mode == "hang":
            await asyncio.sleep(30)
        if self.mode == "error":
            raise ConnectionError("réseau")
        return {"id": "run1", "status": "SUCCEEDED", "defaultDatasetId": "ds"}

    def actor(self, _: str) -> FakeActor:
        return FakeActor(self)

    def run(self, _: str) -> FakeRun:
        return FakeRun(self)

    def dataset(self, _: str) -> FakeDataset:
        return FakeDataset()


async def search(client: FakeClient) -> Any:
    return await search_places(token="t", actor_id="a", query="q", location="l", max_places=1, client=client)


async def test_success_does_not_abort() -> None:
    client = FakeClient()
    result = await search(client)
    assert result.run_id == "run1" and client.aborted == 0
    assert client.start_kwargs["timeout_secs"] == 900 and "max_total_charge_usd" in client.start_kwargs


async def test_abort_on_cancellation_by_timeout() -> None:
    client = FakeClient(mode="hang")
    with pytest.raises(TimeoutError):
        async with asyncio.timeout(0.05):
            await search(client)
    assert client.aborted == 1


async def test_cancelled_error_is_reraised() -> None:
    client = FakeClient(mode="hang")
    task = asyncio.create_task(search(client))
    await asyncio.sleep(0.05)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert client.aborted == 1


async def test_abort_on_exception_during_wait() -> None:
    client = FakeClient(mode="error")
    with pytest.raises(ConnectionError):
        await search(client)
    assert client.aborted == 1


async def test_failing_abort_keeps_original_exception() -> None:
    client = FakeClient(mode="error", abort_mode="fail")
    with pytest.raises(ConnectionError):
        await search(client)
    assert client.aborted == 1


async def test_hanging_abort_does_not_block(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(apify_maps, "ABORT_TIMEOUT_SECS", 0.1)
    client = FakeClient(mode="error", abort_mode="hang")
    with pytest.raises(ConnectionError):
        await asyncio.wait_for(search(client), 2)
    assert client.aborted == 1

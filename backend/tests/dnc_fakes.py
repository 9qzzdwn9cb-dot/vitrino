"""Faux client Supabase pour la liste d'opposition hachée (migration 020) : ``rpc("dnc_digests")`` renvoie
``sha256(kind:value)`` (64 hexadécimaux), comme la vraie RPC renvoie un HMAC."""

from __future__ import annotations

import hashlib
from typing import Any


def fake_digest(kind: str, value: str) -> str:
    return hashlib.sha256(f"{kind}:{value}".encode()).hexdigest()


def digest_row(**values: str | None) -> dict[str, Any]:
    """Ligne do_not_contact telle que stockée : chaque colonne fournie est hachée (``reason`` reste en clair)."""
    return {k: (v if k == "reason" or v is None else fake_digest(k, v)) for k, v in values.items()}


class RpcCall:
    def __init__(self, db: "RpcMixin", name: str, params: dict[str, Any]) -> None:
        self.db, self.name, self.params = db, name, params

    async def execute(self) -> Any:
        self.db.rpc_calls.append((self.name, self.params))
        if self.db.rpc_error is not None:
            raise self.db.rpc_error
        kinds, values = self.params["p_kinds"], self.params["p_values"]
        return type("R", (), {"data": [{"kind": k, "value": v, "digest": fake_digest(k, v)}
                                       for k, v in zip(kinds, values, strict=True)]})()


class RpcMixin:
    rpc_error: Exception | None = None

    @property
    def rpc_calls(self) -> list[tuple[str, dict[str, Any]]]:
        if "_rpc_calls" not in self.__dict__:
            self.__dict__["_rpc_calls"] = []
        return self.__dict__["_rpc_calls"]

    def rpc(self, name: str, params: dict[str, Any]) -> RpcCall:
        return RpcCall(self, name, params)

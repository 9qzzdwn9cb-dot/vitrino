"""Verrous par commerce : sérialisent les lectures-modifications-écritures de ``site_config`` et ``raw_data``.

Registre en mémoire du processus : valable avec UN SEUL worker uvicorn (déploiement actuel). Avec plusieurs
workers, il faudrait un verrou en base (advisory lock Postgres). Le Copywriter lancé en ligne de commande est un
autre processus : il n'est pas couvert (il relit tout de même raw_data juste avant d'écrire).
"""

from __future__ import annotations

import asyncio
from weakref import WeakValueDictionary

_locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()


def business_lock(business_id: str) -> asyncio.Lock:
    """Le verrou du commerce (créé à la demande, libéré par le ramasse-miettes quand plus personne ne l'utilise)."""
    lock = _locks.get(business_id)
    if lock is None:
        lock = asyncio.Lock()
        _locks[business_id] = lock
    return lock

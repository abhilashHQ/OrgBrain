"""Ingest worker: relays outbox rows to a Redis stream and indexes each event with IndexWriter.

  uv run --extra app orgbrain-worker          # needs Postgres, Redis, Qdrant and orgbrain-models running
"""

import argparse
import asyncio
import json
import logging
import sys

from redis.asyncio import Redis
from redis.exceptions import ResponseError
from sqlalchemy import func, select

from orgbrain.db import Document, Outbox
from orgbrain.index_writer import IndexWriter, NewDoc
from orgbrain.scope import Scope

STREAM, GROUP = "orgbrain:ingest", "workers"
DEAD, ATTEMPTS, MAX_ATTEMPTS = "orgbrain:ingest:dead", "orgbrain:ingest:attempts", 3
log = logging.getLogger("orgbrain.worker")


def is_transient(e: BaseException) -> bool:
    """A dependency is unreachable or overloaded: retry later, never dead-letter."""
    import sqlite3

    import httpx
    from qdrant_client.http.exceptions import ResponseHandlingException, UnexpectedResponse
    from redis.exceptions import ConnectionError as RedisConnectionError, TimeoutError as RedisTimeoutError

    if isinstance(e, httpx.HTTPStatusError):
        return e.response.status_code >= 500
    if isinstance(e, UnexpectedResponse):
        return e.status_code is None or e.status_code >= 500
    if isinstance(e, sqlite3.OperationalError):
        return "locked" in str(e) or "busy" in str(e)
    return isinstance(e, (httpx.TransportError, ResponseHandlingException, RedisConnectionError, RedisTimeoutError,
                          ConnectionError, TimeoutError))


async def relay_once(sessions, redis: Redis, batch: int = 100) -> int:
    async with sessions.begin() as s:
        rows = (await s.execute(select(Outbox).where(Outbox.published_at.is_(None)).order_by(Outbox.id).limit(batch))).scalars().all()
        for r in rows:
            payload = r.payload
            # syncd tombstones carry only an id. The document remains in Postgres after deletion.
            if r.kind == "delete" and not payload:
                row = (await s.execute(select(Document.workspace_id, Document.principals)
                                       .where(Document.id == r.doc_id))).one_or_none()
                if row:
                    payload = {"workspace_id": row.workspace_id, "principals": row.principals}
            await redis.xadd(STREAM, {"outbox_id": r.id, "kind": r.kind, "doc_id": r.doc_id, "payload": json.dumps(payload)})
            r.published_at = func.now()
    return len(rows)


async def ensure_group(redis: Redis) -> None:
    try:
        await redis.xgroup_create(STREAM, GROUP, id="0", mkstream=True)
    except ResponseError as e:
        if "BUSYGROUP" not in str(e):
            raise


def _apply(writer: IndexWriter, fields: dict) -> tuple[Scope, list[float] | None]:
    p = json.loads(fields["payload"])
    scope = Scope.from_payload(p)
    if fields["kind"] == "delete":
        return scope, writer.delete(fields["doc_id"], scope)
    doc = NewDoc(fields["doc_id"], p["source"], p["title"], p["content"], scope.workspace_id, list(scope.principals))
    return scope, writer.upsert(doc)


async def consume_once(redis: Redis, writer, on_indexed=None, consumer: str = "worker-1", block_ms: int = 5000) -> int:
    """Index pending entries first, then new ones, in stream order; returns how many were acked. A transient failure
    is raised with the entry left pending and uncounted. Any other failure counts an attempt and stops the batch, so
    later events for the same doc never overtake it; on the third attempt the entry moves to the dead-letter stream."""
    done = 0
    for start, block in (("0", None), (">", block_ms)):
        resp = await redis.xreadgroup(GROUP, consumer, {STREAM: start}, count=10, block=block)
        for _, entries in resp or []:
            for entry_id, fields in entries:
                try:
                    scope, vec = await asyncio.to_thread(_apply, writer, fields)
                    if on_indexed:
                        await on_indexed(fields["doc_id"], vec, scope)
                except Exception as e:
                    if is_transient(e):
                        raise
                    n = await redis.hincrby(ATTEMPTS, entry_id, 1)
                    if n < MAX_ATTEMPTS:
                        log.warning("entry %s (%s) failed, attempt %d of %d: %r", entry_id, fields.get("doc_id"), n,
                                    MAX_ATTEMPTS, e)
                        return done
                    await redis.xadd(DEAD, {**fields, "entry_id": entry_id, "error": repr(e)[:2000]})
                    log.error("entry %s (%s) dead-lettered to %s after %d attempts: %r", entry_id, fields.get("doc_id"),
                              DEAD, n, e)
                await redis.xack(STREAM, GROUP, entry_id)
                await redis.hdel(ATTEMPTS, entry_id)
                done += 1
        if done:
            return done
    return done


async def forever(step, what: str, sleep=asyncio.sleep, first: float = 2.0, cap: float = 60.0) -> None:
    """Run step() forever; after a failure, wait with exponential backoff, so the worker outlives any outage."""
    wait = first
    while True:
        try:
            await step()
            wait = first
        except Exception as e:
            (log.warning if is_transient(e) else log.exception)("%s failed, retrying in %.0fs: %r", what, wait, e)
            await sleep(wait)
            wait = min(wait * 2, cap)


async def run(settings, consumer: str) -> None:
    from qdrant_client import QdrantClient
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from orgbrain.cache import SemanticCache
    from orgbrain.index_redwood import read_bm25_stats
    from orgbrain.models_client import ModelsClient
    from orgbrain.waiting import wait_for

    sessions = async_sessionmaker(create_async_engine(settings.database_url), expire_on_commit=False)
    redis = Redis.from_url(settings.redis_url, decode_responses=True, socket_timeout=30)
    models_ = ModelsClient(settings.models_url)
    wait_for(models_.health, "model service")
    stats = wait_for(lambda: read_bm25_stats(settings.bm25_stats_path), "bm25 stats (run orgbrain demo)",
                     timeout=float("inf"), every=10)
    writer = IndexWriter(QdrantClient(url=settings.qdrant_url, timeout=120), models_, stats["avgdl"],
                         settings.live_path)
    cache = SemanticCache(Redis.from_url(settings.redis_url))

    async def on_indexed(doc_id, vec, scope):
        dropped = await cache.invalidate(vec, scope=scope, doc_id=doc_id)
        log.info("%s indexed, %d cached answers dropped", doc_id, dropped)

    await ensure_group(redis)

    async def relay():
        if not await relay_once(sessions, redis):
            await asyncio.sleep(1)

    async def consume():
        await consume_once(redis, writer, on_indexed, consumer)

    await asyncio.gather(forever(relay, "outbox relay"), forever(consume, "ingest"))


def main() -> None:
    from orgbrain.config import Settings

    p = argparse.ArgumentParser(prog="orgbrain-worker", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--consumer", default="worker-1")
    a = p.parse_args()
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(asctime)s %(name)s %(message)s")
    asyncio.run(run(Settings.from_env(), a.consumer))


if __name__ == "__main__":
    main()

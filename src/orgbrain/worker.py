"""Ingest worker: relays outbox rows to a Redis stream and indexes each event with IndexWriter.

  uv run --extra app orgbrain-worker          # needs Postgres, Redis, Qdrant and orgbrain-models running
"""

import argparse
import asyncio
import logging
import os
import sys

from prometheus_client import Counter, Histogram, start_http_server
from redis.asyncio import Redis
from redis.exceptions import ResponseError
from sqlalchemy import delete, func, select, tuple_, update

from orgbrain.config import redis_client
from orgbrain.db import Document, Outbox
from orgbrain.index_writer import IndexWriter, NewDoc
from orgbrain.scope import Scope

STREAM, GROUP = "orgbrain:ingest", "workers"
DEAD, ATTEMPTS, MAX_ATTEMPTS = "orgbrain:ingest:dead", "orgbrain:ingest:attempts", 3
log = logging.getLogger("orgbrain.worker")


INDEXED = Counter("orgbrain_worker_indexed", "Documents indexed")
SKIPPED = Counter("orgbrain_worker_skipped_unchanged", "Documents already indexed")
DELETED = Counter("orgbrain_worker_deleted", "Documents removed or already absent")
DEAD_LETTERED = Counter("orgbrain_worker_dead_lettered", "Documents moved to the dead-letter stream")
BATCH_SIZE = Histogram("orgbrain_worker_batch_size", "Stream entries per batch", buckets=(1, 2, 4, 8, 16, 32, 64, 128))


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
        rows = (await s.execute(select(Outbox.id, Outbox.kind, Outbox.doc_id).where(Outbox.published_at.is_(None))
                                .order_by(Outbox.id).limit(batch).with_for_update())).all()
        for row in rows:
            await redis.xadd(STREAM, {"kind": row.kind, "doc_id": row.doc_id})
        if rows:
            await s.execute(update(Outbox).where(Outbox.id.in_([row.id for row in rows])).values(published_at=func.now()))
    return len(rows)


async def ensure_group(redis: Redis) -> None:
    try:
        await redis.xgroup_create(STREAM, GROUP, id="0", mkstream=True)
    except ResponseError as e:
        if "BUSYGROUP" not in str(e):
            raise


def _upsert(writer: IndexWriter, rows: list[Document]) -> dict[str, list[float]]:
    docs = []
    for row in rows:
        scope = Scope.from_payload({"workspace_id": row.workspace_id, "principals": row.principals})
        docs.append(NewDoc(row.id, row.source, row.title, row.body, scope.workspace_id, list(scope.principals)))
    return writer.upsert_many(docs)


async def consume_once(redis: Redis, writer, sessions, on_indexed=None, consumer: str = "worker-1",
                       block_ms: int = 5000) -> int:
    """Drain pending work first. The document row supersedes even a stale delete in the stream."""
    batch = int(os.getenv("ORGBRAIN_WORKER_BATCH", "32"))
    for start, block in (("0", None), (">", block_ms)):
        resp = await redis.xreadgroup(GROUP, consumer, {STREAM: start}, count=batch, block=block)
        if resp and resp[0][1]:
            entries = resp[0][1]
            break
    else:
        return 0

    BATCH_SIZE.observe(len(entries))
    # Keep every id for acknowledgement, in order of each document's last event.
    grouped = {}
    for entry_id, fields in entries:
        doc_id = fields["doc_id"]
        ids = grouped.pop(doc_id, [])
        ids.append(entry_id)
        grouped[doc_id] = ids
    async with sessions() as session:
        rows = {row.id: row for row in await session.scalars(select(Document).where(Document.id.in_(grouped.keys())))}
    changed = [rows[key] for key in grouped if key in rows and rows[key].deleted_at is None
               and rows[key].content_hash != rows[key].indexed_hash]
    vectors = None
    if len(changed) > 1:
        try:
            vectors = await asyncio.to_thread(_upsert, writer, changed)
        except Exception as exc:
            if is_transient(exc):
                raise
            log.warning("batch indexing failed, retrying individually: %r", exc)

    ack, indexed, dead, purged = [], [], [], []
    kinds = {fields["doc_id"]: fields["kind"] for _, fields in entries}
    for doc_id, ids in grouped.items():
        row = rows.get(doc_id)
        try:
            if row is None or row.deleted_at is not None:
                # Missing legacy rows have no trustworthy workspace in the stream.
                scope = (Scope.from_payload({"workspace_id": row.workspace_id, "principals": row.principals})
                         if row else await asyncio.to_thread(writer.indexed_scope, doc_id))
                if scope:
                    vec = await asyncio.to_thread(writer.delete, doc_id, scope)
                    if on_indexed:
                        await on_indexed(doc_id, vec, scope)
                if row is not None:
                    purged.append(doc_id)
                DELETED.inc()
            elif row.content_hash == row.indexed_hash:
                SKIPPED.inc()
            else:
                result = vectors if vectors is not None else await asyncio.to_thread(_upsert, writer, [row])
                if on_indexed:
                    await on_indexed(doc_id, result[doc_id], Scope(row.workspace_id, tuple(row.principals)))
                indexed.append((doc_id, row.content_hash))
                INDEXED.inc()
        except Exception as exc:
            if is_transient(exc):
                raise
            entry_id = ids[-1]
            attempts = await redis.hincrby(ATTEMPTS, entry_id, 1)
            if attempts < MAX_ATTEMPTS:
                log.warning("entry %s (%s) failed, attempt %d of %d: %r", entry_id, doc_id, attempts, MAX_ATTEMPTS, exc)
                break
            dead.append({"kind": kinds[doc_id], "doc_id": doc_id, "entry_id": entry_id, "error": repr(exc)[:2000]})
            log.error("entry %s (%s) dead-lettered to %s: %r", entry_id, doc_id, DEAD, exc)
        ack.extend(ids)

    if purged:
        # A tombstone has done its job once its vectors are gone; keeping it would keep the deleted text forever.
        # The deleted_at guard spares a document that was re-synced after the tombstone was read.
        async with sessions.begin() as session:
            await session.execute(delete(Document).where(Document.id.in_(purged), Document.deleted_at.is_not(None)))
    if indexed:
        async with sessions.begin() as session:
            await session.execute(update(Document).where(Document.deleted_at.is_(None),
                                  tuple_(Document.id, Document.content_hash).in_(indexed))
                                  .values(indexed_hash=Document.content_hash))
    if ack:
        async with redis.pipeline() as pipe:
            for fields in dead:
                pipe.xadd(DEAD, fields)
            pipe.xack(STREAM, GROUP, *ack)
            pipe.hdel(ATTEMPTS, *ack)
            await pipe.execute()
        DEAD_LETTERED.inc(len(dead))
    return len(ack)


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

    start_http_server(int(os.getenv("ORGBRAIN_WORKER_METRICS_PORT", "8002")))
    sessions = async_sessionmaker(create_async_engine(settings.database_url), expire_on_commit=False)
    redis = redis_client(settings.redis_url, decode_responses=True)
    models_ = ModelsClient(settings.models_url)
    wait_for(models_.health, "model service")
    stats = wait_for(lambda: read_bm25_stats(settings.bm25_stats_path), "bm25 stats (run orgbrain demo)",
                     timeout=float("inf"), every=10)
    writer = IndexWriter(QdrantClient(url=settings.qdrant_url, timeout=120), models_, stats["avgdl"],
                         settings.live_path)
    cache = SemanticCache(redis_client(settings.redis_url))

    async def on_indexed(doc_id, vec, scope):
        dropped = await cache.invalidate(vec, scope=scope, doc_id=doc_id)
        log.info("%s indexed, %d cached answers dropped", doc_id, dropped)

    await ensure_group(redis)

    async def relay():
        if not await relay_once(sessions, redis):
            await asyncio.sleep(1)

    async def consume():
        await consume_once(redis, writer, sessions, on_indexed, consumer)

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

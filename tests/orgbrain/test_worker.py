import asyncio
from datetime import UTC, datetime
import sqlite3

import fakeredis
import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import StaticPool

from orgbrain.db import Base, ConversationStore, Document, Outbox, delete_document, upsert_document
from orgbrain.scope import REDWOOD
from orgbrain.worker import (ATTEMPTS, DEAD, GROUP, STREAM, consume_once, ensure_group, forever, is_transient,
                             relay_once)


@pytest.fixture
def anyio_backend():
    return "asyncio"


class FakeWriter:
    def __init__(self):
        self.calls = []

    def upsert_many(self, docs):
        return {doc.doc_id: self.upsert(doc) for doc in docs}

    def indexed_scope(self, doc_id):
        return REDWOOD

    def upsert(self, doc):
        self.calls.append(("upsert", doc.doc_id, doc.source, doc.title, doc.content, doc.workspace_id, doc.principals))
        return [1.0, 0.0]

    def delete(self, doc_id, scope):
        self.calls.append(("delete", doc_id, scope.workspace_id))
        return None


async def sessions():
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    return ConversationStore(engine).sessions


@pytest.mark.anyio
async def test_outbox_rows_reach_the_writer_once_and_in_order():
    sm, redis, writer, seen = await sessions(), fakeredis.aioredis.FakeRedis(decode_responses=True), FakeWriter(), []
    async with sm.begin() as s:
        await upsert_document(s, "memory:1", "memory", "Freeze", "Dec 15")
        await delete_document(s, "file:n:a.md", "redwood")

    async def on_indexed(doc_id, vec, scope):
        assert scope == REDWOOD
        seen.append((doc_id, vec))

    await ensure_group(redis)
    await ensure_group(redis)
    assert await relay_once(sm, redis) == 2 and await relay_once(sm, redis) == 0
    assert [fields for _, fields in await redis.xrange(STREAM)] == [
        {"kind": "upsert", "doc_id": "memory:1"}, {"kind": "delete", "doc_id": "file:n:a.md"}]
    assert await consume_once(redis, writer, sm, on_indexed, block_ms=10) == 2
    assert await consume_once(redis, writer, sm, on_indexed, block_ms=10) == 0
    assert writer.calls == [("upsert", "memory:1", "memory", "Freeze", "Dec 15", "redwood", ["ws:redwood"]),
                            ("delete", "file:n:a.md", "redwood")]
    assert seen == [("memory:1", [1.0, 0.0]), ("file:n:a.md", None)]
    async with sm() as s:
        assert all(r.published_at is not None for r in (await s.execute(select(Outbox))).scalars())


@pytest.mark.anyio
async def test_syncd_delete_is_scoped_from_the_persisted_document():
    sm, redis, writer = await sessions(), fakeredis.aioredis.FakeRedis(decode_responses=True), FakeWriter()
    async with sm.begin() as s:
        s.add(Document(id="fake:c:1", workspace_id="team", source="fake", external_id="1", title="t", body="b",
                       content_hash="hash", visibility="owner", principals=["user:a"], deleted_at=datetime.now(UTC)))
        s.add(Outbox(kind="delete", doc_id="fake:c:1", payload={}))
    await ensure_group(redis)
    await relay_once(sm, redis)
    assert await consume_once(redis, writer, sm, block_ms=10) == 1
    assert writer.calls == [("delete", "fake:c:1", "team")]
    async with sm() as s:
        assert await s.get(Document, "fake:c:1") is None, "a processed tombstone must not keep the deleted text"
    await sm.kw["bind"].dispose()


@pytest.mark.anyio
async def test_a_document_resynced_after_its_tombstone_survives_the_purge():
    sm, redis = await sessions(), fakeredis.aioredis.FakeRedis(decode_responses=True)
    async with sm.begin() as s:
        s.add(Document(id="fake:c:2", workspace_id="team", source="fake", external_id="2", title="t", body="b",
                       content_hash="hash", visibility="owner", principals=["user:a"], deleted_at=datetime.now(UTC)))
        s.add(Outbox(kind="delete", doc_id="fake:c:2", payload={}))
    await ensure_group(redis)
    await relay_once(sm, redis)

    async def resync_between_delete_and_purge(doc_id, vec, scope):
        async with sm.begin() as s:
            (await s.get(Document, doc_id)).deleted_at = None

    assert await consume_once(redis, FakeWriter(), sm, resync_between_delete_and_purge, block_ms=10) == 1
    async with sm() as s:
        assert (await s.get(Document, "fake:c:2")).body == "b"
    await sm.kw["bind"].dispose()


@pytest.mark.anyio
@pytest.mark.parametrize("workspace,principals", [("", ["user:a"]), ("team", []), ("team", "user:a"), ("team", [""])])
async def test_missing_or_invalid_scope_is_dead_lettered(workspace, principals):
    sm, redis, writer = await sessions(), fakeredis.aioredis.FakeRedis(decode_responses=True), FakeWriter()
    await ensure_group(redis)
    async with sm.begin() as s:
        s.add(Document(id="x", workspace_id=workspace, source="files", title="title", external_id="x", body="private",
                       visibility="owner", content_hash="hash", principals=principals))
    await redis.xadd(STREAM, {"kind": "upsert", "doc_id": "x"})
    assert [await consume_once(redis, writer, sm, block_ms=10) for _ in range(3)] == [0, 0, 1]
    assert writer.calls == []
    [(_, dead)] = await redis.xrange(DEAD)
    assert dead["doc_id"] == "x" and "principals" in dead["error"]


@pytest.mark.anyio
async def test_transient_failure_leaves_the_entry_pending_without_counting_it():
    sm, redis = await sessions(), fakeredis.aioredis.FakeRedis(decode_responses=True)
    async with sm.begin() as s:
        await upsert_document(s, "memory:2", "memory", "t", "c")
    await ensure_group(redis)
    await relay_once(sm, redis)

    class Down(FakeWriter):
        def upsert_many(self, docs):
            raise httpx.ConnectError("model service down")

    for _ in range(5):
        with pytest.raises(httpx.ConnectError):
            await consume_once(redis, Down(), sm, block_ms=10)
    assert await redis.hlen(ATTEMPTS) == 0 and await redis.xlen(DEAD) == 0
    ok = FakeWriter()
    assert await consume_once(redis, ok, sm, block_ms=10) == 1 and ok.calls[0][1] == "memory:2"


@pytest.mark.anyio
async def test_a_poisoned_document_dead_letters_alone_and_preserves_order():
    class Poison(FakeWriter):
        def upsert_many(self, docs):
            if any(doc.doc_id == "bad" for doc in docs):
                raise ValueError("bad document")
            return super().upsert_many(docs)

    sm, redis, writer = await sessions(), fakeredis.aioredis.FakeRedis(decode_responses=True), Poison()
    await ensure_group(redis)
    async with sm.begin() as s:
        for doc_id in ["before", "bad", "after"]:
            await upsert_document(s, doc_id, "memory", "t", "c")
    await relay_once(sm, redis)
    assert [await consume_once(redis, writer, sm, block_ms=10) for _ in range(3)] == [1, 0, 2]
    assert [call[1] for call in writer.calls] == ["before", "after"]
    [(_, dead)] = await redis.xrange(DEAD)
    assert dead["doc_id"] == "bad" and "bad document" in dead["error"]
    assert await redis.hlen(ATTEMPTS) == 0 and (await redis.xpending(STREAM, GROUP))["pending"] == 0
    async with sm() as s:
        assert (await s.get(Document, "bad")).indexed_hash is None


@pytest.mark.anyio
async def test_mixed_batch_collapses_edits_and_skips_indexed_rows(monkeypatch):
    sm, redis, writer = await sessions(), fakeredis.aioredis.FakeRedis(decode_responses=True), FakeWriter()
    await ensure_group(redis)
    async with sm.begin() as s:
        for key in ("edited", "gone", "same", "second"):
            await upsert_document(s, key, "files", key, "old")
        same = await s.get(Document, "same")
        same.indexed_hash = same.content_hash
        await upsert_document(s, "edited", "files", "edited", "new")
        await delete_document(s, "gone", "redwood")
        s.add(Outbox(kind="upsert", doc_id="missing"))
        s.add(Outbox(kind="upsert", doc_id="tail"))
    await relay_once(sm, redis)
    monkeypatch.setenv("ORGBRAIN_WORKER_BATCH", "7")
    seen = []

    async def changed_during_index(doc_id, vec, scope):
        seen.append((doc_id, vec, scope))
        if doc_id == "edited":
            async with sm.begin() as s:
                await upsert_document(s, doc_id, "files", "edited", "newer")

    assert await consume_once(redis, writer, sm, changed_during_index, block_ms=10) == 7
    assert [(call[0], call[1]) for call in writer.calls] == [
        ("upsert", "second"), ("upsert", "edited"), ("delete", "gone"), ("delete", "missing")]
    assert writer.calls[1][4] == "new"
    assert seen == [(key, vec, REDWOOD) for key, vec in [
        ("second", [1., 0.]), ("edited", [1., 0.]), ("gone", None), ("missing", None)]]
    async with sm() as s:
        assert (await s.get(Document, "edited")).indexed_hash is None
        second = await s.get(Document, "second")
        assert second.indexed_hash == second.content_hash
    await relay_once(sm, redis)
    assert await consume_once(redis, writer, sm, block_ms=10) == 2
    assert writer.calls[-1][4] == "newer"


def test_transient_errors_are_connection_level():
    assert is_transient(httpx.ConnectError("refused")) and is_transient(ConnectionRefusedError())
    assert is_transient(httpx.HTTPStatusError("503", request=httpx.Request("POST", "http://m"),
                                              response=httpx.Response(503)))
    assert is_transient(sqlite3.OperationalError("database is locked"))
    assert not is_transient(httpx.HTTPStatusError("422", request=httpx.Request("POST", "http://m"),
                                                  response=httpx.Response(422)))
    assert not is_transient(KeyError("kind")) and not is_transient(ValueError("bad"))


class Stop(BaseException):
    pass


@pytest.mark.anyio
async def test_forever_backs_off_on_failures_and_resets_after_a_success():
    outcomes, slept = iter([httpx.ConnectError("down"), KeyError("bad"), None, httpx.ConnectError("down"), Stop()]), []

    async def step():
        if (o := next(outcomes)) is not None:
            raise o

    async def sleep(s):
        slept.append(s)

    with pytest.raises(Stop):
        await forever(step, "ingest", sleep=sleep)
    assert slept == [2.0, 4.0, 2.0]

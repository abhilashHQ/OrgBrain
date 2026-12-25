import asyncio
import json
import sqlite3
from concurrent.futures import Future
from unittest.mock import Mock

import fakeredis
import httpx2
import pytest
from mcp.client import streamable_http
from qdrant_client import QdrantClient, models
from sqlalchemy import select

from api_helpers import FakeRuntime, app_for, ask_events, client
from orgbrain.runner import RUN_TIMEOUT, run_token
from orgbrain.auth import SlackCaller, session_data
from orgbrain.cache import SemanticCache
from orgbrain.db import Conversation, Document, Membership, Outbox, User, Workspace, upsert_document
from orgbrain.docs import DocReader
from orgbrain.fts import PhraseIndex, build, ensure_live
from orgbrain.index_writer import IndexWriter, NewDoc
from orgbrain.mcp_server import build_server
from orgbrain.memory import AppStores, MemoryStore
from orgbrain.qdrant_store import CHUNKS, DOCS, QdrantSearch, doc_point_id, ensure_collections
from orgbrain.runtime.api_loop import ApiRuntime, McpToolCaller
from orgbrain.scope import REDWOOD, Scope
from orgbrain.slack.api_client import OrgbrainApi
from orgbrain.worker import consume_once, ensure_group, relay_once
from test_api_loop import FakeClient, reply
from test_docs import make_docs
from test_index_writer import FakeModels
from test_mcp_server import context

ALICE = Scope("team", ("ws:team", "user:alice"))
BOB = Scope("team", ("ws:team", "user:bob"))


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
def corpus(tmp_path):
    store = make_docs(tmp_path / "docs.sqlite", [("demo", "slack", "Redwood", "rollback demo")])
    fts, live = tmp_path / "fts.sqlite", tmp_path / "live.sqlite"
    build(store, fts)
    qdrant = QdrantClient(":memory:")
    ensure_collections(qdrant, dim=4)
    models = FakeModels()
    writer = IndexWriter(qdrant, models, 10, live)
    search = QdrantSearch(qdrant, models, phrases=PhraseIndex(fts, store, live))
    docs = DocReader(store, live)
    yield writer, search, docs
    for connection in (writer.db, docs.live, docs._redwood, search.phrases.live, search.phrases.con):
        if connection is not None:
            connection.close()
    qdrant.close()


def test_only_permitted_documents_reach_fusion_reranking_phrase_lookup_and_viewer(corpus):
    writer, search, docs = corpus
    writer.upsert(NewDoc("private", "gmail", "Private", "rollback secret", "team", ["user:alice"]))
    writer.upsert(NewDoc("other", "gmail", "Other team", "rollback elsewhere", "other", ["user:bob"]))
    writer.upsert(NewDoc("acl", "gmail", "ACL", "rollback restricted", "team", ["user:alice", "user:charlie"]))
    writer.upsert(NewDoc("public", "gmail", "Public", "rollback public", "team", ["ws:team"]))
    search.models.rerank = Mock(return_value=[1.0])
    assert [d for d, _ in search.fuse("rollback", None, scope=BOB)] == ["public"]
    assert [h.doc_id for h in search.search("rollback", ["gmail"], 1, scope=BOB)] == ["public"]
    search.models.rerank.assert_called_once_with("rollback", ["Public\n\nrollback public"])
    assert [h.doc_id for h in search.lookup("rollback", None, 1, scope=BOB)] == ["public"]
    assert search.read_doc("private", scope=BOB) is None
    assert search.read_doc("other", scope=BOB) is None
    assert docs.get("private", scope=BOB) is None and docs.get("demo", scope=BOB) is None
    assert docs.has(["private", "other", "acl", "public"], scope=BOB) == {"public"}
    assert docs.counts(BOB) == {"gmail": 1}
    assert search.phrases.con is None and docs._redwood is None
    assert docs.counts(ALICE) == {"gmail": 3}
    assert {h.doc_id for h in search.lookup("rollback", None, 10, scope=ALICE)} == {"private", "acl", "public"}
    assert search.read_doc("private", scope=ALICE).content == "rollback secret"
    assert docs.get("private", scope=ALICE)["content"] == "rollback secret"
    assert [h.doc_id for h in search.lookup("rollback", None, 5, scope=REDWOOD)] == ["demo"]
    assert docs.counts(REDWOOD) == {"slack": 1}
    assert docs.counts(BOB) == {"gmail": 1}
    assert docs.get("demo", scope=BOB) is None
    writer.upsert(NewDoc("public", "gmail", "Public", "rollback public", "team", ["user:alice"]))
    assert search.search("rollback", None, 5, scope=BOB) == []
    assert search.lookup("rollback", None, 5, scope=BOB) == []
    assert docs.get("public", scope=BOB) is None


def test_reread_rechecks_access_before_reranking(corpus):
    writer, search, _ = corpus
    writer.upsert(NewDoc("doc", "gmail", "Title", "rollback", "team", ["ws:team"]))
    writer.client.set_payload(DOCS, {"principals": ["user:alice"]}, [doc_point_id("doc")])
    search.models.rerank = Mock()
    assert search.search("rollback", None, 5, scope=BOB) == []
    search.models.rerank.assert_not_called()


@pytest.mark.anyio
async def test_valid_bearer_authorizes_reads_without_a_proposal_context(corpus):
    writer, search, _ = corpus
    writer.upsert(NewDoc("doc", "gmail", "Private", "secret", "team", ["user:alice"]))
    backend = Future()
    backend.set_result(search)
    redis = fakeredis.aioredis.FakeRedis()
    server = build_server(backend, AppStores(None, redis=redis))
    data = {"user_id": "alice", "workspace_id": "team", "principals": ["ws:team", "user:alice"]}
    await redis.set("run:valid", json.dumps(data), ex=60)
    result = await server.call_tool("read_doc", {"doc_id": "doc"}, context("valid"))
    assert result.structured_content["content"] == "secret"
    assert not await redis.exists("private:valid")


def test_permission_indexes_on_both_collections():
    qdrant = Mock()
    qdrant.collection_exists.return_value = True
    ensure_collections(qdrant)
    for collection in (DOCS, CHUNKS):
        qdrant.create_payload_index.assert_any_call(collection, "workspace_id",
                                                   models.KeywordIndexParams(type="keyword", is_tenant=True))
        qdrant.create_payload_index.assert_any_call(collection, "principals", models.PayloadSchemaType.KEYWORD)


@pytest.mark.anyio
async def test_outbox_to_mcp_and_api_isolated_for_identical_questions(corpus, monkeypatch):
    writer, search, docs = corpus
    llm = FakeClient([reply(tool="search", args={"query": "rollback"}), reply(content="secret"),
                      reply(tool="search", args={"query": "rollback"}), reply(content="no evidence")])
    cache = SemanticCache(fakeredis.aioredis.FakeRedis())
    runtime = ApiRuntime(llm, "fake", McpToolCaller(), "RULES")
    app, store = await app_for(runtime, docs=docs, cache=cache, embed=lambda _: [1., 0., 0., 0.])
    async with store.sessions.begin() as session:
        session.add(Workspace(id="team", slug="team", name="Team", kind="team"))
        for user in ("alice", "bob"):
            session.add(User(id=user, name=user, email=f"{user}@example.com", password_hash="unused"))
            session.add(Membership(workspace_id="team", user_id=user, role="admin"))
            await app.state.redis.set(f"session:{user}", session_data(user, "team"))
        await upsert_document(session, "gmail:c:1", "gmail", "secret", "rollback secret", owner="alice", workspace_id="team")
    stream = fakeredis.aioredis.FakeRedis(decode_responses=True)
    await ensure_group(stream)
    assert await relay_once(store.sessions, stream) == 1
    assert await consume_once(stream, writer, store.sessions, block_ms=5) == 1
    backend = Future()
    backend.set_result(search)
    server = build_server(backend, AppStores(MemoryStore(store.sessions), redis=app.state.redis))
    mcp = server.streamable_http_app(stateless_http=True, json_response=True)

    def transport(headers):
        return httpx2.AsyncClient(transport=httpx2.ASGITransport(app=mcp), headers=headers)

    monkeypatch.setattr(streamable_http, "create_mcp_http_client", transport)
    async with mcp.router.lifespan_context(mcp), client(app, signed_in=False) as c:
        for user, status, answer in [("alice", 200, "secret"), ("bob", 404, "no evidence")]:
            c.cookies.set("ob_session", user)
            doc = await c.get("/api/documents/gmail:c:1")
            assert doc.status_code == status
            assert ("rollback secret" in doc.text) == (user == "alice")
            assert (await c.get("/api/documents/demo")).status_code == 404
            assert (await c.get("/api/sources")).json()["corpus"] == ({"gmail": 1} if user == "alice" else {})
            for cached in (False, True):
                events = await ask_events(c, {"message": "rollback?"})
                assert events[-1][0] == "done", events
                assert events[-2][1]["text"] == answer
                assert events[-2][1].get("from_cache", False) == cached
                if user == "alice":
                    cid = events[-2][1]["conversation_id"]
                    proposal = await c.post("/api/memories", json={"conversation_id": cid, "text": "secret"})
                    assert proposal.status_code == 200
                    mid = proposal.json()["id"]
            if user == "bob":
                assert (await c.get("/api/memories")).json() == []
                assert (await c.post(f"/api/memories/{mid}/approve")).status_code == 404
        # Simulate the worker updating the indexes just before it invalidates cached answers.
        writer.upsert(NewDoc("gmail:c:1", "gmail", "secret", "rollback secret", "team", ["user:bob"]))
        c.cookies.set("ob_session", "alice")
        llm.replies.extend([reply(tool="search", args={"query": "rollback"}), reply(content="revoked")])
        events = await ask_events(c, {"message": "rollback?"})
        assert events[-2][1]["text"] == "revoked"
    assert "rollback secret" in llm.sent[1][-1]["content"]
    assert json.loads(llm.sent[3][-1]["content"])["results"] == []
    assert not await app.state.redis.keys("run:*")
    await store.sessions.kw["bind"].dispose()


@pytest.mark.anyio
@pytest.mark.parametrize("tool, args", [("read_doc", {"doc_id": "restricted"}), ("lookup", {"phrase": "secret"}),
                                        ("search", {"query": "secret"})])
async def test_private_tool_context_is_inherited_by_memory_on_approval(corpus, tool, args):
    writer, search, docs = corpus
    writer.upsert(NewDoc("restricted", "gmail", "private", "secret", "redwood", ["user:maria"]))
    app, store = await app_for(FakeRuntime(), docs=docs)
    backend = Future()
    backend.set_result(search)
    redis = app.state.redis
    memories = MemoryStore(store.sessions)
    server = build_server(backend, AppStores(memories, redis=redis))
    scope = Scope("redwood", ("ws:redwood", "user:maria"))
    async with run_token(redis, "c", scope, "maria") as token:
        await server.call_tool(tool, args, context(token))
        await server.call_tool("propose_memory", {"fact": "secret", "conversation_id": "c"}, context(token))
    assert not await memories.list(user_id="someone-else")
    [memory] = await memories.list(user_id="maria")
    await memories.decide(memory["id"], "approve", "maria")
    async with store.sessions() as s:
        row = (await s.scalars(select(Outbox))).one()
        doc = await s.get(Document, row.doc_id)
        assert row.payload == {} and doc.principals == ["user:maria"] and doc.visibility == "owner"
    await store.sessions.kw["bind"].dispose()


@pytest.mark.anyio
async def test_run_token_is_deleted_on_timeout(monkeypatch):
    from orgbrain import runner

    monkeypatch.setattr(runner, "RUN_TIMEOUT", 0)
    redis = fakeredis.aioredis.FakeRedis()
    with pytest.raises(TimeoutError):
        async with run_token(redis, "c", ALICE, "alice"):
            await asyncio.sleep(1)
    assert not await redis.keys("*")


def test_old_live_contentless_index_is_migrated_once_and_works_without_demo(tmp_path):
    live = make_docs(tmp_path / "live.sqlite", [("legacy", "files", "title", "rollback instructions")])
    with sqlite3.connect(live) as con:
        con.execute("CREATE VIRTUAL TABLE fts USING fts5(title, content, content='')")
        con.execute("INSERT INTO fts(rowid, title, content) SELECT rowid, title, content FROM docs")
    con.close()
    ensure_live(live)
    ensure_live(live)
    index = PhraseIndex(tmp_path / "missing.fts", tmp_path / "missing.docs", live)
    assert index.live.execute("SELECT workspace_id, principals FROM fts").fetchall() == [("redwood", '["ws:redwood"]')]
    assert index.search("rollback", None, 1, scope=ALICE) == []
    assert index.search("rollback", None, 1, scope=REDWOOD) == [("legacy", "files", "title", "rollback instructions", False)]
    index.live.close()


@pytest.mark.anyio
async def test_slack_run_tokens_and_thread_sessions_follow_the_current_participant():
    seen = []

    class Inspect(FakeRuntime):
        async def run(self, message, session_id=None, *, run_token):
            key = f"run:{run_token}"
            seen.append((json.loads(await redis.get(key)), await redis.ttl(key)))
            async for event in super().run(message, session_id, run_token=run_token):
                yield event

    runtime = Inspect()
    app, store = await app_for(runtime)
    async with store.sessions.begin() as session:
        session.add(Workspace(id="team", slug="team", name="Team", kind="team"))
    redis = app.state.redis
    async with client(app, signed_in=False) as c:
        slack = OrgbrainApi("http://t", redis, "team", c)
        for user in ("alice", None, "bob", "alice"):
            events = [event async for event in slack.ask("question", "thread", user, channel=None)]
            assert events[-1][0] == "done"
            data, ttl = seen[-1]
            principals = ["ws:team"] + ([f"user:{user}"] if user else [])
            assert data == {"user_id": user, "workspace_id": "team", "principals": principals}
            assert RUN_TIMEOUT + 59 <= ttl <= RUN_TIMEOUT + 60
            assert not await redis.keys("run:*")
    assert runtime.sessions == [None, None, None, "sess-1"]
    await store.sessions.kw["bind"].dispose()


@pytest.mark.anyio
async def test_a_slack_channel_never_searches_with_the_askers_private_access(corpus):
    writer, search, docs = corpus
    for doc in (
        NewDoc("wiki", "notion", "wiki", "rollback for everyone", "team", ["ws:team"]),
        NewDoc("mail", "gmail", "mail", "rollback in alice's inbox", "team", ["user:alice"]),
        NewDoc("ops", "slack", "ops", "rollback in private ops", "team", ["user:alice", "user:bob", "slack:P1"]),
        NewDoc("hr", "slack", "hr", "rollback in private hr", "team", ["user:alice", "slack:P2"]),
    ):
        writer.upsert(doc)
    seen = {}
    for name, caller in {"public": SlackCaller("alice", "team", "C1"), "ops": SlackCaller("alice", "team", "P1"),
                         "unmapped": SlackCaller(None, "team", "P1"), "dm": SlackCaller("alice", "team")}.items():
        scope = Scope.from_caller(caller)
        found = {hit.doc_id for hit in search.search("rollback", None, 10, scope=scope)}
        assert found == {hit.doc_id for hit in search.lookup("rollback", None, 10, scope=scope)}
        assert found == docs.has(["wiki", "mail", "ops", "hr"], scope=scope)
        assert (search.read_doc("mail", scope=scope) is not None) == (name == "dm")
        seen[name] = found
    assert seen == {"public": {"wiki"}, "ops": {"wiki", "ops"}, "unmapped": {"wiki", "ops"}, "dm": {"wiki", "mail", "ops", "hr"}}


@pytest.mark.anyio
async def test_a_channel_thread_is_shared_there_and_cannot_be_continued_from_the_web():
    scopes = []

    class Inspect(FakeRuntime):
        async def run(self, message, session_id=None, *, run_token):
            scopes.append(json.loads(await redis.get(f"run:{run_token}")))
            async for event in super().run(message, session_id, run_token=run_token):
                yield event

    runtime = Inspect()
    app, store = await app_for(runtime)
    redis = app.state.redis
    async with store.sessions() as session:
        me = await session.scalar(select(Membership).limit(1))
    async with client(app) as c:
        slack = OrgbrainApi("http://t", redis, me.workspace_id, c)
        ids = set()
        for user in (me.user_id, "bob", None):
            events = [event async for event in slack.ask("question", "thread", user, channel="C1")]
            assert events[-1][0] == "done"
            ids.add(events[-2][1]["conversation_id"])
        [cid] = ids
        assert [scope["principals"] for scope in scopes] == [[f"ws:{me.workspace_id}", "slack:C1"]] * 3
        assert [scope["user_id"] for scope in scopes] == [me.user_id, "bob", None]
        assert runtime.sessions == [None, "sess-1", "sess-1"]
        async with store.sessions() as session:
            assert (await session.get(Conversation, cid)).user_id is None
        assert cid not in [row["id"] for row in (await c.get("/api/conversations")).json()]
        assert (await c.get(f"/api/conversations/{cid}")).status_code == 404
        assert (await c.post("/api/ask", json={"message": "x", "conversation_id": cid})).status_code == 404
    await store.sessions.kw["bind"].dispose()

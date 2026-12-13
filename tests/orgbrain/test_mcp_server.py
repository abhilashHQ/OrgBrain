import json
from concurrent.futures import Future
from types import SimpleNamespace

import anyio
import fakeredis
import httpx2
import pytest
from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ToolError

from orgbrain.runner import run_token
from orgbrain.memory import AppStores
from orgbrain.mcp_server import build_server, structured
from orgbrain.refs import ref
from orgbrain.runtime.api_loop import McpToolCaller
from orgbrain.scope import Scope
from orgbrain.search import Doc, Hit

SCOPE = Scope("team", ("ws:team", "user:sam"))


def context(token):
    request = SimpleNamespace(headers={"authorization": f"Bearer {token}"})
    return Context(request_context=SimpleNamespace(request=request))


class FakeBackend:
    def search(self, query, sources, k, offset=0, *, scope):
        assert scope == SCOPE
        return [Hit(ref("d1"), "d1", (sources or ["jira"])[0], "T", "s", 1.0)][:k]

    def lookup(self, phrase, sources, k, *, scope):
        assert scope == SCOPE
        return [Hit(ref("d1"), "d1", "jira", "T", phrase, None)][:k]

    def read_doc(self, doc_id, *, scope):
        assert scope == SCOPE
        return Doc("d1", "jira", "T", "body") if doc_id == "d1" else None


def server(app=None):
    f: Future = Future()
    f.set_result(FakeBackend())
    return build_server(f, app)


async def call(tool, args, memories=None, people=None):
    redis = fakeredis.aioredis.FakeRedis()
    srv = server(AppStores(memories, people, redis))
    async with run_token(redis, "c" * 32, SCOPE, "sam") as token:
        return structured(await srv.call_tool(tool, args, context(token)))


def test_lists_search_lookup_and_read_doc_with_source_enum():
    tools = anyio.run(server().list_tools)
    assert {t.name for t in tools} == {"search", "lookup", "read_doc"}
    search = next(t for t in tools if t.name == "search")
    assert "google_drive" in search.model_dump_json() and "memory" in search.model_dump_json()


def test_search_returns_structured_results():
    out = anyio.run(call, "search", {"query": "x", "sources": ["slack"], "k": 1})
    assert out["results"][0]["source"] == "slack" and out["results"][0]["ref"] == ref("d1")


def test_lookup_returns_structured_results():
    out = anyio.run(call, "lookup", {"phrase": "TKT-1", "k": 1})
    assert out["results"][0]["snippet"] == "TKT-1"


def test_read_doc_pages():
    out = anyio.run(call, "read_doc", {"doc_id": "d1", "offset": 2})
    assert out["content"] == "dy" and out["next_offset"] is None


def test_unknown_doc_is_a_tool_error():
    with pytest.raises(ToolError, match="unknown doc_id"):
        anyio.run(call, "read_doc", {"doc_id": "nope"})


def test_structured_rejects_results_without_content():
    with pytest.raises(ValueError):
        structured(object())


def test_make_backend_rejects_unknown_name():
    from pathlib import Path

    from orgbrain.mcp_server import make_backend

    with pytest.raises(ValueError, match="backend"):
        make_backend("opensearch", Path("."), "fp16", "cpu")


class FakeMemories:
    def __init__(self):
        self.proposed = []

    async def propose(self, text, proposed_by=None, conversation_id=None, *, workspace_id, private_context):
        assert not private_context
        self.proposed.append((text, proposed_by, conversation_id, workspace_id))
        return 7


def test_propose_memory_writes_a_pending_proposal():
    mem = FakeMemories()
    tools = anyio.run(server(AppStores(mem)).list_tools)
    proposal = next(t for t in tools if t.name == "propose_memory")
    assert "proposed_by" not in proposal.model_dump_json()
    out = anyio.run(call, "propose_memory", {"fact": "Freeze starts Dec 15", "conversation_id": "c" * 32}, mem)
    assert out["id"] == 7 and out["status"] == "pending"
    assert mem.proposed == [("Freeze starts Dec 15", "sam", "c" * 32, "team")]
    with pytest.raises(ToolError, match="active conversation"):
        anyio.run(call, "propose_memory", {"fact": "x", "conversation_id": "wrong"}, mem)


class FakePeople:
    async def find(self, query, k=10, *, workspace_id):
        assert workspace_id == "team"
        return [{"id": "markus.klein", "name": "Markus Klein", "role": "CSM"}][:k]


def test_find_people_returns_matches():
    out = anyio.run(call, "find_people", {"query": "renewals", "k": 50}, FakeMemories(), FakePeople())
    assert out["query"] == "renewals" and [p["id"] for p in out["results"]] == ["markus.klein"]


@pytest.mark.parametrize("tool, args", [
    ("search", {"query": "x"}), ("lookup", {"phrase": "x"}), ("read_doc", {"doc_id": "d1"}),
    ("find_people", {"query": "abc"}), ("propose_memory", {"fact": "abc", "conversation_id": "c"}),
])
def test_all_tools_reject_missing_unknown_and_expired_tokens(tool, args):
    async def check():
        redis = fakeredis.aioredis.FakeRedis()
        srv = server(AppStores(FakeMemories(), FakePeople(), redis))
        async with run_token(redis, "c", SCOPE, "sam") as token:
            await redis.expireat(f"run:{token}", 1)
            assert not await redis.exists(f"run:{token}")
            for ctx in (None, context("unknown"), context(token)):
                with pytest.raises(ToolError, match="valid run token"):
                    await srv.call_tool(tool, args, ctx)
    anyio.run(check)


def test_api_loop_bearer_reaches_mcp_over_streamable_http(monkeypatch):
    from mcp.client import streamable_http

    async def check():
        redis = fakeredis.aioredis.FakeRedis()
        app = server(AppStores(FakeMemories(), FakePeople(), redis)).streamable_http_app(
            stateless_http=True, json_response=True)

        def client(headers):
            return httpx2.AsyncClient(transport=httpx2.ASGITransport(app=app), headers=headers)

        monkeypatch.setattr(streamable_http, "create_mcp_http_client", client)
        async with app.router.lifespan_context(app), run_token(redis, "c", SCOPE, "sam") as token:
            with anyio.fail_after(10):
                result = await McpToolCaller()("read_doc", {"doc_id": "d1"}, run_token=token)
                assert result["content"] == "body" and token not in json.dumps(result)
    anyio.run(check)

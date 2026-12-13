"""orgbrain search server: the search, lookup and read_doc tools over MCP streamable HTTP.

  uv run --extra app orgbrain-search                       # http://127.0.0.1:8765/mcp, Qdrant + orgbrain-models
  uv run --extra app --extra models orgbrain-search --backend local --dense binary   # in-process indexes, 197 MB dense

Long-running on purpose: indexes load once (about a minute) in a background thread, and every agent turn (Codex, the
API-key runtime, any MCP client) reuses them. Calls are serialized: the GPU models are not thread-safe.
"""

import argparse
import asyncio
import json
import logging
import sys
import threading
from concurrent.futures import Future
from pathlib import Path
from typing import Any

from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from entsearch.data import ROOT
from orgbrain.auth import token_hash
from orgbrain.config import Settings
from orgbrain.scope import Scope
from orgbrain.search import LocalSearch, SearchBackend
from orgbrain.sources import Source
from orgbrain.tools import lookup_tool, read_doc_tool, search_tool
from orgbrain.waiting import wait_for

log = logging.getLogger("orgbrain.search")

INSTRUCTIONS = """Search a company's internal knowledge: documents from its apps (Slack, Gmail, Google Drive, Confluence, \
Jira, Linear, GitHub, HubSpot, meeting transcripts), uploaded files, and facts the team asked to remember. Use `search` \
to find documents and cite each result by its ref, `lookup` for documents containing an exact phrase, and `read_doc` for a document's full text. \
Use `find_people` to find colleagues by name, role, team or topic, and `propose_memory` to propose a fact for an admin to approve."""


def structured(result: Any) -> dict:
    out = getattr(result, "structured_content", None) or getattr(result, "structuredContent", None)
    if out is None:
        raise ValueError(f"tool result has no structured content: {result!r}")
    return out


def build_server(load: "Future[SearchBackend]", app=None) -> MCPServer:
    server = MCPServer("orgbrain", instructions=INSTRUCTIONS)
    lock = asyncio.Lock()

    async def resolve(ctx: Context) -> tuple[Scope, str | None, str]:
        unauthorized = ToolError("a valid run token is required")
        try:
            headers = ctx.headers or {}
        except ValueError:
            raise unauthorized from None
        scheme, _, token = headers.get("authorization", "").partition(" ")
        if scheme.lower() != "bearer" or not token or app is None or app.redis is None:
            raise unauthorized
        data = await app.redis.get(f"run:{token}")
        if not data:
            raise unauthorized
        try:
            run = json.loads(data)
            scope = Scope.from_payload(run)
            return scope, run["user_id"], token
        except (ValueError, TypeError, KeyError, AttributeError):
            raise unauthorized from None

    async def document_result(token: str, result: dict) -> dict:
        # A free-text proposal can draw on any result the agent has already seen.
        rows = result.get("results", [result])
        restricted = [row.pop("restricted", False) for row in rows]
        if any(restricted):
            # Only API runs with an active conversation can make proposals. Never recreate expired state.
            await app.redis.set(f"private:{token}", 1, xx=True, keepttl=True)
        return result

    async def backend() -> SearchBackend:
        try:
            return await asyncio.shield(asyncio.wrap_future(load))
        except Exception as e:
            raise ToolError(f"search index failed to load: {e}") from e

    @server.tool(structured_output=True)
    async def search(ctx: Context, query: str, sources: list[Source] | None = None, k: int = 10,
                     offset: int = 0) -> dict[str, Any]:
        """Search the company's documents by meaning and keywords. Returns k (1 to 20) results with ref, doc_id,
        source, title and snippet, starting at offset (page deeper with offset=10, 20, ... up to 100). Pass sources
        only when the question clearly points at one kind of system; approved memories are always included. If
        filtered results look unrelated, search again without the filter. Cite results as [ref]."""
        scope, _, token = await resolve(ctx)
        async with lock:
            try:
                filters = [s.value for s in sources] if sources else None
                result = await asyncio.to_thread(search_tool, await backend(), query, filters, k, offset, scope=scope)
                return await document_result(token, result)
            except ValueError as e:
                raise ToolError(str(e)) from e

    @server.tool(structured_output=True)
    async def lookup(ctx: Context, phrase: str, sources: list[Source] | None = None, k: int = 10) -> dict[str, Any]:
        """Documents whose title or text contains this exact phrase (case-insensitive): a ticket key, a metric or
        config name, a customer, a person, a date as written. Use it for specifics that search ranks poorly, and to
        check which documents mention a name. Snippets show the phrase in context. Cite results as [ref]."""
        scope, _, token = await resolve(ctx)
        try:
            filters = [s.value for s in sources] if sources else None
            result = await asyncio.to_thread(lookup_tool, await backend(), phrase, filters, k, scope=scope)
            return await document_result(token, result)
        except (ValueError, NotImplementedError) as e:
            raise ToolError(str(e)) from e

    @server.tool(structured_output=True)
    async def read_doc(ctx: Context, doc_id: str, offset: int = 0) -> dict[str, Any]:
        """Text of one document by doc_id, 12,000 characters at a time. If next_offset is set, the document goes on:
        call again with offset=next_offset to read the rest."""
        scope, _, token = await resolve(ctx)
        try:
            result = await asyncio.to_thread(read_doc_tool, await backend(), doc_id, offset, scope=scope)
            return await document_result(token, result)
        except (LookupError, ValueError) as e:
            raise ToolError(str(e)) from e

    if app is not None:
        @server.tool(structured_output=True)
        async def propose_memory(ctx: Context, fact: str, conversation_id: str) -> dict[str, Any]:
            """Propose a fact, decision or convention the company should keep knowing. An admin reviews it before it
            becomes searchable as source `memory`. Always pass the conversation_id from the conversation line."""
            scope, user_id, token = await resolve(ctx)
            if not fact.strip():
                raise ToolError("fact is empty")
            if conversation_id and len(conversation_id) > 32:
                raise ToolError("conversation_id is the 32-character id from the conversation line")
            context, private = await app.redis.mget(f"conversation:{conversation_id}", f"private:{token}")
            digest = token_hash(token)
            if context not in (digest, digest.encode()) or private is None:
                raise ToolError("an active conversation is required")
            mid = await app.memories.propose(fact, user_id, conversation_id, workspace_id=scope.workspace_id,
                                             private_context=private not in (b"0", "0"))
            return {"id": mid, "status": "pending", "note": "An admin reviews it on the Memory page before it is searchable."}

        @server.tool(structured_output=True)
        async def find_people(ctx: Context, query: str, k: int = 10) -> dict[str, Any]:
            """Find colleagues by name, role, team or topic ("who handles renewals", "Maya", "SRE"). Returns name, email,
            role, team, topics and where they show up. Roles and topics are inferred from the record, so say so when it
            matters."""
            scope, _, _ = await resolve(ctx)
            if app.people is None:
                raise ToolError("people directory is not configured")
            results = await app.people.find(query, max(1, min(k, 20)), workspace_id=scope.workspace_id)
            return {"query": query, "results": results}

    return server


def make_backend(name: str, data_dir: Path, dense: str, device: str) -> SearchBackend:
    if name == "local":
        return LocalSearch.load(data_dir, dense=dense, device=device)
    if name == "qdrant":
        from qdrant_client import QdrantClient

        from orgbrain.qdrant_store import CHUNKS, DOCS, QdrantSearch

        settings = Settings.from_env()
        probe = QdrantClient(url=settings.qdrant_url, timeout=120)
        counts = wait_for(lambda: {c: probe.count(c).count for c in (DOCS, CHUNKS)},
                          "the index in qdrant (run orgbrain demo)", timeout=float("inf"), every=10)
        backend = QdrantSearch.connect(settings)
        log.info("model service: %s", wait_for(backend.models.health, "model service"))
        for c, n in counts.items():
            log.info("%s: %s points", c, n)
        return backend
    raise ValueError(f"unknown backend {name!r}; use local or qdrant")


def start_loading(backend: str, data_dir: Path, dense: str, device: str) -> "Future[SearchBackend]":
    fut: Future = Future()

    def run() -> None:
        try:
            log.info("loading %s backend", backend)
            fut.set_result(make_backend(backend, data_dir, dense, device))
            log.info("ready")
        except Exception as e:
            log.exception("backend failed to load")
            fut.set_exception(e)

    threading.Thread(target=run, name="orgbrain-load", daemon=True).start()
    return fut


def main() -> None:
    p = argparse.ArgumentParser(prog="orgbrain-search", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--backend", choices=["local", "qdrant"], default="qdrant")
    p.add_argument("--data-dir", type=Path, default=ROOT / "data")
    p.add_argument("--dense", choices=["fp16", "binary"], default="fp16")
    p.add_argument("--device", default="cuda")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8765)
    a = p.parse_args()
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(asctime)s %(name)s %(message)s")
    from redis.asyncio import Redis
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from orgbrain.memory import AppStores, MemoryStore
    from orgbrain.people import PeopleStore

    sessions = async_sessionmaker(create_async_engine(Settings.from_env().database_url), expire_on_commit=False)
    app = AppStores(MemoryStore(sessions), PeopleStore(sessions), Redis.from_url(Settings.from_env().redis_url))
    build_server(start_loading(a.backend, a.data_dir, a.dense, a.device), app).run("streamable-http", host=a.host, port=a.port)


if __name__ == "__main__":
    main()

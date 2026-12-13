"""orgbrain API: one agent turn per request, every step streamed as a server-sent event.

  uv run --extra app alembic upgrade head               # once, with docker compose up
  uv run --extra app orgbrain-search                     # first, in its own terminal
  uv run --extra app orgbrain-api                        # Codex on your ChatGPT plan, model gpt-6-luna
  uv run --extra app orgbrain-api --runtime api --base-url https://openrouter.ai/api/v1 --model openai/gpt-5-mini
"""

import argparse
import asyncio
import json
import os
import secrets
import time
import uuid
from contextlib import aclosing, asynccontextmanager
from dataclasses import asdict
from pathlib import Path

from anyio import CancelScope
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, field_validator
from sqlalchemy.ext.asyncio import create_async_engine
from sse_starlette.sse import EventSourceResponse

from orgbrain.accounts import register_accounts
from orgbrain.answer import collect_hits, collect_people, finalize
from orgbrain.auth import Admin, SignedIn, SlackCaller, TurnCaller, token_hash
from orgbrain.config import Settings
from orgbrain.connections import router as connections_router
from orgbrain.connectors.folder import sync_folder
from orgbrain.db import ConnectorSource, ConversationStore
from orgbrain.docs import DocReader
from orgbrain.instructions import instructions
from orgbrain.memory import MemoryStore
from orgbrain.people import PeopleStore
from orgbrain.runtime.events import Done, Message, ToolCall, ToolResult
from orgbrain.runtime_settings import RuntimeConfig, RuntimeSettings, build_runtime
from orgbrain.scope import REDWOOD, Scope
from orgbrain.uploads import document_is_current, save_uploads, sources_overview, upload_id, upload_root

RUN_TIMEOUT = 900


@asynccontextmanager
async def run_token(redis, cid: str, scope: Scope, user_id: str | None, private_context: bool = False):
    token = secrets.token_urlsafe(32)
    key, conversation = f"run:{token}", f"conversation:{cid}"
    async with redis.pipeline() as pipe:
        pipe.set(key, json.dumps({"user_id": user_id, **asdict(scope)}), ex=RUN_TIMEOUT + 60)
        pipe.set(f"private:{token}", int(private_context), ex=RUN_TIMEOUT + 60)
        # Bind proposals to this run even before its first turn has been saved.
        pipe.set(conversation, token_hash(token), ex=RUN_TIMEOUT + 60)
        await pipe.execute()
    try:
        async with asyncio.timeout(RUN_TIMEOUT):
            yield token
    finally:
        with CancelScope(shield=True):
            await redis.delete(key, conversation, f"private:{token}")


class AskRequest(BaseModel):
    message: str
    conversation_id: str | None = None
    rerun: bool = False
    cache: bool = True


class SettingsRequest(BaseModel):
    runtime: str
    model: str
    effort: str = "low"
    base_url: str | None = None
    api_key_env: str = "OPENAI_API_KEY"


class ProposeRequest(BaseModel):
    text: str
    conversation_id: str | None = None

    @field_validator("text")
    @classmethod
    def not_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("text is empty")
        return v.strip()


def create_app(runtime, store: ConversationStore, memories=None, people=None, cache=None, embed=None,
               docs: DocReader | None = None, uploads: Path | None = None,
               runtimes: RuntimeSettings | None = None, *, redis, syncd=None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_app):
        if docs is not None:
            await asyncio.to_thread(docs.counts, REDWOOD)
        yield

    app = FastAPI(title="orgbrain", lifespan=lifespan)
    app.state.sessions = store.sessions
    app.state.redis = redis
    app.state.syncd = syncd
    app.include_router(connections_router)
    people = people or PeopleStore(store.sessions)
    memories = memories or MemoryStore(store.sessions)
    register_accounts(app, people)
    busy = asyncio.Lock()
    syncing = asyncio.Lock()

    @app.get("/api/health")
    async def health():
        if runtimes is None:
            return {"status": "ok", "runtime": runtime.name, "model": None}
        cfg = await runtimes.get()
        return {"status": "ok", "runtime": cfg.runtime, "model": cfg.model}

    @app.get("/api/settings")
    async def get_settings(caller: SignedIn):
        cfg = await runtimes.get(caller.workspace_id)
        return {"runtime": asdict(cfg), "env_present": cfg.api_key_env in os.environ}

    @app.put("/api/settings")
    async def put_settings(req: SettingsRequest, caller: Admin):
        try:
            return asdict(await runtimes.set(RuntimeConfig(**req.model_dump()), caller.workspace_id))
        except ValueError as e:
            return JSONResponse({"error": str(e)}, status_code=422)

    @app.get("/api/documents/{doc_id:path}")
    async def document(doc_id: str, caller: SignedIn):
        scope = Scope.from_caller(caller)
        if docs is not None and await document_is_current(store.sessions, doc_id, scope):
            if doc := await asyncio.to_thread(docs.get, doc_id, scope=scope):
                return doc
        return JSONResponse({"error": f"no document {doc_id}"}, status_code=404)

    @app.get("/api/people")
    async def find_people(caller: SignedIn, q: str = "", k: int = 20):
        return await people.find(q, min(k, 100), workspace_id=caller.workspace_id)

    @app.get("/api/people/{pid}")
    async def person(pid: str, caller: SignedIn):
        p = await people.get(pid, workspace_id=caller.workspace_id)
        return p if p else JSONResponse({"error": f"no person {pid}"}, status_code=404)

    @app.get("/api/sources")
    async def sources(caller: SignedIn):
        return await sources_overview(store.sessions, docs, Scope.from_caller(caller))

    @app.post("/api/sources/uploads")
    async def upload(caller: SignedIn, files: list[UploadFile] = File(...)):
        root = upload_root(uploads, caller.workspace_id)
        source_id = upload_id(caller.workspace_id)
        async with syncing:
            async with store.sessions.begin() as s:
                source = await s.get(ConnectorSource, source_id)
                if source and source.workspace_id != caller.workspace_id:
                    raise HTTPException(409, "upload source unavailable")
                try:
                    saved = await asyncio.to_thread(save_uploads, root, [(f.filename or "", await f.read()) for f in files])
                except ValueError as e:
                    return JSONResponse({"error": str(e)}, status_code=422)
                if source is None:
                    s.add(ConnectorSource(id=source_id, kind="folder", workspace_id=caller.workspace_id,
                                          config={"path": str(root.resolve())}))
            return {"saved": saved, **asdict(await sync_folder(store.sessions, source_id, root, caller.workspace_id))}

    @app.post("/api/sources/{source_id}/sync")
    async def sync(source_id: str, caller: SignedIn):
        if source_id == "uploads":
            source_id = upload_id(caller.workspace_id)
        async with store.sessions() as s:
            src = await s.get(ConnectorSource, source_id)
        if src is None or src.workspace_id != caller.workspace_id or src.kind != "folder":
            return JSONResponse({"error": f"no folder source {source_id}"}, status_code=404)
        path = (src.config or {}).get("path")
        if not path or not Path(path).is_dir():
            return JSONResponse({"error": f"{path} no longer exists"}, status_code=409)
        async with syncing:
            return asdict(await sync_folder(store.sessions, source_id, Path(path), caller.workspace_id))

    @app.get("/api/memories")
    async def list_memories(caller: SignedIn, status: str | None = None):
        return await memories.list(status, workspace_id=caller.workspace_id, user_id=caller.user_id)

    @app.post("/api/memories")
    async def propose(req: ProposeRequest, caller: SignedIn):
        private_context = False
        if req.conversation_id is not None:
            conversation = await store.owned(req.conversation_id, caller.user_id, caller.workspace_id)
            if not conversation:
                raise HTTPException(404, "no conversation")
            private_context = conversation.private_context
        return {"id": await memories.propose(req.text, caller.user_id, req.conversation_id, workspace_id=caller.workspace_id,
                                             private_context=private_context)}

    @app.post("/api/memories/{memory_id}/{action}")
    async def decide(memory_id: int, action: str, caller: TurnCaller):
        try:
            return await memories.decide(memory_id, action, caller.user_id, workspace_id=caller.workspace_id,
                                         slack=isinstance(caller, SlackCaller))
        except PermissionError as e:
            return JSONResponse({"error": str(e)}, status_code=403)
        except LookupError as e:
            return JSONResponse({"error": str(e)}, status_code=404)
        except ValueError as e:
            return JSONResponse({"error": str(e)}, status_code=409)

    @app.get("/api/conversations")
    async def conversations(caller: SignedIn):
        return await store.list_for(caller.user_id, caller.workspace_id)

    @app.get("/api/conversations/{cid}")
    async def conversation(cid: str, caller: SignedIn):
        c = await store.get(cid, caller.user_id, caller.workspace_id)
        return c if c else JSONResponse({"error": f"no conversation {cid}"}, status_code=404)

    @app.post("/api/ask")
    async def ask(req: AskRequest, caller: TurnCaller):
        slack = isinstance(caller, SlackCaller)
        scope = Scope.from_caller(caller)
        # Participants in one Slack thread can have different private search histories.
        cid = req.conversation_id or uuid.uuid4().hex
        if slack:
            cid = token_hash(json.dumps([scope.workspace_id, scope.principals, cid]))[:32]
        existing = None
        if req.conversation_id is not None:
            existing = await store.owned(cid, caller.user_id, caller.workspace_id, slack=slack)
            if not existing and not slack:
                raise HTTPException(404, "no conversation")
        if busy.locked():
            return JSONResponse({"error": "busy: one question at a time"}, status_code=409)
        owner = existing.user_id if existing else caller.user_id
        person_id = caller.user_id if slack else caller.acting_as
        person = await people.get(person_id, workspace_id=caller.workspace_id) if person_id else None
        who = ""
        if person:
            who = f"Teammate: {person['name']}, id {person_id}; "
        elif not slack:
            who = f"Teammate: {caller.name}, id {caller.user_id}; "

        async def stream():
            async with busy:
                start, results, text = time.perf_counter(), [], ""
                try:
                    rt = await runtimes.runtime(caller.workspace_id) if runtimes is not None else runtime
                    use_cache = cache is not None and embed is not None and req.conversation_id is None and req.cache
                    qvec = await asyncio.to_thread(embed, req.message) if use_cache else None
                    hit = None
                    if qvec is not None and not req.rerun:
                        hit = await cache.get(qvec, scope=scope, acting_as=person_id)
                    if hit and docs is not None:
                        # A permission change may race a cache write from a run that started before it.
                        ids = hit.get("doc_ids", [citation["doc_id"] for citation in hit["citations"]])
                        if await asyncio.to_thread(docs.has, ids, scope=scope) != set(ids):
                            hit = None
                    if hit:
                        answer = {k: hit[k] for k in ("text", "citations")}
                        await store.save_turn(cid, rt.name, None, req.message, answer["text"], answer["citations"],
                                              user_id=owner, workspace_id=caller.workspace_id,
                                              private_context=hit.get("private_context", True))
                        yield {"event": "answer", "data": json.dumps({**answer, "conversation_id": cid, "from_cache": True})}
                        yield {"event": "done", "data": json.dumps({"seconds": round(time.perf_counter() - start, 2), "from_cache": True})}
                        return
                    prior = existing.runtime_session_id if existing and existing.runtime == rt.name else None
                    message = req.message
                    if prior is None and existing and (msgs := await store.messages(cid)):
                        earlier = "\n".join(f"{m['role']}: {m['text']}" for m in msgs)
                        message = f"Earlier in this conversation:\n{earlier}\n\n{message}"
                    message = f"({who}conversation {cid})\n\n{message}"
                    private_context = bool(existing and existing.private_context)
                    async with run_token(redis, cid, scope, caller.user_id, private_context) as token, \
                            aclosing(rt.run(message, prior, run_token=token)) as events:
                        async for ev in events:
                            if isinstance(ev, ToolCall):
                                yield {"event": "step", "data": json.dumps({"kind": "tool_call", "tool": ev.tool, "arguments": ev.arguments})}
                            elif isinstance(ev, ToolResult):
                                if ev.result:
                                    results.append(ev.result)
                                count = len(ev.result["results"]) if ev.result and "results" in ev.result else None
                                step = {"kind": "tool_result", "tool": ev.tool, "count": count, "error": ev.error}
                                if ev.tool == "propose_memory" and ev.result and "id" in ev.result:
                                    step["memory_id"] = ev.result["id"]
                                yield {"event": "step", "data": json.dumps(step)}
                            elif isinstance(ev, Message):
                                text = ev.text
                                yield {"event": "message", "data": json.dumps({"text": ev.text})}
                            elif isinstance(ev, Done):
                                hits = collect_hits(results)
                                answer = asdict(finalize(text, hits, collect_people(results)))
                                private_context = await redis.get(f"private:{token}") not in (b"0", "0")
                                await store.save_turn(cid, rt.name, ev.session_id, req.message, answer["text"],
                                                      answer["citations"], user_id=owner, workspace_id=caller.workspace_id,
                                                      private_context=private_context)
                                if qvec is not None:
                                    cached = {**answer, "doc_ids": [hit["doc_id"] for hit in hits.values()],
                                              "private_context": private_context}
                                    await cache.put(req.message, qvec, cached, scope=scope, acting_as=person_id)
                                yield {"event": "answer", "data": json.dumps({**answer, "conversation_id": cid})}
                                yield {"event": "done", "data": json.dumps({"seconds": round(time.perf_counter() - start, 2), "usage": ev.usage})}
                except TimeoutError:
                    yield {"event": "error", "data": json.dumps({"message": "answer timed out"})}
                except Exception as e:
                    yield {"event": "error", "data": json.dumps({"message": str(e)})}

        # no-transform: proxies that compress (Next's rewrite does) must not gzip the stream, gzip buffers it.
        return EventSourceResponse(stream(), headers={"Cache-Control": "no-store, no-transform"})

    return app


def main() -> None:
    import uvicorn

    p = argparse.ArgumentParser(prog="orgbrain-api", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--runtime", choices=["codex", "api"], default="codex")
    p.add_argument("--model", default="gpt-6-luna")
    p.add_argument("--effort", default="low", help="reasoning effort (codex runtime)")
    p.add_argument("--mcp-url", default=Settings.from_env().mcp_url)
    p.add_argument("--base-url", help="OpenAI-compatible endpoint (api runtime)")
    p.add_argument("--api-key-env", default="OPENAI_API_KEY")
    p.add_argument("--company", default="Redwood Inference")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8000)
    a = p.parse_args()
    rules = instructions(a.company)
    defaults = RuntimeConfig(runtime=a.runtime, model=a.model, effort=a.effort, base_url=a.base_url,
                             api_key_env=a.api_key_env)
    from redis.asyncio import Redis

    from orgbrain.cache import SemanticCache
    from orgbrain.models_client import ModelsClient

    settings = Settings.from_env()
    store = ConversationStore(create_async_engine(settings.database_url))
    runtimes = RuntimeSettings(store.sessions, defaults, lambda cfg: build_runtime(cfg, a.mcp_url, rules))
    redis = Redis.from_url(settings.redis_url)
    uvicorn.run(create_app(None, store, redis=redis, cache=SemanticCache(redis),
                           embed=ModelsClient(settings.models_url).embed_query,
                           docs=DocReader(settings.docstore_path, settings.live_path),
                           uploads=settings.uploads_path, runtimes=runtimes), host=a.host, port=a.port)


if __name__ == "__main__":
    main()

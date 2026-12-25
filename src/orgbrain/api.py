"""orgbrain API. Start orgbrain-runner separately to process answer jobs."""

import argparse
import asyncio
import json
import os
import uuid
from contextlib import asynccontextmanager
from dataclasses import asdict
from pathlib import Path

from fastapi import FastAPI, File, Header, HTTPException, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine
from sse_starlette.sse import EventSourceResponse

from orgbrain.accounts import register_accounts
from orgbrain.auth import Admin, SignedIn, SlackCaller, TurnCaller, limit_ask, token_hash
from orgbrain.config import Settings
from orgbrain.connections import router as connections_router
from orgbrain.connectors.folder import sync_folder
from orgbrain.db import ConnectorSource, ConversationStore, Run
from orgbrain.docs import DocReader
from orgbrain.memory import MemoryStore
from orgbrain.people import PeopleStore
from orgbrain.runs import ACTIVE, enqueue_run, read_events
from orgbrain.runtime_settings import RuntimeConfig, RuntimeSettings, runtime_args
from orgbrain.scope import REDWOOD, Scope
from orgbrain.uploads import document_is_current, save_uploads, sources_overview, upload_id, upload_root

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


def create_app(store: ConversationStore, memories=None, people=None,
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
    runtimes = runtimes or RuntimeSettings(store.sessions, RuntimeConfig())
    syncing = asyncio.Lock()

    @app.get("/api/health")
    async def health():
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

    @app.post("/api/ask", status_code=202)
    async def ask(req: AskRequest, caller: TurnCaller):
        slack = isinstance(caller, SlackCaller)
        scope = Scope.from_caller(caller)
        # A channel thread is one conversation for everyone in it. DMs differ by person.
        cid = req.conversation_id or uuid.uuid4().hex
        if slack:
            cid = token_hash(json.dumps([scope.workspace_id, scope.principals, cid]))[:32]
        if req.conversation_id is not None:
            existing = await store.owned(cid, caller.user_id, caller.workspace_id, slack=slack)
            if not existing and not slack:
                raise HTTPException(404, "no conversation")
        await limit_ask(redis, caller)
        person_id = caller.user_id if slack else caller.acting_as
        person = await people.get(person_id, workspace_id=caller.workspace_id) if person_id else None
        who = ""
        if person:
            who = f"Teammate: {person['name']}, id {person_id}; "
        elif not slack:
            who = f"Teammate: {caller.name}, id {caller.user_id}; "

        run = Run(id=uuid.uuid4().hex, workspace_id=caller.workspace_id, user_id=caller.user_id,
                  slack=slack, conversation_id=cid, question=req.message)
        await enqueue_run(store.sessions, redis, run, scope, person_id, who,
                          req.cache and req.conversation_id is None, req.rerun)
        return {"run_id": run.id, "conversation_id": cid}

    async def owned_run(run_id, caller):
        async with store.sessions() as session:
            run = await session.get(Run, run_id)
            if (run is None or run.workspace_id != caller.workspace_id or run.user_id != caller.user_id
                    or run.slack != isinstance(caller, SlackCaller)):
                raise HTTPException(404, "no run")
            return run

    @app.get("/api/runs")
    async def active_runs(caller: SignedIn, status: str = "active"):
        if status != "active":
            raise HTTPException(422, "expected status=active")
        async with store.sessions() as session:
            rows = await session.scalars(select(Run).where(
                Run.workspace_id == caller.workspace_id, Run.user_id == caller.user_id,
                Run.slack.is_(False), Run.status.in_(ACTIVE)).order_by(Run.created_at.desc(), Run.id.desc()))
            return [{"run_id": run.id, "conversation_id": run.conversation_id,
                     "question": run.question, "status": run.status} for run in rows]

    @app.get("/api/runs/{run_id}/events")
    async def events(run_id: str, caller: TurnCaller,
                     last_event_id: str = Header("0-0", pattern=r"^[0-9]{1,20}-[0-9]{1,20}$")):
        run = await owned_run(run_id, caller)
        # no-transform: proxies that compress (Next's rewrite does) must not gzip the stream, gzip buffers it.
        return EventSourceResponse(read_events(redis, run, last_event_id), ping=15,
                                   headers={"Cache-Control": "no-store, no-transform"})

    @app.post("/api/runs/{run_id}/cancel")
    async def cancel(run_id: str, caller: TurnCaller):
        run = await owned_run(run_id, caller)
        if run.status in ACTIVE:
            await redis.set(f"cancel:{run_id}", 1, ex=86400)
        return {"ok": True}

    return app


def main() -> None:
    import uvicorn
    from orgbrain.config import redis_client

    parser = argparse.ArgumentParser(prog="orgbrain-api")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    args, defaults = runtime_args(parser)
    settings = Settings.from_env()
    store = ConversationStore(create_async_engine(settings.database_url))
    runtimes = RuntimeSettings(store.sessions, defaults)
    redis = redis_client(settings.redis_url)
    uvicorn.run(create_app(store, redis=redis, docs=DocReader(settings.docstore_path, settings.live_path),
                           uploads=settings.uploads_path, runtimes=runtimes), host=args.host, port=args.port)

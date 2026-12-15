import json

import fakeredis
import httpx
from sqlalchemy.ext.asyncio import create_async_engine

from orgbrain.api import create_app
from orgbrain.auth import session_data
from orgbrain.db import Base, ConversationStore, Membership, User, Workspace
from orgbrain.runner import Runner
from orgbrain.runtime_settings import RuntimeConfig, RuntimeSettings
from orgbrain.runtime.events import Done, Message, ToolCall, ToolResult

HIT = {"ref": "a1b2c3", "doc_id": "d1", "source": "confluence", "title": "Runbook", "snippet": "", "score": 1.0}


class FakeRuntime:
    name = "fake"

    def __init__(self):
        self.sessions = []

    async def run(self, message, session_id=None, *, run_token):
        self.sessions.append(session_id)
        yield ToolCall("search", {"query": message})
        yield ToolResult("search", {"query": message}, {"results": [HIT]}, None)
        yield Message("Pin the previous tag [a1b2c3].")
        yield Done("sess-1", {"input_tokens": 5})


def parse_sse(text):
    events, name = [], None
    for line in text.splitlines():
        if line.startswith("event:"):
            name = line.split(":", 1)[1].strip()
        elif line.startswith("data:"):
            events.append((name, json.loads(line.split(":", 1)[1].strip())))
    return events


async def app_for(runtime, *, setup=True, cache=None, embed=None, db_path=None, **kwargs):
    # Concurrent turns need separate SQLite connections for overlapping transactions.
    engine = create_async_engine(f"sqlite+aiosqlite:///{db_path.as_posix()}" if db_path else "sqlite+aiosqlite://")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    store = ConversationStore(engine)
    redis = fakeredis.aioredis.FakeRedis()
    async with store.sessions.begin() as s:
        s.add(Workspace(id="redwood", name="Redwood Inference", slug="redwood", kind="demo"))
        if setup:
            s.add(User(id="maria", email="maria@example.org", name="Maria Lopez", password_hash="unused"))
            await s.flush()
            s.add(Membership(user_id="maria", workspace_id="redwood", role="admin"))
            await redis.set("session:test", session_data("maria", "redwood"))
    runtimes = RuntimeSettings(store.sessions, RuntimeConfig(), lambda cfg: runtime)
    app = create_app(store, redis=redis, runtimes=runtimes, **kwargs)
    app.state.runner = Runner(store, redis, runtimes, cache=cache, embed=embed, docs=kwargs.get("docs"))
    await app.state.runner.ensure_group()
    return app, store


def client(app, *, signed_in=True, ip="127.0.0.1", base_url="http://t", auto_run=True):
    async def consume(response):
        if auto_run and response.request.url.path == "/api/ask" and response.status_code == 202:
            await app.state.runner.consume_once()

    transport = httpx.ASGITransport(app=app, client=(ip, 1234))
    return httpx.AsyncClient(transport=transport, base_url=base_url, event_hooks={"response": [consume]},
                             headers={"Origin": base_url},
                             cookies={"ob_session": "test"} if signed_in else {})


async def ask_events(c, body):
    response = await c.post("/api/ask", json=body)
    assert response.status_code == 202, response.text
    stream = await c.get(f"/api/runs/{response.json()['run_id']}/events")
    assert stream.status_code == 200
    return parse_sse(stream.text)


async def ask(app, body):
    async with client(app) as c:
        return await ask_events(c, body)

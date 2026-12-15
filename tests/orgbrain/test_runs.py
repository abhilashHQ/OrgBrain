import asyncio
import sqlite3
import sys

import pytest
from alembic import command
from alembic.config import Config

from api_helpers import FakeRuntime, app_for, client, parse_sse
from orgbrain.auth import session_data
from orgbrain.db import Membership, Run, User, Workspace
from orgbrain.runner import RUN_TIMEOUT, Runner
from orgbrain.runs import GROUP, STREAM
from orgbrain.runtime.codex import CodexConfig, CodexRuntime
from orgbrain.slack.api_client import OrgbrainApi


@pytest.fixture
def anyio_backend():
    return "asyncio"


def test_runs_migration(tmp_path):
    db = tmp_path / "runs.db"
    config = Config("alembic.ini")
    config.set_main_option("sqlalchemy.url", f"sqlite+aiosqlite:///{db.as_posix()}")
    command.upgrade(config, "0008")
    with sqlite3.connect(db) as conn:
        indexes = {row[1] for row in conn.execute("PRAGMA index_list(runs)")}
        assert {"ix_runs_status_created", "ix_runs_workspace_status"} <= indexes
        conn.execute("INSERT INTO runs (id, workspace_id, conversation_id, question) VALUES ('1','redwood','2','q')")
        assert conn.execute("SELECT status, slack, user_id FROM runs").fetchone() == ("queued", 0, None)
    command.downgrade(config, "0007")
    with sqlite3.connect(db) as conn:
        assert not conn.execute("PRAGMA table_info(runs)").fetchall()


async def submit(c, question="q", **extra):
    response = await c.post("/api/ask", json={"message": question, **extra})
    assert response.status_code == 202, response.text
    assert len(response.json()["conversation_id"]) == 32
    return response.json()["run_id"]


async def events(c, run_id):
    response = await c.get(f"/api/runs/{run_id}/events")
    assert response.status_code == 200
    return parse_sse(response.text)


class WaitingRuntime(FakeRuntime):
    def __init__(self):
        super().__init__()
        self.entered = asyncio.Queue()
        self.release = asyncio.Event()

    async def run(self, message, session_id=None, *, run_token):
        self.entered.put_nowait(message)
        await self.release.wait()
        async for event in super().run(message, session_id, run_token=run_token):
            yield event


@pytest.mark.anyio
async def test_third_ask_waits_for_a_process_slot(monkeypatch, tmp_path):
    monkeypatch.setenv("ORGBRAIN_RUN_WORKSPACE_CONCURRENCY", "3")
    runtime = WaitingRuntime()
    app, store = await app_for(runtime, db_path=tmp_path / "runs.db")
    runner = app.state.runner
    async with client(app, auto_run=False) as c, asyncio.timeout(10):
        ids = await asyncio.gather(*(submit(c, str(i)) for i in range(3)))
        queued = await app.state.redis.xrange(STREAM)
        assert {fields[b"run_id"].decode() for _, fields in queued} == set(ids)
        ids = [fields[b"run_id"].decode() for _, fields in queued]
        tasks = [asyncio.create_task(runner.consume_once()) for _ in ids]
        await runtime.entered.get()
        await runtime.entered.get()
        assert runtime.entered.empty()
        active = (await c.get("/api/runs?status=active")).json()
        assert {r["run_id"]: r["status"] for r in active} == dict(zip(ids, ["running", "running", "queued"]))
        runtime.release.set()
        await asyncio.gather(*tasks)
        for run_id in ids:
            replay = await events(c, run_id)
            assert replay[0][0] == "queued" and replay[0][1]["ahead"] >= 0
            assert replay[1][0] == "started" and replay[-1][0] == "done"
            assert 0 < await app.state.redis.ttl(f"orgbrain:run:{run_id}") <= 3600
        assert not (await c.get("/api/runs?status=active")).json()
        assert not await app.state.redis.xlen(STREAM)
        assert not await app.state.redis.keys("orgbrain:running:*")
    await store.sessions.kw["bind"].dispose()


@pytest.mark.anyio
async def test_demo_limit_shared_by_runners_and_blocked_job_retried():
    runtime = WaitingRuntime()
    app, store = await app_for(runtime)
    first = app.state.runner
    second = Runner(store, app.state.redis, first.runtimes)
    await second.ensure_group()
    async with client(app, auto_run=False) as c, asyncio.timeout(10):
        await submit(c)
        waiting = await submit(c)
        running = asyncio.create_task(first.consume_once())
        await runtime.entered.get()
        await second.consume_once()
        assert (await app.state.redis.xpending(STREAM, GROUP))["pending"] == 2
        assert runtime.entered.empty()
        async with store.sessions() as session:
            assert (await session.get(Run, waiting)).status == "queued"
        runtime.release.set()
        await running
        await second.consume_once()
        replay = await events(c, waiting)
        assert replay[0] == ("queued", {"ahead": 1})
        assert replay[-1][0] == "done"
        assert (await app.state.redis.xpending(STREAM, GROUP))["pending"] == 0
        assert len(runtime.sessions) == 2


@pytest.mark.anyio
async def test_sse_resume_on_another_api_process():
    from orgbrain.api import create_app

    app, store = await app_for(FakeRuntime())
    other = create_app(store, redis=app.state.redis)
    async with client(app) as c, client(other, auto_run=False) as reconnect, asyncio.timeout(5):
        path = f"/api/runs/{await submit(c)}/events"
        full = (await c.get(path)).text
        ids = [line[4:] for line in full.splitlines() if line.startswith("id: ")]
        assert len(ids) == len(set(ids)) == len(parse_sse(full))
        rest = await reconnect.get(path, headers={"Last-Event-ID": ids[2]})
        assert parse_sse(rest.text) == parse_sse(full)[3:]
        assert (await reconnect.get(path, headers={"Last-Event-ID": ids[-1]})).text == ""


@pytest.mark.anyio
async def test_cancel_queued_never_enters_runtime():
    runtime = FakeRuntime()
    app, store = await app_for(runtime)
    async with client(app, auto_run=False) as c:
        run_id = await submit(c)
        assert (await c.post(f"/api/runs/{run_id}/cancel")).status_code == 200
        await app.state.runner.consume_once()
        assert [name for name, _ in await events(c, run_id)] == ["queued", "cancelled"]
        async with store.sessions() as session:
            run = await session.get(Run, run_id)
            assert run.status == "cancelled" and run.started_at is None and run.finished_at
        assert not runtime.sessions


@pytest.mark.anyio
async def test_cancel_terminates_silent_codex(tmp_path, monkeypatch):
    processes = []
    spawn = asyncio.create_subprocess_exec

    async def record(*args, **kwargs):
        proc = await spawn(*args, **kwargs)
        processes.append(proc)
        return proc

    monkeypatch.setattr(asyncio, "create_subprocess_exec", record)
    script = "import sys,time,pathlib; sys.stdin.read(); pathlib.Path('ready').touch(); time.sleep(60)"
    cfg = CodexConfig(command=[sys.executable, "-c", script], workdir=tmp_path)
    app, store = await app_for(CodexRuntime(cfg, instructions="RULES"))
    async with client(app, auto_run=False) as c, asyncio.timeout(10):
        run_id = await submit(c)
        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(app.state.runner.consume_once())
            while not (tmp_path / "ready").exists():
                await asyncio.sleep(0.02)
            await c.post(f"/api/runs/{run_id}/cancel")
        assert processes[0].returncode is not None
        assert (await events(c, run_id))[-1][0] == "cancelled"
        assert not await app.state.redis.keys("run:*")
        async with store.sessions() as session:
            assert (await session.get(Run, run_id)).status == "cancelled"


@pytest.mark.anyio
async def test_run_routes_hide_other_users_workspaces_and_slack_runs():
    app, store = await app_for(FakeRuntime())
    redis = app.state.redis
    async with store.sessions.begin() as session:
        session.add(User(id="bob", email="bob@example.org", name="Bob", password_hash="unused"))
        session.add(Workspace(id="team", name="Team", slug="team", kind="team"))
        await session.flush()
        session.add(Membership(user_id="bob", workspace_id="redwood", role="member"))
        session.add(Membership(user_id="maria", workspace_id="team", role="member"))
    async with client(app, auto_run=False) as c, client(app, signed_in=False, auto_run=False) as other:
        run_id = await submit(c)
        for user, workspace in [("bob", "redwood"), ("maria", "team")]:
            await redis.set("session:other", session_data(user, workspace))
            other.cookies.set("ob_session", "other")
            assert (await other.get(f"/api/runs/{run_id}/events")).status_code == 404
            assert (await other.post(f"/api/runs/{run_id}/cancel")).status_code == 404
            assert (await other.get("/api/runs?status=active")).json() == []
        slack = OrgbrainApi("http://t", redis, "redwood", c)
        path = f"/api/runs/{run_id}/events"
        assert (await c.get(path, headers=await slack.headers(path, "maria"))).status_code == 404
        headers = await slack.headers("/api/ask", "maria", "thread")
        response = await c.post("/api/ask", json={"message": "q", "conversation_id": "thread"}, headers=headers)
        path = f"/api/runs/{response.json()['run_id']}/cancel"
        assert (await c.post(path)).status_code == 404
        assert (await c.post(path, headers=await slack.headers(path, "maria"))).status_code == 200


@pytest.mark.anyio
async def test_reclaim_fails_stale_pending_run_without_repeating_it():
    runtime = FakeRuntime()
    app, store = await app_for(runtime)
    redis = app.state.redis
    async with client(app, auto_run=False) as c, asyncio.timeout(5):
        run_id = await submit(c)
        stream = await redis.xreadgroup(GROUP, "old", {STREAM: ">"})
        entry_id = stream[0][1][0][0]
        async with store.sessions.begin() as session:
            (await session.get(Run, run_id)).status = "running"
        await app.state.runner.reclaim()
        assert (await redis.xpending(STREAM, GROUP))["pending"] == 1
        await redis.xclaim(STREAM, GROUP, "old", 0, [entry_id], idle=(RUN_TIMEOUT + 61) * 1000)
        await app.state.runner.reclaim()
        assert not runtime.sessions
        assert (await events(c, run_id))[-1] == ("error", {"message": "runner restarted"})
        assert (await redis.xpending(STREAM, GROUP))["pending"] == 0
        async with store.sessions() as session:
            run = await session.get(Run, run_id)
            assert run.status == "failed" and run.error == "runner restarted"


@pytest.mark.anyio
async def test_reclaim_starts_a_queued_run_a_dead_runner_held():
    runtime = FakeRuntime()
    app, store = await app_for(runtime)
    redis = app.state.redis
    async with client(app, auto_run=False) as c, asyncio.timeout(5):
        run_id = await submit(c)
        stream = await redis.xreadgroup(GROUP, "old", {STREAM: ">"})
        await redis.xclaim(STREAM, GROUP, "old", 0, [stream[0][1][0][0]], idle=(RUN_TIMEOUT + 61) * 1000)
        await app.state.runner.reclaim()
        assert runtime.sessions
        assert (await redis.xpending(STREAM, GROUP))["pending"] == 0
        async with store.sessions() as session:
            assert (await session.get(Run, run_id)).status == "done"


@pytest.mark.anyio
async def test_ask_bucket_rejects_seventh_ask():
    app, _ = await app_for(FakeRuntime())
    async with client(app, auto_run=False) as c:
        for _ in range(6):
            await submit(c)
        response = await c.post("/api/ask", json={"message": "again"})
        assert response.status_code == 429 and 0 < int(response.headers["Retry-After"]) <= 10
        assert await app.state.redis.xlen(STREAM) == 6

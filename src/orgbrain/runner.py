"""Consume answer jobs independently of API connections."""

import argparse
import asyncio
import json
import logging
import os
import secrets
import time
import uuid
from collections import deque
from contextlib import aclosing, asynccontextmanager, suppress
from dataclasses import asdict
from datetime import timezone

from anyio import CancelScope
from prometheus_client import Counter, Gauge, Histogram, start_http_server
from redis.exceptions import ResponseError
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import create_async_engine

from orgbrain.answer import collect_hits, collect_people, finalize
from orgbrain.auth import token_hash
from orgbrain.cache import SemanticCache
from orgbrain.config import Settings, redis_client
from orgbrain.db import ConversationStore, Run, Workspace
from orgbrain.docs import DocReader
from orgbrain.instructions import instructions
from orgbrain.models_client import ModelsClient
from orgbrain.runs import ACTIVE, GROUP, STREAM, ahead, publish
from orgbrain.runtime.events import Done, Message, ToolCall, ToolResult
from orgbrain.runtime_settings import RuntimeSettings, build_runtime, runtime_args
from orgbrain.scope import Scope

log = logging.getLogger("orgbrain.runner")
DEPTH = Gauge("orgbrain_run_queue_depth", "Queued answer runs")
BUCKETS = (0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600, 900)
WAIT = Histogram("orgbrain_run_wait_seconds", "Time before a run starts", buckets=BUCKETS)
DURATION = Histogram("orgbrain_run_seconds", "Answer duration", ["runtime", "status"], buckets=BUCKETS)
CANCELLED = Counter("orgbrain_run_cancellations", "Cancelled answer runs")

# A conversation shares one runtime session and one memory-proposal binding.
# Reserve both resources atomically, even across runner processes.
RESERVE = """
if redis.call('EXISTS', KEYS[2]) == 1 or tonumber(redis.call('GET', KEYS[1]) or 0) >= tonumber(ARGV[1]) then
    return 0
end
redis.call('INCR', KEYS[1])
redis.call('EXPIRE', KEYS[1], ARGV[2])
redis.call('SET', KEYS[2], ARGV[3], 'EX', ARGV[2])
return 1
"""
RELEASE = """
if redis.call('GET', KEYS[2]) == ARGV[1] then
    redis.call('DEL', KEYS[2])
    if redis.call('DECR', KEYS[1]) <= 0 then redis.call('DEL', KEYS[1]) end
end
"""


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



class Cancelled(Exception):
    pass


async def answer(store, redis, rt, run, job, cache, embed, docs):
    start, results, text = time.perf_counter(), [], ""
    cid = run.conversation_id
    scope = Scope.from_payload(job["scope"])
    person_id, who = job["person_id"], job["who"]
    existing = await store.owned(cid, run.user_id, run.workspace_id, slack=run.slack)
    # A channel thread belongs to nobody. Its asker could otherwise continue it from the web app and pull private
    # documents into a session the channel resumes.
    owner = run.user_id if f"user:{run.user_id}" in scope.principals else None
    use_cache = cache is not None and embed is not None and job["cache"]
    qvec = await asyncio.to_thread(embed, run.question) if use_cache else None
    hit = None
    if qvec is not None and not job["rerun"]:
        hit = await cache.get(qvec, scope=scope, acting_as=person_id)
    if hit and docs is not None:
        # A permission change may race a cache write from a run that started before it.
        ids = hit.get("doc_ids", [citation["doc_id"] for citation in hit["citations"]])
        if await asyncio.to_thread(docs.has, ids, scope=scope) != set(ids):
            hit = None
    if hit:
        answer = {k: hit[k] for k in ("text", "citations")}
        await store.save_turn(cid, rt.name, None, run.question, answer["text"], answer["citations"],
                              user_id=owner, workspace_id=run.workspace_id,
                              private_context=hit.get("private_context", True))
        yield "answer", {**answer, "conversation_id": cid, "from_cache": True}
        yield "done", {"seconds": round(time.perf_counter() - start, 2), "from_cache": True}
        return
    prior = existing.runtime_session_id if existing and existing.runtime == rt.name else None
    message = run.question
    if prior is None and existing and (msgs := await store.messages(cid)):
        earlier = "\n".join(f"{m['role']}: {m['text']}" for m in msgs)
        message = f"Earlier in this conversation:\n{earlier}\n\n{message}"
    message = f"({who}conversation {cid})\n\n{message}"
    private_context = bool(existing and existing.private_context)
    async with run_token(redis, cid, scope, run.user_id, private_context) as token, \
            aclosing(rt.run(message, prior, run_token=token)) as events:
        async for ev in events:
            if isinstance(ev, ToolCall):
                yield "step", {"kind": "tool_call", "tool": ev.tool, "arguments": ev.arguments}
            elif isinstance(ev, ToolResult):
                if ev.result:
                    results.append(ev.result)
                count = len(ev.result["results"]) if ev.result and "results" in ev.result else None
                step = {"kind": "tool_result", "tool": ev.tool, "count": count, "error": ev.error}
                if ev.tool == "propose_memory" and ev.result and "id" in ev.result:
                    step["memory_id"] = ev.result["id"]
                yield "step", step
            elif isinstance(ev, Message):
                text = ev.text
                yield "message", {"text": ev.text}
            elif isinstance(ev, Done):
                hits = collect_hits(results)
                answer = asdict(finalize(text, hits, collect_people(results)))
                private_context = await redis.get(f"private:{token}") not in (b"0", "0")
                await store.save_turn(cid, rt.name, ev.session_id, run.question, answer["text"],
                                      answer["citations"], user_id=owner, workspace_id=run.workspace_id,
                                      private_context=private_context)
                if qvec is not None:
                    cached = {**answer, "doc_ids": [hit["doc_id"] for hit in hits.values()],
                              "private_context": private_context}
                    await cache.put(run.question, qvec, cached, scope=scope, acting_as=person_id)
                yield "answer", {**answer, "conversation_id": cid}
                yield "done", {"seconds": round(time.perf_counter() - start, 2), "usage": ev.usage}


class Runner:
    def __init__(self, store, redis, runtimes, *, cache=None, embed=None, docs=None):
        self.store, self.redis, self.runtimes = store, redis, runtimes
        self.cache, self.embed, self.docs = cache, embed, docs
        self.consumer = uuid.uuid4().hex
        self.concurrency = int(os.getenv("ORGBRAIN_RUN_CONCURRENCY", "2"))
        self.workspace_limit = int(os.getenv("ORGBRAIN_RUN_WORKSPACE_CONCURRENCY") or 0)
        if self.concurrency < 1 or self.workspace_limit < 0:
            raise ValueError("invalid run concurrency")
        self.slots = asyncio.Semaphore(self.concurrency)
        self.deferred = deque()

    async def ensure_group(self):
        try:
            await self.redis.xgroup_create(STREAM, GROUP, id="0", mkstream=True)
        except ResponseError as exc:
            if "BUSYGROUP" not in str(exc):
                raise

    async def emit(self, run_id, event, data):
        async with self.redis.pipeline() as pipe:
            publish(pipe, run_id, event, data)
            await pipe.execute()

    async def execute(self, run, job, rt):
        events = answer(self.store, self.redis, rt, run, job, self.cache, self.embed, self.docs)
        result = None
        async with aclosing(events):
            async for event, data in events:
                if await self.redis.exists(f"cancel:{run.id}"):
                    raise Cancelled
                if event == "done":
                    # Let Codex close stdout and exit normally before finalizing the run.
                    result = data
                else:
                    await self.emit(run.id, event, data)
        if result is None:
            raise RuntimeError("runtime ended without a result")
        return result

    async def watch(self, run, job, rt):
        # The runtime may be silent while waiting on a subprocess or model request.
        task = asyncio.create_task(self.execute(run, job, rt))
        try:
            while not task.done():
                await asyncio.wait([task], timeout=0.25)
                if not task.done() and await self.redis.exists(f"cancel:{run.id}"):
                    raise Cancelled
            return task.result()
        finally:
            if not task.done():
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task

    async def finish(self, run, status, data):
        async with self.store.sessions.begin() as session:
            result = await session.execute(update(Run).where(Run.id == run.id, Run.status.in_(ACTIVE)).values(
                status=status, error=data.get("message"), finished_at=func.now()))
            if result.rowcount:
                # A Redis outage must leave the run eligible for stale-job recovery.
                await self.emit(run.id, "error" if status == "failed" else status, data)
        if result.rowcount and status == "cancelled":
            CANCELLED.inc()

    async def start(self, run, job):
        if await self.redis.exists(f"cancel:{run.id}"):
            await self.finish(run, "cancelled", {})
            return
        async with self.store.sessions.begin() as session:
            result = await session.execute(update(Run).where(Run.id == run.id, Run.status == "queued").values(
                status="running", started_at=func.now()))
        if not result.rowcount:
            return
        WAIT.observe(max(0, time.time() - run.created_at.replace(tzinfo=timezone.utc).timestamp()))
        start, runtime = time.monotonic(), "unknown"
        try:
            async with asyncio.timeout(RUN_TIMEOUT):
                await self.emit(run.id, "started", {})
                rt = await self.runtimes.runtime(run.workspace_id)
                runtime = rt.name
                data = await self.watch(run, job, rt)
                status = "done"
        except Cancelled:
            status, data = "cancelled", {}
        except TimeoutError:
            status, data = "failed", {"message": "answer timed out"}
        except Exception as exc:
            status, data = "failed", {"message": str(exc)}
        await self.finish(run, status, data)
        DURATION.labels(runtime, status).observe(time.monotonic() - start)

    async def ack(self, entry_id, run_id):
        async with self.redis.pipeline() as pipe:
            pipe.xack(STREAM, GROUP, entry_id)
            pipe.xdel(STREAM, entry_id)
            pipe.delete(f"cancel:{run_id}")
            await pipe.execute()

    async def defer(self, run, entry_id):
        position = await ahead(self.store.sessions, run)
        last = await self.redis.xrevrange(f"orgbrain:run:{run.id}", count=1)
        if not last or json.loads(last[0][1][b"data"]).get("ahead") != position:
            await self.emit(run.id, "queued", {"ahead": position})
        # Leave the original entry pending so a crash is visible to XAUTOCLAIM.
        self.deferred.append((time.monotonic() + 0.25, entry_id))

    async def process(self, entry_id, fields, *, stale=False):
        run_id = fields[b"run_id"].decode()
        async with self.store.sessions() as session:
            run = await session.get(Run, run_id)
            workspace = await session.get(Workspace, run.workspace_id)
        keys = (f"orgbrain:running:{run.workspace_id}", f"orgbrain:turn:{run.conversation_id}")
        # Only a started run may have side effects. A queued one a dead runner held is safe to start here.
        if stale and run.status == "running":
            await self.finish(run, "failed", {"message": "runner restarted"})
            await self.redis.eval(RELEASE, 2, *keys, run_id)
        elif run.status == "queued":
            limit = self.workspace_limit or (1 if workspace.kind == "demo" else 2)
            if await self.redis.exists(f"cancel:{run_id}"):
                await self.finish(run, "cancelled", {})
            elif await self.redis.eval(RESERVE, 2, *keys, limit, RUN_TIMEOUT + 120, run_id):
                try:
                    await self.start(run, json.loads(fields[b"job"]))
                finally:
                    await self.redis.eval(RELEASE, 2, *keys, run_id)
            else:
                await self.defer(run, entry_id)
                return
        await self.ack(entry_id, run_id)

    async def consume_once(self, block_ms=1000):
        async with self.slots:
            # Serve other workspaces until the next pending job is due.
            delay = self.deferred[0][0] - time.monotonic() if self.deferred else None
            if delay is None or delay > 0:
                if delay is not None:
                    block_ms = min(block_ms, int(delay * 1000) + 1)
                streams = await self.redis.xreadgroup(GROUP, self.consumer, {STREAM: ">"}, count=1, block=block_ms)
                if streams:
                    await self.process(*streams[0][1][0])
                    return
            if self.deferred and self.deferred[0][0] <= time.monotonic():
                _, entry_id = self.deferred.popleft()
                entries = await self.redis.xclaim(STREAM, GROUP, self.consumer, 0, [entry_id])
                for entry_id, fields in entries:
                    await self.process(entry_id, fields)

    async def reclaim(self):
        cursor = "0-0"
        while True:
            cursor, entries, *_ = await self.redis.xautoclaim(
                STREAM, GROUP, self.consumer, (RUN_TIMEOUT + 60) * 1000, cursor, count=50)
            for entry_id, fields in entries:
                await self.process(entry_id, fields, stale=True)
            if cursor in (b"0-0", "0-0"):
                return

    async def maintain(self):
        await self.reclaim()
        async with self.store.sessions() as session:
            DEPTH.set(await session.scalar(select(func.count()).select_from(Run).where(Run.status == "queued")))
        await asyncio.sleep(5)

    async def loop(self, step):
        while True:
            try:
                await step()
            except Exception:
                log.exception("Runner operation failed")
                await asyncio.sleep(1)

    async def serve(self):
        await self.ensure_group()
        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(self.loop(self.maintain))
            for _ in range(self.concurrency):
                tasks.create_task(self.loop(self.consume_once))


def main():
    args, defaults = runtime_args(argparse.ArgumentParser(prog="orgbrain-runner"))
    settings = Settings.from_env()
    store = ConversationStore(create_async_engine(settings.database_url))
    rules = instructions(args.company)
    runtimes = RuntimeSettings(store.sessions, defaults, lambda cfg: build_runtime(cfg, args.mcp_url, rules))
    redis = redis_client(settings.redis_url)
    runner = Runner(store, redis, runtimes, cache=SemanticCache(redis),
                    embed=ModelsClient(settings.models_url).embed_query,
                    docs=DocReader(settings.docstore_path, settings.live_path))
    start_http_server(8001)
    asyncio.run(runner.serve())

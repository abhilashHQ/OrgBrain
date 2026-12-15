"""Shared Redis protocol for the API and answer runners."""

import json
from dataclasses import asdict
from datetime import datetime, timezone

from sqlalchemy import func, select, update

from orgbrain.db import Run

STREAM, GROUP = "orgbrain:runs", "runners"
ACTIVE = ("queued", "running")
FINAL = ("done", "error", "cancelled")
EVENT_BLOCK_MS = 15000


def publish(pipe, run_id, event, data):
    key = f"orgbrain:run:{run_id}"
    pipe.xadd(key, {"event": event, "data": json.dumps(data)}, maxlen=2000, approximate=True)
    if event in FINAL:
        pipe.expire(key, 3600)


async def ahead(sessions, run):
    async with sessions() as session:
        return await session.scalar(select(func.count()).select_from(Run).where(
            Run.status.in_(ACTIVE), Run.created_at < run.created_at))


async def enqueue_run(sessions, redis, run, scope, person_id, who, cache, rerun):
    run.created_at = datetime.now(timezone.utc)
    async with sessions.begin() as session:
        session.add(run)
    job = dict(scope=asdict(scope), person_id=person_id, who=who, cache=cache, rerun=rerun)
    try:
        position = await ahead(sessions, run)
        async with redis.pipeline() as pipe:
            publish(pipe, run.id, "queued", {"ahead": position})
            pipe.xadd(STREAM, {"run_id": run.id, "job": json.dumps(job)})
            await pipe.execute()
    except Exception:
        async with sessions.begin() as session:
            await session.execute(update(Run).where(Run.id == run.id, Run.status == "queued").values(
                status="failed", error="could not queue answer", finished_at=func.now()))
        raise


async def read_events(redis, run, cursor):
    key = f"orgbrain:run:{run.id}"
    if run.status not in ACTIVE:
        last = await redis.xrevrange(key, count=1)
        if not last:
            return
        last_id = last[0][0].decode()
        if tuple(map(int, cursor.split("-"))) >= tuple(map(int, last_id.split("-"))):
            return
    while True:
        streams = await redis.xread({key: cursor}, count=100, block=EVENT_BLOCK_MS)
        for _, entries in streams or []:
            for entry_id, fields in entries:
                cursor = entry_id.decode()
                event = fields[b"event"].decode()
                yield {"event": event, "data": fields[b"data"].decode(), "id": cursor}
                if event in FINAL:
                    return

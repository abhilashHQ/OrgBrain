import asyncio
import json
import secrets
import time
from collections.abc import AsyncIterator, Iterable, Iterator

import httpx

from orgbrain.auth import token_hash
from orgbrain.slack import scoped_id


def iter_sse(lines: Iterable[str]) -> Iterator[tuple[str, dict]]:
    name = None
    for line in lines:
        if line.startswith("event:"):
            name = line.split(":", 1)[1].strip()
        elif line.startswith("data:") and name:
            yield name, json.loads(line.split(":", 1)[1].strip())
            name = None


class OrgbrainApi:
    def __init__(self, base_url: str, redis, workspace_id: str, http: httpx.AsyncClient | None = None,
                 retry_every: float = 3.0, max_wait: float = 600):
        self.redis, self.workspace_id = redis, workspace_id
        self.http = http or httpx.AsyncClient(base_url=base_url, timeout=httpx.Timeout(10, read=900))
        self.retry_every, self.max_wait = retry_every, max_wait

    async def headers(self, path: str, user_id: str | None, conversation_id: str | None = None) -> dict:
        # The bot already shares Redis with the API. Authorize only this operation, once.
        token = secrets.token_urlsafe(32)
        data = {"workspace_id": self.workspace_id, "user_id": user_id, "path": path, "conversation_id": conversation_id}
        await self.redis.set(f"slack:request:{token_hash(token)}", json.dumps(data), ex=60)
        return {"Authorization": f"Bearer {token}"}

    async def ask(self, message: str, conversation_id: str, user_id: str | None = None,
                  cache: bool = True) -> AsyncIterator[tuple[str, dict]]:
        conversation_id = scoped_id(self.workspace_id, conversation_id)
        body = {"message": message, "conversation_id": conversation_id, "cache": cache}
        deadline = time.monotonic() + self.max_wait
        while True:
            headers = await self.headers("/api/ask", user_id, conversation_id)
            async with self.http.stream("POST", "/api/ask", json=body, headers=headers) as r:
                if r.status_code == 409 and time.monotonic() < deadline:
                    await asyncio.sleep(self.retry_every)
                    continue
                r.raise_for_status()
                buf = []
                async for line in r.aiter_lines():
                    buf.append(line)
                    if line == "":
                        for ev in iter_sse(buf):
                            yield ev
                        buf = []
                for ev in iter_sse(buf):
                    yield ev
                return

    async def decide(self, memory_id: int, action: str, user_id: str) -> tuple[int, dict]:
        path = f"/api/memories/{memory_id}/{action}"
        r = await self.http.post(path, headers=await self.headers(path, user_id))
        return r.status_code, r.json()

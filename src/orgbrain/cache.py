"""Semantic answer cache in Redis: question vectors in one hash, answers in another. Lookup is a brute-force cosine
over every cached question, fine for the few thousand entries a team builds up."""

import hashlib
import json
import uuid

import numpy as np

from orgbrain.scope import Scope

VECS, ANSWERS = "orgbrain:cache:vec", "orgbrain:cache:ans"


def namespace(scope: Scope, acting_as: str | None = None) -> str:
    principals = json.dumps(sorted(set(scope.principals))).encode()
    return f"{json.dumps(scope.workspace_id)}:{hashlib.sha256(principals).hexdigest()}:{json.dumps(acting_as)}:"


class SemanticCache:
    def __init__(self, redis, threshold: float = 0.98, invalidate_at: float = 0.5, max_entries: int = 5000):
        self.redis, self.threshold, self.invalidate_at, self.max_entries = redis, threshold, invalidate_at, max_entries

    async def _scores(self, vec, prefix: str) -> tuple[list[bytes], np.ndarray]:
        encoded = prefix.encode()
        raw = {k: v for k, v in (await self.redis.hgetall(VECS)).items() if k.startswith(encoded)}
        if not raw:
            return [], np.zeros(0)
        keys = list(raw)
        if vec is None:
            return keys, np.full(len(keys), -np.inf)
        mat = np.stack([np.frombuffer(raw[k], dtype=np.float32) for k in keys])
        return keys, mat @ np.asarray(vec, dtype=np.float32)

    async def get(self, qvec, *, scope: Scope, acting_as: str | None = None) -> dict | None:
        keys, scores = await self._scores(qvec, namespace(scope, acting_as))
        if not keys or scores.max() < self.threshold:
            return None
        hit = await self.redis.hget(ANSWERS, keys[int(scores.argmax())])
        return json.loads(hit) if hit else None

    async def _drop(self, keys: list[bytes]) -> int:
        if keys:
            async with self.redis.pipeline() as pipe:
                await pipe.hdel(VECS, *keys).hdel(ANSWERS, *keys).execute()
        return len(keys)

    async def put(self, question: str, qvec, answer: dict, *, scope: Scope, acting_as: str | None = None) -> None:
        prefix = namespace(scope, acting_as)
        keys, scores = await self._scores(qvec, prefix)
        await self._drop([k for k, score in zip(keys, scores) if score >= self.threshold])
        if await self.redis.hlen(VECS) >= self.max_entries:
            return
        key = prefix + uuid.uuid4().hex
        async with self.redis.pipeline() as pipe:
            pipe.hset(VECS, key, np.asarray(qvec, dtype=np.float32).tobytes())
            pipe.hset(ANSWERS, key, json.dumps({**answer, "question": question}))
            await pipe.execute()

    async def invalidate(self, dvec, *, scope: Scope, doc_id: str | None = None) -> int:
        keys, scores = await self._scores(dvec, f"{json.dumps(scope.workspace_id)}:")
        drop = [k for k, score in zip(keys, scores) if score >= self.invalidate_at]
        # Revocation can change the ACL without changing the text. Never rely on similarity for that case.
        remaining = [k for k, score in zip(keys, scores) if score < self.invalidate_at]
        if doc_id and remaining:
            for key, value in zip(remaining, await self.redis.hmget(ANSWERS, remaining)):
                if value:
                    answer = json.loads(value)
                    if doc_id in answer.get("doc_ids", []) or any(c["doc_id"] == doc_id for c in answer.get("citations", [])):
                        drop.append(key)
        return await self._drop(drop)

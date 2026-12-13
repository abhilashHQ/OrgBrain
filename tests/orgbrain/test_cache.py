import fakeredis
import numpy as np
import pytest

from orgbrain.cache import SemanticCache
from orgbrain.scope import REDWOOD, Scope


@pytest.fixture
def anyio_backend():
    return "asyncio"


def unit(*v):
    a = np.array(v, dtype=np.float32)
    return (a / np.linalg.norm(a)).tolist()


@pytest.mark.anyio
async def test_hit_only_above_threshold_and_invalidation_by_similarity():
    cache = SemanticCache(fakeredis.aioredis.FakeRedis(), threshold=0.95, invalidate_at=0.5)
    assert await cache.get(unit(1, 0, 0), scope=REDWOOD) is None
    await cache.put("how do I roll back perf-canary?", unit(1, 0, 0), {"text": "Pin the tag [a1b2c3]", "citations": []}, scope=REDWOOD)
    await cache.put("who owns billing?", unit(0, 1, 0), {"text": "Grace", "citations": []}, scope=REDWOOD)
    assert (await cache.get(unit(1, 0.1, 0), scope=REDWOOD))["text"] == "Pin the tag [a1b2c3]"
    assert await cache.get(unit(1, 0.6, 0), scope=REDWOOD) is None
    assert await cache.invalidate(unit(0.9, 0.1, 0.3), scope=REDWOOD) == 1
    assert await cache.get(unit(1, 0, 0), scope=REDWOOD) is None and (await cache.get(unit(0, 1, 0), scope=REDWOOD))["text"] == "Grace"


def test_default_thresholds():
    cache = SemanticCache(fakeredis.aioredis.FakeRedis())
    assert (cache.threshold, cache.invalidate_at) == (0.98, 0.5)


@pytest.mark.anyio
async def test_cache_isolated_by_principal_set_and_revocations_drop_all_affected_answers():
    cache = SemanticCache(fakeredis.aioredis.FakeRedis())
    alice = Scope("team", ("ws:team", "user:a"))
    bob = Scope("team", ("ws:team", "user:b"))
    other = Scope("other", ("ws:other", "user:a"))
    vector = unit(1, 0)
    answer = {"text": "secret", "citations": [], "doc_ids": ["private"]}
    await cache.put("same", vector, answer, scope=alice)
    assert (await cache.get(vector, scope=Scope("team", ("user:a", "ws:team"))))["text"] == "secret"
    assert await cache.get(vector, scope=bob) is None
    assert await cache.get(vector, scope=other) is None
    await cache.put("same", vector, answer, scope=other)
    await cache.put("same", vector, {"text": "old", "citations": [{"doc_id": "private"}]}, scope=bob)
    assert await cache.invalidate(unit(0, 1), scope=alice, doc_id="private") == 2
    assert await cache.get(vector, scope=bob) is None
    assert await cache.get(vector, scope=alice) is None
    assert await cache.get(vector, scope=other)


@pytest.mark.anyio
async def test_put_replaces_the_answer_it_would_shadow():
    redis = fakeredis.aioredis.FakeRedis()
    cache = SemanticCache(redis, threshold=0.95)
    await cache.put("rollback?", unit(1, 0, 0), {"text": "stale", "citations": []}, scope=REDWOOD)
    await cache.put("who owns billing?", unit(0, 1, 0), {"text": "Grace", "citations": []}, scope=REDWOOD)
    for _ in range(3):
        await cache.put("rollback, again?", unit(1, 0.1, 0), {"text": "fresh", "citations": []}, scope=REDWOOD)
        assert (await cache.get(unit(1, 0, 0), scope=REDWOOD))["text"] == "fresh"
    assert await redis.hlen("orgbrain:cache:vec") == 2 and await redis.hlen("orgbrain:cache:ans") == 2

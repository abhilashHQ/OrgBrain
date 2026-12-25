import json

import fakeredis
import httpx
import pytest

from orgbrain.slack.api_client import OrgbrainApi, iter_sse


@pytest.fixture
def anyio_backend():
    return "asyncio"


def test_iter_sse_pairs_events_with_data():
    lines = ["event: step", 'data: {"kind": "tool_call"}', "", "event: answer", 'data: {"text": "hi"}', ""]
    assert list(iter_sse(lines)) == [("step", {"kind": "tool_call"}), ("answer", {"text": "hi"})]


@pytest.mark.anyio
async def test_ask_follows_the_stream_with_a_fresh_ticket():
    calls = []

    def handler(request):
        assert request.headers["authorization"].startswith("Bearer ")
        calls.append(request)
        if len(calls) == 1:
            assert request.method == "POST" and request.url.path == "/api/ask"
            return httpx.Response(202, json={"run_id": "r1", "conversation_id": "c1"})
        assert request.method == "GET" and request.url.path == "/api/runs/r1/events"
        return httpx.Response(200, text='event: answer\ndata: {"text": "ok"}\n\n', headers={"content-type": "text/event-stream"})

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler), base_url="http://t")
    api = OrgbrainApi("http://t", fakeredis.aioredis.FakeRedis(), "redwood", http)
    events = [e async for e in api.ask("q", "c1", user_id="monica.patel", cache=False, channel="C1")]
    assert events == [("answer", {"text": "ok"})] and len(calls) == 2
    assert calls[0].headers["authorization"] != calls[1].headers["authorization"]
    assert json.loads(calls[0].content) == {"message": "q", "conversation_id": "c1", "cache": False}

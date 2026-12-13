import json
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.routing import iter_route_contexts
from sqlalchemy import select

from api_helpers import FakeRuntime, app_for, client, parse_sse
from orgbrain.auth import SESSION_TTL, token_hash
from orgbrain.cache import SemanticCache
from orgbrain.db import ApiToken, ConnectorSource, Conversation, Invite, Membership, Person, User, Workspace
from orgbrain.slack.api_client import OrgbrainApi
from test_api import RecordingRuntime

pytestmark = pytest.mark.anyio
SETUP = {"workspace_name": "Team One", "name": "Alice", "email": "Alice@Example.org", "password": "test password"}
BOB = {"name": "Bob", "password": "another password"}


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
def local_url(monkeypatch):
    monkeypatch.delenv("ORGBRAIN_PUBLIC_URL", raising=False)


async def setup(c):
    response = await c.post("/api/auth/setup", json=SETUP)
    assert response.status_code == 200, response.text
    return (await c.get("/api/me")).json()


async def invite(c, email="bob@example.org", role="member"):
    response = await c.post("/api/invites", json={"email": email, "role": role})
    assert response.status_code == 200, response.text
    return response.json()["url"].split("/")[-1]


async def accept(c, token, data=BOB):
    return await c.post(f"/api/invites/{token}/accept", json=data)


async def switch(c, workspace_id):
    result = await c.post("/api/me/workspace", json={"workspace_id": workspace_id})
    assert result.status_code == 200, result.text


async def ask(c, question, **extra):
    response = await c.post("/api/ask", json={"message": question, **extra})
    assert response.status_code == 200, response.text
    events = parse_sse(response.text)
    assert events[-1][0] == "done", events
    return events[-2][1]["conversation_id"]


async def test_setup_login_logout_and_session_expiry():
    app, store = await app_for(FakeRuntime(), setup=False)
    async with client(app, signed_in=False) as c:
        assert (await c.get("/api/auth/state")).json() == {"needs_setup": True}
        me = await setup(c)
        assert me["user"]["email"] == "alice@example.org" and me["role"] == "admin"
        assert {(w["kind"], w["role"]) for w in me["workspaces"]} == {("demo", "member"), ("team", "admin")}
        assert (await c.get("/api/auth/state")).json() == {"needs_setup": False}
        assert (await c.post("/api/auth/setup", json=SETUP)).status_code == 409
        async with store.sessions() as s:
            assert (await s.get(User, me["user"]["id"])).password_hash.startswith("$argon2id$")
        key = f"session:{c.cookies['ob_session']}"
        redis = app.state.redis
        assert json.loads(await redis.get(key)) == {"user_id": me["user"]["id"], "workspace_id": me["workspace"]["id"],
                                                   "acting_as": None}
        await redis.expire(key, 3)
        assert (await c.get("/api/me")).status_code == 200 and await redis.ttl(key) >= SESSION_TTL - 1
        assert (await c.post("/api/auth/logout")).status_code == 200
        assert not await redis.exists(key) and (await c.get("/api/me")).status_code == 401
        for email in ["alice@example.org", "missing@example.org"]:
            result = await c.post("/api/auth/login", json={"email": email, "password": "wrong"})
            assert result.status_code == 401 and result.json()["detail"] == "wrong email or password"
        result = await c.post("/api/auth/login", json={"email": SETUP["email"], "password": SETUP["password"]})
        cookie = result.headers["set-cookie"].lower()
        assert "httponly" in cookie and "samesite=lax" in cookie and "path=/" in cookie and "secure" not in cookie
        assert (await c.get("/api/me")).json() == me
        await redis.delete(f"session:{c.cookies['ob_session']}")
        assert (await c.get("/api/me")).status_code == 401


async def test_rate_limit_by_email_and_ip():
    app, _ = await app_for(FakeRuntime(), setup=False)
    body = {"email": SETUP["email"], "password": "wrong"}
    async with client(app, signed_in=False) as c, client(app, signed_in=False, ip="192.0.2.1") as other:
        for _ in range(10):
            assert (await c.post("/api/auth/login", json=body)).status_code == 401
        for target, email in ((c, "another@example.org"), (other, "alice@example.org")):
            result = await target.post("/api/auth/login", json={**body, "email": email})
            assert result.status_code == 429 and 0 < int(result.headers["retry-after"]) <= 30


async def test_next_rewrite_uses_browser_host_and_ignores_foreign_origin():
    app, _ = await app_for(FakeRuntime(), setup=False)
    async with client(app, signed_in=False, base_url="http://api:8000") as c:
        c.headers.update({"Origin": "http://localhost:3000", "X-Forwarded-Host": "localhost:3000"})
        await setup(c)
        result = await c.post("/api/invites", json={"email": "bob@example.org", "role": "member"})
        assert result.json()["url"].startswith("http://localhost:3000/invite/")
        assert (await c.post("/api/auth/logout", headers={"Origin": "http://localhost:3001"})).status_code == 403


async def test_bearer_is_bound_to_its_owner_and_workspace():
    app, _ = await app_for(FakeRuntime(), setup=False)
    async with client(app, signed_in=False) as alice, client(app, signed_in=False) as bob:
        team = (await setup(alice))["workspace"]["id"]
        assert (await accept(bob, await invite(alice))).status_code == 200
        token = (await alice.post("/api/tokens", json={"name": "CLI"})).json()
        headers = {"Authorization": f"Bearer {token['token']}"}
        assert (await bob.get("/api/tokens")).json() == []
        assert (await bob.delete(f"/api/tokens/{token['id']}")).status_code == 404
        await switch(alice, "redwood")
        assert (await alice.get("/api/tokens")).json() == []
        me = (await alice.get("/api/me", headers=headers)).json()
        assert me["workspace"]["id"] == team
        assert (await alice.post("/api/me/workspace", json={"workspace_id": team}, headers=headers)).status_code == 400
        assert (await alice.get("/api/me")).json()["workspace"]["id"] == "redwood"


async def test_all_private_routes_require_credentials():
    app, _ = await app_for(FakeRuntime(), setup=False)
    public = {("GET", "/api/health"), ("GET", "/api/auth/state"), ("POST", "/api/auth/setup"),
              ("POST", "/api/auth/login"), ("POST", "/api/auth/logout"), ("GET", "/api/invites/{token}"),
              ("POST", "/api/invites/{token}/accept"), ("GET", "/api/oauth/callback/{kind}")}
    checked = set()
    async with client(app, signed_in=False) as c:
        for route in iter_route_contexts(app.routes):
            if not route.path.startswith("/api/"):
                continue
            for method in route.methods:
                if (method, route.path) in public:
                    continue
                path = re.sub(r"\{[^}]+\}", "1", route.path)
                result = await c.request(method, path)
                assert result.status_code == 401, (method, path, result.text)
                checked.add((method, route.path))
    assert len(checked) >= 25


async def test_invites_roles_and_removal():
    app, store = await app_for(FakeRuntime(), setup=False)
    async with client(app, signed_in=False) as admin, client(app, signed_in=False) as member:
        me = await setup(admin)
        uid = me["user"]["id"]
        assert (await admin.delete(f"/api/members/{uid}")).status_code == 409
        assert (await admin.patch(f"/api/members/{uid}", json={"role": "member"})).status_code == 409
        token = await invite(admin, "Bob@example.org")
        assert (await member.get(f"/api/invites/{token}")).json() == {
            "workspace": "Team One", "email": "bob@example.org", "expired": False}
        [pending] = (await admin.get("/api/invites")).json()
        assert pending["token_hash"] == token_hash(token) and token not in str(pending)
        assert (await accept(member, token)).status_code == 200
        assert (await accept(member, token)).status_code == 404
        assert (await admin.get("/api/invites")).json() == []
        bob = (await member.get("/api/me")).json()
        assert bob["role"] == "member" and len(bob["workspaces"]) == 2
        bid = bob["user"]["id"]
        assert (await member.post("/api/invites", json={"email": "x@example.org", "role": "admin"})).status_code == 403
        assert (await member.get("/api/members")).status_code == 403
        assert (await member.put("/api/settings", json={"runtime": "api", "model": "x"})).status_code == 403
        mid = (await member.post("/api/memories", json={"text": "new", "user_id": uid})).json()["id"]
        assert (await member.post(f"/api/memories/{mid}/approve", json={"user_id": uid})).status_code == 403
        saved = (await admin.post(f"/api/memories/{mid}/approve", json={"user_id": bid})).json()
        assert saved["proposed_by"] == bid and saved["decided_by"] == uid and saved["decided_by_name"] == "Alice"
        assert (await admin.patch(f"/api/members/{bid}", json={"role": "admin"})).status_code == 200
        assert len((await member.get("/api/members")).json()) == 2
        assert (await admin.delete(f"/api/members/{bid}")).status_code == 200
        assert (await member.get("/api/me")).status_code == 401
        token = await invite(admin)
        assert (await accept(member, token, {"name": "Changed", "password": "wrong"})).status_code == 401
        assert (await accept(member, token, {**BOB, "name": "Changed"})).status_code == 200
        assert (await member.get("/api/me")).json()["user"] == bob["user"]
        token = await invite(admin)
        async with store.sessions.begin() as s:
            row = await s.get(Invite, token_hash(token))
            row.expires_at = datetime.now(UTC) - timedelta(seconds=1)
        assert (await member.get(f"/api/invites/{token}")).json()["expired"]
        assert (await accept(member, token)).status_code == 410
        token = await invite(admin)
        assert (await admin.delete(f"/api/invites/{token_hash(token)}")).status_code == 200
        assert (await accept(member, token)).status_code == 404


async def test_origin_secure_cookie_and_bearer_lifecycle(monkeypatch):
    app, store = await app_for(FakeRuntime(), setup=False)
    url = "https://org.example.org"
    monkeypatch.setenv("ORGBRAIN_PUBLIC_URL", url + "/")
    async with client(app, signed_in=False, base_url=url) as c:
        response = await c.post("/api/auth/setup", json=SETUP)
        assert "secure" in response.headers["set-cookie"].lower()
        link = (await c.post("/api/invites", json={"email": "b@example.org", "role": "member"})).json()["url"]
        assert link.startswith(url + "/invite/")
        created = (await c.post("/api/tokens", json={"name": "CLI"})).json()
        auth = {"Authorization": f"Bearer {created['token']}"}
        del c.headers["origin"]
        assert (await c.post("/api/auth/logout")).status_code == 403
        assert (await c.post("/api/tokens", json={"name": "x"})).status_code == 403
        c.headers["Origin"] = "https://elsewhere"
        assert (await c.post("/api/memories", json={"text": "x"})).status_code == 403
        assert (await c.post("/api/memories", headers=auth, json={"text": "x"})).status_code == 200
        [row] = (await c.get("/api/tokens")).json()
        assert row["last_used_at"] and "token" not in row and "token_hash" not in row
        async with store.sessions() as s:
            assert (await s.get(ApiToken, row["id"])).token_hash == token_hash(created["token"])
        assert (await c.delete(f"/api/tokens/{row['id']}", headers=auth)).status_code == 200
        assert (await c.get("/api/me", headers=auth)).status_code == 401
        c.headers["Origin"] = url
        token = (await c.post("/api/tokens", json={"name": "CLI"})).json()["token"]
        async with store.sessions.begin() as s:
            (await s.scalar(select(User))).disabled_at = datetime.now(UTC)
        assert (await c.get("/api/me", headers={"Authorization": f"Bearer {token}"})).status_code == 401
        assert (await c.get("/api/me")).status_code == 401


async def test_workspace_and_owner_isolation(tmp_path):
    rt = RecordingRuntime()
    app, store = await app_for(rt, setup=False, uploads=tmp_path / "uploads")
    async with client(app, signed_in=False) as alice, client(app, signed_in=False) as bob:
        me = await setup(alice)
        team = me["workspace"]["id"]
        uid = me["user"]["id"]
        assert (await alice.post("/api/me/acting-as", json={"person_id": None})).status_code == 400
        assert (await alice.post("/api/me/workspace", json={"workspace_id": "two"})).status_code == 403
        cid = await ask(alice, "private", user_id="spoof")
        assert f"Teammate: Alice, id {uid}" in rt.messages[-1]
        mid = (await alice.post("/api/memories", json={"text": "a"})).json()["id"]
        await alice.post("/api/sources/uploads", files={"files": ("same.md", b"team one")})
        [upload] = (await alice.get("/api/sources")).json()["connectors"]
        async with store.sessions.begin() as s:
            s.add(Workspace(id="two", name="Two", slug="two", kind="team"))
            s.add(Person(id="private", name="Private", workspace_id=team))
            s.add(Person(id="demo", name="Demo Person", workspace_id="redwood", is_admin=True))
            s.add(ConnectorSource(id="one-folder", workspace_id=team, kind="folder", config={}))
            await s.flush()
            s.add(Membership(workspace_id="two", user_id=uid, role="admin"))
        assert (await accept(bob, await invite(alice))).status_code == 200
        assert (await bob.get("/api/conversations")).json() == []
        assert (await bob.get(f"/api/conversations/{cid}")).status_code == 404
        assert (await bob.post("/api/ask", json={"message": "x", "conversation_id": cid})).status_code == 404
        await switch(alice, "two")
        assert (await accept(bob, await invite(alice, role="admin"))).status_code == 200
        for c in (alice, bob):
            assert (await c.get("/api/conversations")).json() == []
            assert (await c.get(f"/api/conversations/{cid}")).status_code == 404
            assert (await c.post("/api/ask", json={"message": "x", "conversation_id": cid})).status_code == 404
            assert (await c.get("/api/memories")).json() == []
            assert (await c.post(f"/api/memories/{mid}/approve")).status_code == 404
            assert (await c.post("/api/memories", json={"text": "x", "conversation_id": cid})).status_code == 404
            assert (await c.get("/api/people")).json() == []
            assert (await c.get("/api/people/private")).status_code == 404
            assert (await c.get("/api/sources")).json() == {"corpus": {}, "pending": 0, "connectors": []}
            assert (await c.post("/api/sources/one-folder/sync")).status_code == 404
            assert (await c.post("/api/sources/uploads/sync")).status_code == 404
        await bob.post("/api/sources/uploads", files={"files": ("same.md", b"team two")})
        [other] = (await bob.get("/api/sources")).json()["connectors"]
        assert (Path(upload["path"]) / "same.md").read_bytes() == b"team one"
        assert (Path(other["path"]) / "same.md").read_bytes() == b"team two"
        await switch(alice, "redwood")
        assert (await alice.post("/api/me/acting-as", json={"person_id": "private"})).status_code == 404
        assert (await alice.post("/api/me/acting-as", json={"person_id": "demo"})).status_code == 200
        demo = (await alice.get("/api/me")).json()
        assert demo["acting_as"]["name"] == "Demo Person" and demo["role"] == "member"
        demo_cid = await ask(alice, "demo")
        assert "Teammate: Demo Person, id demo" in rt.messages[-1]
        assert (await alice.get(f"/api/conversations/{demo_cid}")).json()["user_id"] == uid
        await switch(alice, team)
        assert (await alice.get("/api/me")).json()["acting_as"] is None
        assert [c["id"] for c in (await alice.get("/api/conversations")).json()] == [cid]


async def test_cache_is_scoped_and_slack_keeps_mapped_ids():
    import fakeredis

    rt = RecordingRuntime()
    cache = SemanticCache(fakeredis.aioredis.FakeRedis())
    app, store = await app_for(rt, setup=False, cache=cache, embed=lambda _: [1.0])
    async with client(app, signed_in=False) as c:
        team = (await setup(c))["workspace"]["id"]
        await ask(c, "one")
        await switch(c, "redwood")
        await ask(c, "one")
        assert len(rt.messages) == 2
        api = OrgbrainApi("http://t", app.state.redis, team, c)
        async with store.sessions.begin() as s:
            s.add(Person(id="mapped", name="Sam", is_admin=True, workspace_id=team))
        events = [event async for event in api.ask("ask", "thread", "mapped")]
        assert events[-1][0] == "done"
        thread_id = events[-2][1]["conversation_id"]
        async with store.sessions() as s:
            conversation = await s.get(Conversation, thread_id)
            assert (conversation.workspace_id, conversation.user_id) == (team, "mapped")
        assert (await c.get(f"/api/conversations/{thread_id}")).status_code == 404
        headers = await api.headers("/api/ask", "mapped", "thread")
        assert (await c.post("/api/ask", json={"message": "x", "conversation_id": "wrong"}, headers=headers)).status_code == 401
        assert (await c.post("/api/ask", json={"message": "x", "conversation_id": "thread"}, headers=headers)).status_code == 401


async def test_mcp_proposal_uses_the_active_slack_or_browser_caller():
    from concurrent.futures import Future

    from orgbrain.mcp_server import build_server
    from orgbrain.memory import AppStores, MemoryStore
    from test_mcp_server import FakeBackend, context

    class Propose(FakeRuntime):
        async def run(self, message, session_id=None, *, run_token):
            cid = re.search(r"conversation (\w+)\)", message)[1]
            await server.call_tool("propose_memory", {"fact": "New fact", "conversation_id": cid}, context(run_token))
            async for event in super().run(message, session_id, run_token=run_token):
                yield event

    app, store = await app_for(Propose(), setup=False)
    backend = Future()
    backend.set_result(FakeBackend())
    memories = MemoryStore(store.sessions)
    server = build_server(backend, AppStores(memories, redis=app.state.redis))
    async with client(app, signed_in=False) as c:
        me = await setup(c)
        team = me["workspace"]["id"]
        cid = await ask(c, "remember me")
        [row] = (await c.get("/api/memories")).json()
        assert (row["conversation_id"], row["proposed_by"]) == (cid, me["user"]["id"])
        assert not await app.state.redis.exists(f"conversation:{cid}")
        async with store.sessions.begin() as s:
            s.add(Person(id="sam", name="Sam", is_admin=True, workspace_id=team))
        slack = OrgbrainApi("http://t", app.state.redis, team, c)
        events = [event async for event in slack.ask("remember", "thread", "sam", cache=False)]
        assert events[-1][0] == "done"
        proposal = (await c.get("/api/memories")).json()[0]
        assert proposal["proposed_by"] == "sam"
        status, decision = await slack.decide(proposal["id"], "approve", "sam")
        assert status == 200 and decision["decided_by"] == "sam"
        await switch(c, "redwood")
        assert (await c.get("/api/memories")).json() == []

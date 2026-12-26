import json

import httpx
import pytest

from api_helpers import FakeRuntime, app_for, client
from test_accounts import accept, invite, setup

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
def environment(monkeypatch):
    monkeypatch.delenv("ORGBRAIN_PUBLIC_URL", raising=False)
    monkeypatch.setenv("SYNCD_INTERNAL_TOKEN", "internal")


def connection(workspace, uid=None):
    return {"workspace_id": workspace, "id": uid or "shared", "kind": "fake_token",
            "scope": "personal" if uid else "workspace", "owner_user_id": uid,
            "account_label": "Demo", "status": "active", "docs_count": 1, "creds_ciphertext": "private",
            "lanes": {"backfill": {"last_ok_at": None, "token": "private"}}}


async def test_roles_ownership_and_reconnect():
    rows, writes = [], []

    def engine(request):
        assert request.headers["X-Internal-Token"] == "internal"
        if request.method == "GET":
            assert request.url.path == "/connections" and dict(request.url.params) == {"workspace_id": team}
            return httpx.Response(200, json=rows)
        writes.append((request.method, request.url.path, json.loads(request.content or b"{}")))
        if request.url.path == "/connect" or request.url.path.endswith("/reconnect"):
            return httpx.Response(200, json={"type": "connected", "connection": rows[1], "creds": "private"})
        return httpx.Response(204)

    async with httpx.AsyncClient(transport=httpx.MockTransport(engine), base_url="http://syncd") as syncd:
        app, _ = await app_for(FakeRuntime(), setup=False, syncd=syncd)
        async with client(app, signed_in=False) as admin, client(app, signed_in=False) as bob, client(app, signed_in=False) as sam:
            team = (await setup(admin))["workspace"]["id"]
            assert (await accept(bob, await invite(admin))).status_code == 200
            assert (await accept(sam, await invite(admin, "sam@example.org"))).status_code == 200
            owner = (await bob.get("/api/me")).json()["user"]["id"]
            other = (await sam.get("/api/me")).json()["user"]["id"]
            rows.extend([connection(team), connection(team, owner), connection(team, other), connection("elsewhere")])
            rows[0]["skipped_unsupported"] = 3
            rows[0]["note"] = "jira enabled"
            for browser, ids in [(admin, ["shared"]), (bob, ["shared", owner]), (sam, ["shared", other])]:
                result = await browser.get("/api/connections")
                assert [row["id"] for row in result.json()] == ids
                assert result.json()[0]["skipped_unsupported"] == 3
                assert result.json()[0]["note"] == "jira enabled"
                assert "private" not in result.text

            spoofed = {"workspace_id": "elsewhere", "owner_user_id": other, "user_id": other,
                       "kind": "fake_token", "scope": "workspace", "fields": {"token": "private"}}
            assert (await bob.post("/api/connections", json=spoofed)).status_code == 403
            spoofed["scope"] = "personal"
            response = await bob.post("/api/connections", json=spoofed)
            assert response.status_code == 200 and "private" not in response.text
            identity = {"workspace_id": team, "user_id": owner, "fields": {"token": "private"}}
            assert writes == [("POST", "/connect", dict(identity, kind="fake_token", scope="personal"))]
            invalid = await bob.post("/api/connections", json=dict(spoofed, fields={"token": ["private"]}))
            assert invalid.status_code == 422 and "private" not in invalid.text
            for method, suffix in [("POST", "/sync"), ("POST", "/pause"), ("POST", "/resume"),
                                   ("POST", "/reconnect"), ("DELETE", "")]:
                for browser, target in [(bob, "shared"), (sam, owner), (admin, owner), (bob, "missing")]:
                    denied = await browser.request(method, f"/api/connections/{target}{suffix}")
                    assert denied.status_code == 404
                assert (await bob.request(method, f"/api/connections/{owner}{suffix}", json=spoofed)).status_code == 200
                assert writes[-1] == (method, f"/connections/{owner}{suffix}", identity if suffix == "/reconnect" else {})
            assert len(writes) == 6
            assert (await admin.post("/api/connections/shared/pause")).status_code == 200
            assert writes[-1] == ("POST", "/connections/shared/pause", {})


@pytest.mark.parametrize("kind", ["github", "github_pat"])
async def test_github_repo_selection(kind):
    calls = []

    def engine(request):
        assert request.headers["X-Internal-Token"] == "internal"
        if request.url.path == "/connections":
            return httpx.Response(200, json=[dict(connection(team), kind=kind),
                                             dict(connection("other"), kind=kind, id="foreign"),
                                             dict(connection(team), id="other-kind")])
        calls.append((request.method, request.url.path, json.loads(request.content or b"{}")))
        return httpx.Response(200, json={"repos": ["org/repo"], "selected": [], "token": "private"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(engine), base_url="http://syncd") as syncd:
        app, _ = await app_for(FakeRuntime(), setup=False, syncd=syncd)
        async with client(app, signed_in=False) as admin, client(app, signed_in=False) as member:
            team = (await setup(admin))["workspace"]["id"]
            assert (await accept(member, await invite(admin))).status_code == 200
            for browser, target, status in [(member, "shared", 403), (admin, "foreign", 404), (admin, "other-kind", 404)]:
                path = f"/api/connections/{target}"
                assert (await browser.get(path + "/options")).status_code == status
                assert (await browser.put(path + "/config", json={"repos": []})).status_code == status
            assert not calls
            path = "/api/connections/shared"
            assert (await admin.get(path + "/options")).json() == {"repos": ["org/repo"], "selected": []}
            assert (await admin.put(path + "/config", json={})).status_code == 422
            for repos in [["org/repo"], []]:
                assert (await admin.put(path + "/config", json={"repos": repos, "token": "private"})).json() == {"ok": True}
            assert calls == [("GET", "/connections/shared/options", {}),
                             ("PUT", "/connections/shared/config", {"repos": ["org/repo"]}),
                             ("PUT", "/connections/shared/config", {"repos": []})]


async def test_workspace_start_kinds_and_flow_visibility():
    flow = {"status": "pending", "device_code": "private"}

    def engine(request):
        if request.url.path == "/kinds":
            return httpx.Response(200, json=[{"kind": "device", "auth": "device_code", "scopes": ["workspace"],
                                              "configured": True, "client_secret": "private"}])
        if request.url.path == "/connect":
            assert json.loads(request.content) == {"workspace_id": team, "user_id": admin_id,
                                                   "scope": "workspace", "kind": "device"}
            return httpx.Response(200, json={"type": "device", "user_code": "TEST", "flow_id": "a",
                                             "expires_in": 600, "verification_uri": "https://vendor", "device_code": "private"})
        assert request.url.path == "/connect/a"
        return httpx.Response(200, json=flow)

    async with httpx.AsyncClient(transport=httpx.MockTransport(engine), base_url="http://syncd") as syncd:
        app, _ = await app_for(FakeRuntime(), setup=False, syncd=syncd)
        async with client(app, signed_in=False) as admin, client(app, signed_in=False) as bob:
            me = await setup(admin)
            team, admin_id = me["workspace"]["id"], me["user"]["id"]
            assert (await accept(bob, await invite(admin))).status_code == 200
            bob_id = (await bob.get("/api/me")).json()["user"]["id"]
            kinds = await bob.get("/api/connectors/kinds")
            assert kinds.json()[0]["configured"] and "private" not in kinds.text
            result = await admin.post("/api/connections", json={"scope": "workspace", "kind": "device"})
            assert result.json()["user_code"] == "TEST" and "private" not in result.text
            path = "/api/connections/flows/a"
            flow.update(workspace_id=team, user_id=admin_id, scope="workspace")
            assert (await admin.get(path)).json() == {"status": "pending"}
            assert (await bob.get(path)).status_code == 404
            flow.update(scope="personal", user_id=bob_id)
            assert (await admin.get(path)).status_code == 404
            flow.update(status="connected", connection=connection(team, bob_id))
            result = await bob.get(path)
            assert result.json()["connection"]["id"] == bob_id and "private" not in result.text
            flow["workspace_id"] = "another"
            assert (await bob.get(path)).status_code == 404


async def test_callback_is_public_and_relays_redirect():
    def engine(request):
        assert request.url.path == "/oauth/callback/demo"
        assert request.url.params.get_list("state") == ["a+b"]
        assert request.url.params["code"] == "x & y"
        assert request.headers["X-Internal-Token"] == "internal"
        assert "cookie" not in request.headers
        return httpx.Response(302, headers={"location": "https://example.org/connectors?connected=ok"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(engine), base_url="http://syncd") as syncd:
        app, _ = await app_for(FakeRuntime(), syncd=syncd)
        async with client(app, signed_in=False) as browser:
            result = await browser.get("/api/oauth/callback/demo", params={"state": "a+b", "code": "x & y"})
            assert result.status_code == 302 and result.headers["location"] == "https://example.org/connectors?connected=ok"


@pytest.mark.parametrize(("status", "expected"), [(None, 503), (401, 502), (500, 502), (400, 400), (200, 502)])
async def test_syncd_errors_are_sanitized(status, expected):
    def engine(request):
        if status is None:
            raise httpx.ConnectError("private")
        return httpx.Response(status, text="private")

    async with httpx.AsyncClient(transport=httpx.MockTransport(engine), base_url="http://syncd") as syncd:
        app, _ = await app_for(FakeRuntime(), syncd=syncd)
        async with client(app) as browser:
            result = await browser.get("/api/connections")
            assert result.status_code == expected and "private" not in result.text
            if expected == 503:
                assert result.json()["detail"] == "sync engine offline"

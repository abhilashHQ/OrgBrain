"""Workspace-scoped facade for syncd. Only the OAuth callback is public."""

import os
from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Path, Request
from fastapi.responses import PlainTextResponse, RedirectResponse
from pydantic import BaseModel, Field, TypeAdapter, ValidationError

from orgbrain.auth import Admin, Caller, SignedIn

router = APIRouter(prefix="/api")
Scope = Literal["workspace", "personal"]
Identifier = Annotated[str, Path(pattern=r"^[a-zA-Z0-9_-]+$")]


class TokenField(BaseModel):
    name: str
    label: str
    secret: bool
    help: str = ""


class Kind(BaseModel):
    kind: str
    auth: Literal["oauth_web", "oauth_loopback", "device_code", "token"]
    configured: bool
    reason: str | None = None
    scopes: list[Scope]
    fields: list[TokenField] = []


class Lane(BaseModel):
    last_ok_at: str | None = None
    next_run_at: str | None = None


class Connection(BaseModel):
    id: str
    workspace_id: str
    kind: str
    scope: Scope
    owner_user_id: str | None = None
    account_label: str
    status: Literal["active", "needs_auth", "paused", "error"]
    last_error: str | None = None
    docs_count: int = 0
    skipped_unsupported: int = 0
    note: str | None = None
    lanes: dict[str, Lane] = {}
    created_at: str | None = None

    def visible(self, caller: Caller) -> bool:
        return self.workspace_id == caller.workspace_id and (
            self.scope == "workspace" or self.owner_user_id == caller.user_id
        )

    def manageable(self, caller: Caller) -> bool:
        return self.visible(caller) and (self.scope == "personal" or caller.role == "admin")


class Fields(BaseModel):
    fields: dict[str, str] | None = None


class Connect(Fields):
    kind: str = Field(min_length=1, max_length=32)
    scope: Scope


class Redirect(BaseModel):
    type: Literal["redirect"]
    url: str


class Device(BaseModel):
    type: Literal["device"]
    flow_id: str
    user_code: str
    verification_uri: str
    expires_in: int
    interval: int = 5


class Connected(BaseModel):
    type: Literal["connected"]
    connection: Connection


class Flow(BaseModel):
    status: Literal["pending", "connected", "failed", "expired"]
    connection: Connection | None = None
    error: Literal["access_denied", "token_failed", "connect_failed"] | None = None


class InternalFlow(Flow):
    workspace_id: str
    user_id: str
    scope: Scope


async def syncd_client(request: Request):
    if request.app.state.syncd is not None:
        yield request.app.state.syncd
        return
    url = os.getenv("ORGBRAIN_SYNCD_URL", "http://syncd:8770")
    async with httpx.AsyncClient(base_url=url, timeout=20, trust_env=False) as client:
        yield client


Syncd = Annotated[httpx.AsyncClient, Depends(syncd_client)]
kinds_schema = TypeAdapter(list[Kind])
connections_schema = TypeAdapter(list[Connection])
result_schema = TypeAdapter(Redirect | Device | Connected)
flow_schema = TypeAdapter(InternalFlow)


async def send(client: httpx.AsyncClient, method: str, path: str, **kwargs) -> httpx.Response:
    try:
        response = await client.request(method, path, headers={"X-Internal-Token": os.getenv("SYNCD_INTERNAL_TOKEN", "")},
                                        follow_redirects=False, **kwargs)
    except httpx.HTTPError:
        raise HTTPException(503, "sync engine offline") from None
    if response.is_success or (method == "GET" and response.status_code == 302):
        return response
    errors = {400: "check the connector and credentials", 404: "flow not found" if path.startswith("/connect/") else "connection not found",
              409: "check connector setup or reconnect", 422: "invalid connection", 429: "try again later",
              503: "sync engine offline"}
    if response.status_code in errors:
        raise HTTPException(response.status_code, errors[response.status_code])
    raise HTTPException(502, "sync engine request failed")


def parse(response: httpx.Response, schema: TypeAdapter):
    try:
        return schema.validate_json(response.content)
    except ValidationError:
        raise HTTPException(502, "invalid sync engine response") from None


@router.get("/connectors/kinds")
async def kinds(caller: SignedIn, client: Syncd) -> list[Kind]:
    return parse(await send(client, "GET", "/kinds"), kinds_schema)


@router.get("/connections")
async def connections(caller: SignedIn, client: Syncd) -> list[Connection]:
    response = await send(client, "GET", "/connections", params={"workspace_id": caller.workspace_id})
    return [item for item in parse(response, connections_schema) if item.visible(caller)]


async def managed_connection(connection_id: Identifier, caller: SignedIn, client: Syncd) -> Connection:
    for item in await connections(caller, client):
        if item.id == connection_id and item.manageable(caller):
            return item
    raise HTTPException(404, "connection not found")


Managed = Annotated[Connection, Depends(managed_connection)]


class RepoConfig(BaseModel):
    repos: list[str]


class RepoOptions(RepoConfig):
    selected: list[str]


async def github_connection(caller: Admin, existing: Managed) -> Connection:
    if existing.scope != "workspace" or existing.kind not in {"github", "github_pat"}:
        raise HTTPException(404, "connection not found")
    return existing


GitHubConnection = Annotated[Connection, Depends(github_connection)]


@router.get("/connections/{connection_id}/options")
async def repo_options(existing: GitHubConnection, client: Syncd) -> RepoOptions:
    response = await send(client, "GET", f"/connections/{existing.id}/options", timeout=120)
    return parse(response, TypeAdapter(RepoOptions))


@router.put("/connections/{connection_id}/config")
async def save_repos(config: RepoConfig, existing: GitHubConnection, client: Syncd):
    await send(client, "PUT", f"/connections/{existing.id}/config", json=config.model_dump())
    return {"ok": True}


async def start(request: Request, caller: Caller, client: httpx.AsyncClient, existing: Connection | None = None):
    # FastAPI's default validation errors include the input, which can contain tokens.
    body = await request.body()
    try:
        if existing:
            data = Fields.model_validate_json(body or b"{}")
            path = f"/connections/{existing.id}/reconnect"
        else:
            data = Connect.model_validate_json(body)
            if data.scope == "workspace" and caller.role != "admin":
                raise HTTPException(403, "admin required")
            path = "/connect"
    except ValidationError:
        raise HTTPException(422, "invalid connection fields") from None
    payload = dict(data.model_dump(exclude_none=True), workspace_id=caller.workspace_id, user_id=caller.user_id)
    result = parse(await send(client, "POST", path, json=payload), result_schema)
    if isinstance(result, Connected) and not result.connection.manageable(caller):
        raise HTTPException(404, "connection not found")
    return result


@router.post("/connections")
async def connect(request: Request, caller: SignedIn, client: Syncd) -> Redirect | Device | Connected:
    return await start(request, caller, client)


@router.get("/connections/flows/{flow_id}", response_model_exclude_none=True)
async def flow(flow_id: Identifier, caller: SignedIn, client: Syncd) -> Flow:
    result = parse(await send(client, "GET", f"/connect/{flow_id}"), flow_schema)
    if (result.workspace_id != caller.workspace_id
            or (result.scope == "workspace" and caller.role != "admin")
            or (result.scope == "personal" and result.user_id != caller.user_id)
            or (result.connection and not result.connection.manageable(caller))):
        raise HTTPException(404, "flow not found")
    return result


@router.post("/connections/{connection_id}/reconnect")
async def reconnect(request: Request, caller: SignedIn, client: Syncd, existing: Managed) -> Redirect | Device | Connected:
    return await start(request, caller, client, existing)


@router.post("/connections/{connection_id}/{action}")
async def action(action: Literal["sync", "pause", "resume"], existing: Managed, client: Syncd):
    await send(client, "POST", f"/connections/{existing.id}/{action}")
    return {"ok": True}


@router.delete("/connections/{connection_id}")
async def disconnect(existing: Managed, client: Syncd):
    await send(client, "DELETE", f"/connections/{existing.id}")
    return {"ok": True}


async def relay_redirect(request: Request, client: httpx.AsyncClient, path: str) -> RedirectResponse:
    response = await send(client, "GET", path, params=request.query_params.multi_items())
    if response.status_code != 302 or not response.headers.get("location"):
        raise HTTPException(502, "invalid sync engine redirect")
    return RedirectResponse(response.headers["location"], status_code=302)


@router.get("/oauth/callback/{kind}")
async def callback(kind: Identifier, request: Request, client: Syncd):
    return await relay_redirect(request, client, f"/oauth/callback/{kind}")


@router.get("/connectors/fake/authorize")
async def fake_authorize(request: Request, caller: SignedIn, client: Syncd):
    return await relay_redirect(request, client, "/fake/authorize")


@router.get("/connectors/fake/verify")
async def fake_verify(user_code: str, caller: SignedIn, client: Syncd):
    await send(client, "GET", "/fake/verify", params={"user_code": user_code})
    return PlainTextResponse("Device approved. You can close this tab.")

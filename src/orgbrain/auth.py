"""Session and API token authentication for the HTTP API."""

import hashlib
import json
import os
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Annotated

from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy import select

from orgbrain.db import ApiToken, Membership, User, Workspace

COOKIE = "ob_session"
SESSION_TTL = 30 * 24 * 3600


@dataclass(frozen=True)
class Caller:
    user_id: str
    name: str
    email: str
    workspace_id: str
    workspace_kind: str
    role: str
    acting_as: str | None = None

    @property
    def principal(self) -> str:
        return f"user:{self.user_id}"


@dataclass(frozen=True)
class SlackCaller:
    user_id: str | None
    workspace_id: str
    channel: str | None = None  # None only in a DM

    @property
    def principal(self) -> str | None:
        # Everyone in a channel reads the answer, so it draws on what the channel can see, not the asker.
        if self.channel:
            return f"slack:{self.channel}"
        return f"user:{self.user_id}" if self.user_id else None


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def public_url(request: Request) -> str:
    configured = os.getenv("ORGBRAIN_PUBLIC_URL", "").rstrip("/")
    if configured:
        return configured
    # The Next.js rewrite replaces Host and sends the browser-facing host here.
    host = request.headers["host"]
    loopback = {"127.0.0.1", "::1", "localhost"}
    if request.url.hostname == "api" or (request.url.hostname in loopback and request.client and request.client.host in loopback):
        host = request.headers.get("x-forwarded-host") or host
    return f"{request.url.scheme}://{host}"


def check_origin(request: Request) -> None:
    if request.method in {"POST", "PUT", "PATCH", "DELETE"} and request.headers.get("origin") != public_url(request):
        raise HTTPException(403, "invalid origin")


def check_public_origin(request: Request) -> None:
    if COOKIE in request.cookies or "origin" in request.headers:
        check_origin(request)


def session_data(user_id: str, workspace_id: str, acting_as: str | None = None) -> str:
    return json.dumps({"user_id": user_id, "workspace_id": workspace_id, "acting_as": acting_as})


async def sign_in(request: Request, response: Response, user_id: str, workspace_id: str) -> None:
    redis = request.app.state.redis
    token = secrets.token_urlsafe(32)
    await redis.set(f"session:{token}", session_data(user_id, workspace_id), ex=SESSION_TTL)
    if old := request.cookies.get(COOKIE):
        await redis.delete(f"session:{old}")
    response.set_cookie(COOKIE, token, httponly=True, samesite="lax", path="/",
                        secure=os.getenv("ORGBRAIN_PUBLIC_URL", "").startswith("https://"))


async def change_session(request: Request, user_id: str, workspace_id: str, acting_as: str | None = None) -> None:
    if "authorization" in request.headers:
        raise HTTPException(400, "requires a browser session")
    key = f"session:{request.cookies[COOKIE]}"
    if not await request.app.state.redis.set(key, session_data(user_id, workspace_id, acting_as), ex=SESSION_TTL, xx=True):
        raise HTTPException(401, "session expired")


async def require_caller(request: Request) -> Caller:
    unauthorized = HTTPException(401, "sign in required")
    authorization = request.headers.get("authorization")
    acting_as = None
    async with request.app.state.sessions.begin() as s:
        if authorization is not None:
            scheme, _, raw = authorization.partition(" ")
            if scheme.lower() != "bearer" or not raw:
                raise unauthorized
            token = await s.scalar(select(ApiToken).where(ApiToken.token_hash == token_hash(raw),
                                                          ApiToken.revoked_at.is_(None)))
            if token is None:
                raise unauthorized
            user_id, workspace_id = token.user_id, token.workspace_id
            token.last_used_at = datetime.now(UTC)
        else:
            cookie = request.cookies.get(COOKIE)
            if not cookie:
                raise unauthorized
            data = await request.app.state.redis.getex(f"session:{cookie}", ex=SESSION_TTL)
            if not data:
                raise unauthorized
            try:
                session = json.loads(data)
                user_id, workspace_id, acting_as = session["user_id"], session["workspace_id"], session["acting_as"]
            except (ValueError, KeyError, TypeError):
                raise unauthorized
            if not isinstance(user_id, str) or not isinstance(workspace_id, str):
                raise unauthorized
            if acting_as is not None and not isinstance(acting_as, str):
                raise unauthorized
            check_origin(request)
        row = (await s.execute(select(User, Workspace.kind, Membership.role).select_from(Membership)
                               .join(User).join(Workspace).where(Membership.user_id == user_id,
                               Membership.workspace_id == workspace_id, User.disabled_at.is_(None)))).one_or_none()
        if row is None:
            if authorization is None:
                await request.app.state.redis.delete(f"session:{cookie}")
            raise unauthorized
        user, kind, role = row
        return Caller(user.id, user.name, user.email, workspace_id, kind, role, acting_as if kind == "demo" else None)


SignedIn = Annotated[Caller, Depends(require_caller)]


def require_admin(caller: SignedIn) -> Caller:
    if caller.role != "admin":
        raise HTTPException(403, "admin required")
    return caller


Admin = Annotated[Caller, Depends(require_admin)]


async def turn_caller(request: Request) -> Caller | SlackCaller:
    scheme, _, raw = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() == "bearer" and raw:
        data = await request.app.state.redis.getdel(f"slack:request:{token_hash(raw)}")
        if data:
            ticket = json.loads(data)
            if ticket["path"] != request.url.path:
                raise HTTPException(401, "invalid Slack operation")
            if request.url.path == "/api/ask" and ticket["conversation_id"] != (await request.json()).get("conversation_id"):
                raise HTTPException(401, "invalid Slack thread")
            return SlackCaller(ticket["user_id"], ticket["workspace_id"], ticket["channel"])
    return await require_caller(request)


TurnCaller = Annotated[Caller | SlackCaller, Depends(turn_caller)]

# Redis time keeps refill rates consistent across API processes. Debit all buckets or none.
TOKEN_BUCKET = """
local now = tonumber(redis.call('TIME')[1])
local capacity, cost = tonumber(ARGV[1]), tonumber(ARGV[2])
local retry = 0
local balances = {}
for i, key in ipairs(KEYS) do
    local state = redis.call('HMGET', key, 'balance', 'updated')
    local elapsed = math.max(0, now - (tonumber(state[2]) or now))
    balances[i] = math.min(capacity, (tonumber(state[1]) or capacity) + elapsed)
    retry = math.max(retry, cost - balances[i])
end
if retry == 0 then
    for i, key in ipairs(KEYS) do
        redis.call('HSET', key, 'balance', balances[i] - cost, 'updated', now)
        redis.call('EXPIRE', key, capacity)
    end
end
return retry
"""


async def limit_login(request: Request, email: str) -> None:
    ip = request.client.host if request.client else "unknown"
    retry = await request.app.state.redis.eval(TOKEN_BUCKET, 2, f"login:email:{token_hash(email)}", f"login:ip:{ip}", 300, 30)
    if retry:
        raise HTTPException(429, "too many attempts", headers={"Retry-After": str(retry)})


async def limit_ask(redis, caller: Caller | SlackCaller) -> None:
    # Unmapped Slack callers have only a workspace identity.
    key = f"user:{caller.user_id}" if caller.user_id else f"slack:{caller.workspace_id}"
    retry = await redis.eval(TOKEN_BUCKET, 1, f"ask:{key}", 60, 10)
    if retry:
        raise HTTPException(429, "too many questions", headers={"Retry-After": str(retry)})

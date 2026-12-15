"""Account, workspace and membership endpoints."""

import asyncio
import re
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, StringConstraints
from sqlalchemy import delete, select, text, update
from sqlalchemy.exc import IntegrityError

from orgbrain.auth import (COOKIE, Admin, SignedIn, change_session, check_origin, check_public_origin, limit_login,
                           public_url, sign_in, token_hash)
from orgbrain.db import ApiToken, Invite, Membership, User, Workspace

PASSWORDS = PasswordHasher()
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
Email = Annotated[str, StringConstraints(strip_whitespace=True, to_lower=True, max_length=320, pattern=r"^[^\s@]+@[^\s@]+$")]
Password = Annotated[str, StringConstraints(min_length=1)]


class LoginRequest(BaseModel):
    email: Email
    password: Password


class SetupRequest(LoginRequest):
    workspace_name: Name
    name: Name


class AcceptRequest(BaseModel):
    name: Name
    password: Password


class RoleRequest(BaseModel):
    role: Literal["admin", "member"]


class InviteRequest(RoleRequest):
    email: Email


class WorkspaceRequest(BaseModel):
    workspace_id: str


class ActingRequest(BaseModel):
    person_id: str | None


class TokenRequest(BaseModel):
    name: Name


async def verify(user: User | None, password: str) -> None:
    if user is None:
        # Keep unknown email and wrong password on the same expensive path.
        await asyncio.to_thread(PASSWORDS.hash, password)
    else:
        try:
            await asyncio.to_thread(PASSWORDS.verify, user.password_hash, password)
            if user.disabled_at is None:
                return
        except VerificationError:
            pass
    raise HTTPException(401, "wrong email or password")


async def create_user(s, name: str, email: str, password: str) -> User:
    user = User(id=uuid.uuid4().hex, name=name, email=email, password_hash=await asyncio.to_thread(PASSWORDS.hash, password))
    s.add(user)
    await s.flush()
    return user


async def join(s, user_id: str, workspace_id: str, role: str) -> None:
    existing = set(await s.scalars(select(Membership.workspace_id).where(Membership.user_id == user_id)))
    demos = await s.scalars(select(Workspace.id).where(Workspace.kind == "demo"))
    roles = {wid: "member" for wid in demos}
    roles[workspace_id] = role
    for wid, new_role in roles.items():
        if wid not in existing:
            s.add(Membership(workspace_id=wid, user_id=user_id, role=new_role))


def expired(invite: Invite) -> bool:
    # SQLite returns naive timestamps for UTC columns.
    return invite.expires_at.replace(tzinfo=UTC) <= datetime.now(UTC)


def register_accounts(app: FastAPI, people) -> None:
    sessions = app.state.sessions
    setup_lock = asyncio.Lock()

    @app.get("/api/auth/state")
    async def state():
        async with sessions() as s:
            return {"needs_setup": await s.scalar(select(User.id).limit(1)) is None}

    @app.post("/api/auth/setup", dependencies=[Depends(check_public_origin)])
    async def setup(req: SetupRequest, request: Request, response: Response):
        async with setup_lock, sessions.begin() as s:
            if s.get_bind().dialect.name == "postgresql":
                await s.execute(text("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE"))
            if await s.scalar(select(User.id).limit(1)) is not None:
                raise HTTPException(409, "setup already completed")
            slug = re.sub("[^a-z0-9]+", "-", req.workspace_name.lower()).strip("-") or "team"
            workspace_id = uuid.uuid4().hex
            if await s.scalar(select(Workspace.id).where(Workspace.slug == slug)):
                slug = f"{slug[:119]}-{workspace_id[:8]}"
            s.add(Workspace(id=workspace_id, slug=slug, name=req.workspace_name, kind="team"))
            user = await create_user(s, req.name, req.email, req.password)
            await join(s, user.id, workspace_id, "admin")
        await sign_in(request, response, user.id, workspace_id)
        return {"ok": True}

    @app.post("/api/auth/login", dependencies=[Depends(check_public_origin)])
    async def login(req: LoginRequest, request: Request, response: Response):
        await limit_login(request, req.email)
        async with sessions() as s:
            user = await s.scalar(select(User).where(User.email == req.email))
            await verify(user, req.password)
            workspace_id = await s.scalar(select(Workspace.id).join(Membership).where(Membership.user_id == user.id)
                                          .order_by(Workspace.kind.desc(), Workspace.created_at, Workspace.id).limit(1))
            if workspace_id is None:
                raise HTTPException(401, "wrong email or password")
        await sign_in(request, response, user.id, workspace_id)
        return {"ok": True}

    @app.post("/api/auth/logout")
    async def logout(request: Request, response: Response):
        if cookie := request.cookies.get(COOKIE):
            check_origin(request)
            await app.state.redis.delete(f"session:{cookie}")
        response.delete_cookie(COOKIE, path="/")
        return {"ok": True}

    @app.get("/api/me")
    async def me(caller: SignedIn):
        async with sessions() as s:
            rows = await s.execute(select(Workspace, Membership.role).join(Membership)
                                   .where(Membership.user_id == caller.user_id).order_by(Workspace.name))
            workspaces = [{"id": w.id, "name": w.name, "kind": w.kind, "role": role} for w, role in rows]
        current = next((w for w in workspaces if w["id"] == caller.workspace_id), None)
        if current is None:
            raise HTTPException(401, "membership removed")
        acting = await people.get(caller.acting_as, workspace_id=caller.workspace_id) if caller.acting_as else None
        return {"user": {"id": caller.user_id, "name": caller.name, "email": caller.email},
                "workspace": current, "role": current["role"], "acting_as": acting, "workspaces": workspaces}

    @app.post("/api/me/workspace")
    async def switch(req: WorkspaceRequest, request: Request, caller: SignedIn):
        async with sessions() as s:
            if not await s.get(Membership, (req.workspace_id, caller.user_id)):
                raise HTTPException(403, "membership required")
        await change_session(request, caller.user_id, req.workspace_id)
        return {"ok": True}

    @app.post("/api/me/acting-as")
    async def act(req: ActingRequest, request: Request, caller: SignedIn):
        if caller.workspace_kind != "demo":
            raise HTTPException(400, "only available in demo workspaces")
        if req.person_id is not None and not await people.get(req.person_id, workspace_id=caller.workspace_id):
            raise HTTPException(404, "no such person")
        await change_session(request, caller.user_id, caller.workspace_id, req.person_id)
        return {"ok": True}

    @app.get("/api/invites/{token}")
    async def preview(token: str):
        async with sessions() as s:
            invite = await s.get(Invite, token_hash(token))
            if not invite or invite.accepted_at:
                raise HTTPException(404, "invite unavailable")
            workspace = await s.get(Workspace, invite.workspace_id)
            return {"workspace": workspace.name, "email": invite.email, "expired": expired(invite)}

    @app.post("/api/invites/{token}/accept", dependencies=[Depends(check_public_origin)])
    async def accept(token: str, req: AcceptRequest, request: Request, response: Response):
        try:
            async with sessions.begin() as s:
                invite = await s.get(Invite, token_hash(token), with_for_update=True)
                if not invite or invite.accepted_at:
                    raise HTTPException(404, "invite unavailable")
                if expired(invite):
                    raise HTTPException(410, "invite expired")
                user = await s.scalar(select(User).where(User.email == invite.email).with_for_update())
                if user is None:
                    user = await create_user(s, req.name, invite.email, req.password)
                else:
                    await limit_login(request, invite.email)
                    await verify(user, req.password)
                await join(s, user.id, invite.workspace_id, invite.role)
                invite.accepted_at = datetime.now(UTC)
        except IntegrityError as e:
            raise HTTPException(409, "account or membership changed, try again") from e
        await sign_in(request, response, user.id, invite.workspace_id)
        return {"ok": True}

    @app.get("/api/invites")
    async def invites(caller: Admin):
        async with sessions() as s:
            rows = await s.scalars(select(Invite).where(Invite.workspace_id == caller.workspace_id,
                                   Invite.accepted_at.is_(None), Invite.expires_at > datetime.now(UTC))
                                   .order_by(Invite.expires_at.desc()))
            return [{"token_hash": i.token_hash, "email": i.email, "role": i.role, "expires_at": i.expires_at}
                    for i in rows]

    @app.post("/api/invites")
    async def invite(req: InviteRequest, request: Request, caller: Admin):
        token = secrets.token_urlsafe(32)
        async with sessions.begin() as s:
            s.add(Invite(token_hash=token_hash(token), workspace_id=caller.workspace_id, email=req.email,
                         role=req.role, created_by=caller.user_id, expires_at=datetime.now(UTC) + timedelta(days=7)))
        return {"url": f"{public_url(request)}/invite/{token}"}

    @app.delete("/api/invites/{token_hash}")
    async def revoke_invite(token_hash: str, caller: Admin):
        async with sessions.begin() as s:
            result = await s.execute(delete(Invite).where(Invite.token_hash == token_hash,
                                     Invite.workspace_id == caller.workspace_id, Invite.accepted_at.is_(None)))
            if not result.rowcount:
                raise HTTPException(404, "invite unavailable")
        return {"ok": True}

    @app.get("/api/members")
    async def members(caller: Admin):
        async with sessions() as s:
            rows = await s.execute(select(User, Membership.role).join(Membership)
                                   .where(Membership.workspace_id == caller.workspace_id).order_by(User.name))
            return [{"id": u.id, "name": u.name, "email": u.email, "role": role} for u, role in rows]

    async def change_member(workspace_id: str, user_id: str, role: str | None):
        async with sessions.begin() as s:
            # Serialize admin changes even when two requests target different members.
            await s.get(Workspace, workspace_id, with_for_update=True)
            member = await s.get(Membership, (workspace_id, user_id))
            if not member:
                raise HTTPException(404, "no such member")
            if member.role == "admin" and role != "admin":
                other = await s.scalar(select(Membership.user_id).join(User).where(Membership.workspace_id == workspace_id,
                                       Membership.role == "admin", Membership.user_id != user_id, User.disabled_at.is_(None)))
                if other is None:
                    raise HTTPException(409, "cannot remove or demote the last admin")
            if role is None:
                await s.delete(member)
                await s.execute(update(ApiToken).where(ApiToken.user_id == user_id, ApiToken.workspace_id == workspace_id,
                                ApiToken.revoked_at.is_(None)).values(revoked_at=datetime.now(UTC)))
            else:
                member.role = role
        return {"ok": True}

    @app.patch("/api/members/{user_id}")
    async def set_role(user_id: str, req: RoleRequest, caller: Admin):
        return await change_member(caller.workspace_id, user_id, req.role)

    @app.delete("/api/members/{user_id}")
    async def remove_member(user_id: str, caller: Admin):
        return await change_member(caller.workspace_id, user_id, None)

    @app.get("/api/tokens")
    async def tokens(caller: SignedIn):
        async with sessions() as s:
            rows = await s.scalars(select(ApiToken).where(ApiToken.user_id == caller.user_id,
                                   ApiToken.workspace_id == caller.workspace_id, ApiToken.revoked_at.is_(None))
                                   .order_by(ApiToken.created_at.desc()))
            return [{"id": t.id, "name": t.name, "created_at": t.created_at, "last_used_at": t.last_used_at} for t in rows]

    @app.post("/api/tokens")
    async def create_token(req: TokenRequest, caller: SignedIn):
        token = secrets.token_urlsafe(32)
        token_id = uuid.uuid4().hex
        async with sessions.begin() as s:
            s.add(ApiToken(id=token_id, user_id=caller.user_id, workspace_id=caller.workspace_id,
                           name=req.name, token_hash=token_hash(token)))
        return {"id": token_id, "token": token}

    @app.delete("/api/tokens/{token_id}")
    @app.delete("/api/tokens")
    async def revoke_token(token_id: str, caller: SignedIn):
        async with sessions.begin() as s:
            result = await s.execute(update(ApiToken).where(ApiToken.id == token_id, ApiToken.user_id == caller.user_id,
                                     ApiToken.workspace_id == caller.workspace_id, ApiToken.revoked_at.is_(None))
                                     .values(revoked_at=datetime.now(UTC)))
            if not result.rowcount:
                raise HTTPException(404, "no such token")
        return {"ok": True}

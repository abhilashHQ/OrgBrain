import hashlib
import json
from datetime import UTC, datetime

from sqlalchemy import (JSON, BigInteger, Boolean, CheckConstraint, DateTime, ForeignKey, Identity, Index, Integer,
                        LargeBinary, PrimaryKeyConstraint, String, Text, UniqueConstraint, func, select)
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Workspace(Base):
    __tablename__ = "workspaces"
    __table_args__ = (CheckConstraint("kind IN ('team', 'demo')"),)
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(128))
    slug: Mapped[str] = mapped_column(String(128), unique=True)
    kind: Mapped[str] = mapped_column(String(16))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class User(Base):
    __tablename__ = "users"
    __table_args__ = (CheckConstraint("email = lower(email)"),)
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    email: Mapped[str] = mapped_column(String(320), unique=True)
    name: Mapped[str] = mapped_column(String(128))
    password_hash: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    disabled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Membership(Base):
    __tablename__ = "memberships"
    __table_args__ = (CheckConstraint("role IN ('admin', 'member')"),)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), primary_key=True)
    role: Mapped[str] = mapped_column(String(16))


class Invite(Base):
    __tablename__ = "invites"
    __table_args__ = (CheckConstraint("role IN ('admin', 'member')"),)
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"))
    email: Mapped[str] = mapped_column(String(320))
    role: Mapped[str] = mapped_column(String(16))
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ApiToken(Base):
    __tablename__ = "api_tokens"
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"))
    name: Mapped[str] = mapped_column(String(128))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class UserIdentity(Base):
    __tablename__ = "identities"
    user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    provider: Mapped[str] = mapped_column(String(64), primary_key=True)
    external_id: Mapped[str] = mapped_column(String(256), primary_key=True)
    email: Mapped[str | None] = mapped_column(String(320))


class WorkspaceScoped:
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), index=True, server_default="redwood")


class Conversation(WorkspaceScoped, Base):
    __tablename__ = "conversations"
    private_context: Mapped[bool] = mapped_column(Boolean, server_default=sql_text("false"))
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    runtime: Mapped[str] = mapped_column(String(32))
    runtime_session_id: Mapped[str | None] = mapped_column(String(128))
    user_id: Mapped[str | None] = mapped_column(String(64), index=True)
    title: Mapped[str | None] = mapped_column(String(120))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class Run(Base):
    __tablename__ = "runs"
    __table_args__ = (
        CheckConstraint("status IN ('queued', 'running', 'done', 'failed', 'cancelled')"),
        Index("ix_runs_status_created", "status", "created_at"),
        Index("ix_runs_workspace_status", "workspace_id", "status"),
    )
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"))
    user_id: Mapped[str | None] = mapped_column(String(64))
    slack: Mapped[bool] = mapped_column(Boolean, server_default=sql_text("false"))
    # The first successful turn creates the conversation.
    conversation_id: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(16), server_default="queued")
    question: Mapped[str] = mapped_column(Text)
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Message(Base):
    __tablename__ = "messages"
    id: Mapped[int] = mapped_column(Integer, Identity(), primary_key=True)
    conversation_id: Mapped[str] = mapped_column(ForeignKey("conversations.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(16))
    text: Mapped[str] = mapped_column(Text)
    citations: Mapped[list] = mapped_column(JSON, server_default=sql_text("'[]'"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Outbox(Base):
    __tablename__ = "outbox"
    id: Mapped[int] = mapped_column(Integer, Identity(), primary_key=True)
    kind: Mapped[str] = mapped_column(String(16))
    doc_id: Mapped[str] = mapped_column(String(512))
    payload: Mapped[dict] = mapped_column(JSON, server_default=sql_text("'{}'"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)


class Connection(Base):
    __tablename__ = "connections"
    __table_args__ = (
        CheckConstraint("scope IN ('workspace', 'personal')"),
        CheckConstraint("(scope = 'personal') = (owner_user_id IS NOT NULL)"),
        CheckConstraint("status IN ('active', 'needs_auth', 'paused', 'error')"),
    )
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(64), ForeignKey("workspaces.id"), index=True)
    kind: Mapped[str] = mapped_column(String(32))
    scope: Mapped[str] = mapped_column(String(16))
    owner_user_id: Mapped[str | None] = mapped_column(String(64), ForeignKey("users.id"))
    account_label: Mapped[str] = mapped_column(Text)
    creds_ciphertext: Mapped[bytes] = mapped_column(LargeBinary)
    config: Mapped[dict] = mapped_column(JSON().with_variant(JSONB(), "postgresql"), server_default=sql_text("'{}'"))
    status: Mapped[str] = mapped_column(String(16), server_default="active")
    last_error: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[str | None] = mapped_column(String(64), ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class SyncState(Base):
    __tablename__ = "sync_state"
    __table_args__ = (CheckConstraint("lane IN ('backfill', 'incremental')"),)
    connection_id: Mapped[str] = mapped_column(ForeignKey("connections.id", ondelete="CASCADE"), primary_key=True)
    lane: Mapped[str] = mapped_column(String(16), primary_key=True)
    cursor: Mapped[dict] = mapped_column(JSON().with_variant(JSONB(), "postgresql"), server_default=sql_text("'{}'"))
    next_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    lease_owner: Mapped[str | None] = mapped_column(String(32))
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_ok_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    docs_seen: Mapped[int] = mapped_column(BigInteger, server_default="0")


class Document(Base):
    __tablename__ = "documents"
    __table_args__ = (
        UniqueConstraint("connection_id", "external_id"),
        Index("ix_documents_connection_deleted", "connection_id", "deleted_at"),
        CheckConstraint("visibility IN ('workspace', 'owner', 'acl')"),
    )
    id: Mapped[str] = mapped_column(String(512), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(64), ForeignKey("workspaces.id"), index=True)
    connection_id: Mapped[str | None] = mapped_column(ForeignKey("connections.id", ondelete="SET NULL"))
    source: Mapped[str] = mapped_column(String(32))
    external_id: Mapped[str] = mapped_column(Text)
    title: Mapped[str] = mapped_column(Text)
    body: Mapped[str] = mapped_column(Text)
    url: Mapped[str | None] = mapped_column(Text)
    author: Mapped[str | None] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    content_hash: Mapped[str] = mapped_column(String(64))
    visibility: Mapped[str] = mapped_column(String(16))
    principals: Mapped[list[str]] = mapped_column(JSON().with_variant(ARRAY(Text), "postgresql"))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    indexed_hash: Mapped[str | None] = mapped_column(String(64))


class SyncError(Base):
    __tablename__ = "sync_errors"
    connection_id: Mapped[str] = mapped_column(ForeignKey("connections.id", ondelete="CASCADE"), primary_key=True)
    external_id: Mapped[str] = mapped_column(Text, primary_key=True)
    message: Mapped[str] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class Memory(WorkspaceScoped, Base):
    __tablename__ = "memories"
    private_context: Mapped[bool] = mapped_column(Boolean, server_default=sql_text("false"))
    id: Mapped[int] = mapped_column(Integer, Identity(), primary_key=True)
    text: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16), default="pending", server_default="pending", index=True)
    proposed_by: Mapped[str | None] = mapped_column(String(64))
    conversation_id: Mapped[str | None] = mapped_column(String(32))
    decided_by: Mapped[str | None] = mapped_column(String(64))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Person(WorkspaceScoped, Base):
    __tablename__ = "people"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(128))
    email: Mapped[str | None] = mapped_column(String(256), unique=True)
    aliases: Mapped[list] = mapped_column(JSON, default=list, server_default=sql_text("'[]'"))
    role: Mapped[str | None] = mapped_column(String(128))
    team: Mapped[str | None] = mapped_column(String(128))
    topics: Mapped[list] = mapped_column(JSON, default=list, server_default=sql_text("'[]'"))
    sources: Mapped[dict] = mapped_column(JSON, default=dict, server_default=sql_text("'{}'"))
    doc_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    search_text: Mapped[str] = mapped_column(Text, default="", server_default="")
    is_admin: Mapped[bool] = mapped_column(Boolean, default=False, server_default=sql_text("false"))


class ConnectorSource(WorkspaceScoped, Base):
    __tablename__ = "sources"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    kind: Mapped[str] = mapped_column(String(16))
    config: Mapped[dict] = mapped_column(JSON, server_default=sql_text("'{}'"))
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class SourceFile(Base):
    __tablename__ = "source_files"
    __table_args__ = (PrimaryKeyConstraint("source_id", "rel_path"),)
    source_id: Mapped[str] = mapped_column(ForeignKey("sources.id", ondelete="CASCADE"))
    rel_path: Mapped[str] = mapped_column(String(1024))
    doc_id: Mapped[str] = mapped_column(String(512))
    sha256: Mapped[str] = mapped_column(String(64))
    synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class AppSetting(Base):
    __tablename__ = "app_settings"
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[dict] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class SlackEvent(Base):
    __tablename__ = "slack_events"
    event_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


def document_hash(title, body, url, author, visibility, principals) -> str:
    # Match syncd's encoding/json, including its HTML and line separator escapes.
    fields = [title, body, url or "", author or "", visibility, principals]
    encoded = json.dumps(fields, ensure_ascii=False, separators=(",", ":"))
    for char in "<>&\u2028\u2029":
        encoded = encoded.replace(char, f"\\u{ord(char):04x}")
    return hashlib.sha256(encoded.encode()).hexdigest()


async def upsert_document(session, doc_id: str, source: str, title: str, body: str, *, workspace_id: str = "redwood",
                          owner: str | None = None, url: str | None = None, author: str | None = None) -> None:
    visibility = "owner" if owner else "workspace"
    principals = [f"user:{owner}" if owner else f"ws:{workspace_id}"]
    digest = document_hash(title, body, url, author, visibility, principals)
    doc = await session.get(Document, doc_id, with_for_update=True)
    if doc is None:
        doc = Document(id=doc_id, workspace_id=workspace_id, external_id=doc_id, source=source)
        session.add(doc)
    elif doc.workspace_id != workspace_id or doc.connection_id is not None:
        raise ValueError("document belongs to another workspace or connection")
    elif doc.deleted_at is None and doc.content_hash == digest:
        return
    doc.title, doc.body, doc.url, doc.author = title, body, url, author
    doc.visibility, doc.principals = visibility, principals
    doc.updated_at, doc.content_hash = datetime.now(UTC), digest
    doc.deleted_at = doc.indexed_hash = None
    session.add(Outbox(kind="upsert", doc_id=doc_id))


async def delete_document(session, doc_id: str, workspace_id: str) -> None:
    doc = await session.get(Document, doc_id, with_for_update=True)
    if doc is not None:
        if doc.workspace_id != workspace_id or doc.connection_id is not None:
            raise ValueError("document belongs to another workspace or connection")
        if doc.deleted_at is not None:
            return
        doc.deleted_at, doc.indexed_hash = datetime.now(UTC), None
    # Even a legacy document without a recoverable body may still be indexed.
    session.add(Outbox(kind="delete", doc_id=doc_id))


class ConversationStore:
    def __init__(self, engine: AsyncEngine):
        self.sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def runtime_session(self, cid: str, runtime: str | None = None) -> str | None:
        """The session to resume, only when it belongs to `runtime`: a Codex thread id means nothing to the api loop."""
        async with self.sessions() as s:
            c = await s.get(Conversation, cid)
            return c.runtime_session_id if c and (runtime is None or c.runtime == runtime) else None

    async def save_turn(self, cid: str, runtime: str, session_id: str | None, question: str, answer_text: str,
                        citations: list[dict], user_id: str | None = None, workspace_id: str = "redwood",
                        private_context: bool = False) -> None:
        async with self.sessions.begin() as s:
            c = await s.get(Conversation, cid)
            if c is None:
                c = Conversation(id=cid, runtime=runtime, user_id=user_id, workspace_id=workspace_id,
                                 title=" ".join(question.split())[:80])
                s.add(c)
            elif c.workspace_id != workspace_id or c.user_id != user_id:
                raise LookupError("no conversation")
            if session_id:
                c.runtime, c.runtime_session_id = runtime, session_id
            if private_context:
                c.private_context = True
            c.updated_at = func.now()
            await s.flush()
            s.add_all([Message(conversation_id=cid, role="user", text=question, citations=[]),
                       Message(conversation_id=cid, role="assistant", text=answer_text, citations=citations)])

    async def messages(self, cid: str) -> list[dict]:
        async with self.sessions() as s:
            rows = (await s.execute(select(Message).where(Message.conversation_id == cid).order_by(Message.id))).scalars()
            return [{"role": m.role, "text": m.text, "citations": m.citations} for m in rows]

    async def list_for(self, user_id: str, workspace_id: str = "redwood", limit: int = 50) -> list[dict]:
        q = (select(Conversation).where(Conversation.user_id == user_id, Conversation.workspace_id == workspace_id)
             .order_by(Conversation.updated_at.desc(), Conversation.id).limit(limit))
        async with self.sessions() as s:
            return [{"id": c.id, "title": c.title, "updated_at": c.updated_at.isoformat()}
                    for c in (await s.execute(q)).scalars()]

    async def owned(self, cid: str, user_id: str | None, workspace_id: str, *, slack: bool = False) -> Conversation | None:
        query = select(Conversation).where(Conversation.id == cid, Conversation.workspace_id == workspace_id)
        if not slack:
            query = query.where(Conversation.user_id == user_id)
        async with self.sessions() as s:
            return await s.scalar(query)

    async def get(self, cid: str, user_id: str, workspace_id: str) -> dict | None:
        c = await self.owned(cid, user_id, workspace_id)
        if c is None:
            return None
        return {"id": c.id, "title": c.title, "user_id": c.user_id, "messages": await self.messages(cid)}

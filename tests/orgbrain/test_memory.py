import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import StaticPool

from orgbrain.db import Base, ConversationStore, Document, Membership, Outbox, Person, User
from orgbrain.memory import MemoryStore


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def store():
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    sm = ConversationStore(engine).sessions
    async with sm.begin() as s:
        s.add_all([User(id="maria", name="Maria Lopez", email="maria@example.com", password_hash="unused"),
                   Membership(workspace_id="redwood", user_id="maria", role="admin"),
                   Person(id="sam", name="Sam Ortiz", is_admin=True)])
    return MemoryStore(sm), sm


@pytest.mark.anyio
async def test_only_admins_decide_and_approval_indexes_the_memory():
    mem, sm = await store()
    mid = await mem.propose("Deploy freeze starts Dec 15", proposed_by="sam", conversation_id="c1")
    assert [m["status"] for m in await mem.list("pending")] == ["pending"]
    with pytest.raises(PermissionError):
        await mem.decide(mid, "approve", "sam")
    out = await mem.decide(mid, "approve", "maria")
    assert out["status"] == "approved" and out["decided_by"] == "maria"
    with pytest.raises(ValueError):
        await mem.decide(mid, "reject", "maria")
    await mem.decide(mid, "forget", "maria")
    async with sm() as s:
        rows = [(o.kind, o.doc_id, o.payload) for o in (await s.execute(select(Outbox).order_by(Outbox.id))).scalars()]
        doc = await s.get(Document, f"memory:{mid}")
    assert rows == [("upsert", doc.id, {}), ("delete", doc.id, {})]
    assert doc.source == "memory" and doc.deleted_at and doc.principals == ["ws:redwood"]
    assert doc.body.startswith("Deploy freeze starts Dec 15\n\nProposed by Sam Ortiz, approved by Maria Lopez")


@pytest.mark.anyio
async def test_unknown_memory_and_rejection():
    mem, _ = await store()
    with pytest.raises(LookupError):
        await mem.decide(99, "approve", "maria")
    mid = await mem.propose("Use pnpm")
    assert (await mem.decide(mid, "reject", "maria"))["status"] == "rejected"


@pytest.mark.anyio
async def test_list_carries_names_and_accepts_a_status_list():
    mem, _ = await store()
    a = await mem.propose("Deploy freeze starts Dec 15", proposed_by="sam", conversation_id="c1")
    b = await mem.propose("Use pnpm", proposed_by="ghost")
    await mem.propose("Still pending")
    out = await mem.decide(a, "approve", "maria")
    assert (out["proposed_by_name"], out["decided_by_name"]) == ("Sam Ortiz", "Maria Lopez")
    await mem.decide(b, "reject", "maria")
    rows = {m["id"]: m for m in await mem.list("approved, rejected")}
    assert sorted(rows) == [a, b]
    assert (rows[a]["proposed_by_name"], rows[a]["decided_by_name"]) == ("Sam Ortiz", "Maria Lopez")
    assert rows[b]["proposed_by_name"] is None and rows[b]["decided_by_name"] == "Maria Lopez"

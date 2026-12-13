from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import and_, func, select
from sqlalchemy.orm import aliased

from orgbrain.db import Membership, Memory, Person, User, enqueue

MOVES = {("pending", "approve"): "approved", ("pending", "reject"): "rejected", ("approved", "forget"): "forgotten"}


def _row(m: Memory, proposed_by_name: str | None = None, decided_by_name: str | None = None) -> dict:
    return {"id": m.id, "text": m.text, "status": m.status, "proposed_by": m.proposed_by,
            "proposed_by_name": proposed_by_name, "conversation_id": m.conversation_id, "decided_by": m.decided_by,
            "decided_by_name": decided_by_name,
            "decided_at": m.decided_at.isoformat() if m.decided_at else None,
            "created_at": m.created_at.isoformat() if m.created_at else None}


class MemoryStore:
    def __init__(self, sessions):
        self.sessions = sessions

    async def propose(self, text: str, proposed_by: str | None = None, conversation_id: str | None = None,
                      workspace_id: str = "redwood", *, private_context: bool = False) -> int:
        if private_context and not proposed_by:
            raise ValueError("a private memory requires an owner")
        async with self.sessions.begin() as s:
            m = Memory(text=text.strip(), proposed_by=proposed_by, conversation_id=conversation_id,
                       workspace_id=workspace_id, private_context=private_context)
            s.add(m)
            await s.flush()
            return m.id

    async def list(self, status: str | None = None, workspace_id: str = "redwood", *, user_id: str | None = None) -> list[dict]:
        proposer, decider = aliased(User), aliased(User)
        # Legacy Redwood and Slack rows can still reference the directory.
        author, reviewer = aliased(Person), aliased(Person)
        q = (select(Memory, func.coalesce(proposer.name, author.name), func.coalesce(decider.name, reviewer.name))
             .outerjoin(proposer, proposer.id == Memory.proposed_by)
             .outerjoin(decider, decider.id == Memory.decided_by)
             .outerjoin(author, and_(author.id == Memory.proposed_by, author.workspace_id == workspace_id))
             .outerjoin(reviewer, and_(reviewer.id == Memory.decided_by, reviewer.workspace_id == workspace_id))
             .where(Memory.workspace_id == workspace_id, ~Memory.private_context | (Memory.proposed_by == user_id))
             .order_by(Memory.id.desc()))
        if status:
            q = q.where(Memory.status.in_([x.strip() for x in status.split(",") if x.strip()]))
        async with self.sessions() as s:
            return [_row(m, pn, dn) for m, pn, dn in (await s.execute(q)).all()]

    async def decide(self, memory_id: int, action: str, user_id: str, workspace_id: str = "redwood",
                     *, slack: bool = False) -> dict:
        async with self.sessions.begin() as s:
            if slack:
                user = await s.scalar(select(Person).where(Person.id == user_id, Person.workspace_id == workspace_id,
                                                           Person.is_admin))
            else:
                user = await s.scalar(select(User).join(Membership).where(User.id == user_id, User.disabled_at.is_(None),
                                      Membership.workspace_id == workspace_id, Membership.role == "admin"))
            if user is None:
                raise PermissionError(f"{user_id} is not an admin")
            m = await s.scalar(select(Memory).where(Memory.id == memory_id, Memory.workspace_id == workspace_id)
                               .with_for_update())
            if m is None or (m.private_context and m.proposed_by != user_id):
                raise LookupError(f"no memory {memory_id}")
            new = MOVES.get((m.status, action))
            if new is None:
                raise ValueError(f"cannot {action} a {m.status} memory")
            m.status, m.decided_by, m.decided_at = new, user_id, datetime.now(UTC)
            doc_id = f"memory:{m.id}"
            access = {"principals": [f"user:{m.proposed_by}"]} if m.private_context else {}
            proposer = await s.get(User, m.proposed_by) if m.proposed_by else None
            if not proposer and m.proposed_by:
                proposer = await s.scalar(select(Person).where(Person.id == m.proposed_by, Person.workspace_id == workspace_id))
            if new == "approved":
                who = proposer.name if proposer else (m.proposed_by or "a teammate")
                content = f"{m.text}\n\nProposed by {who}, approved by {user.name} on {m.decided_at:%Y-%m-%d}."
                enqueue(s, "upsert", doc_id, {"source": "memory", "title": f"Memory: {m.text[:80]}",
                                              "content": content, **access}, workspace_id=workspace_id)
            elif new == "forgotten":
                enqueue(s, "delete", doc_id, access, workspace_id=workspace_id)
            await s.flush()
            return _row(m, proposer.name if proposer else None, user.name)


@dataclass
class AppStores:
    memories: MemoryStore
    people: "object | None" = None
    redis: "object | None" = None

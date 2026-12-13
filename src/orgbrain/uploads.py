"""Files uploaded from the Sources page land in one managed folder, synced through the folder connector."""

import asyncio
import hashlib
from pathlib import Path, PurePath

from sqlalchemy import func, select

from orgbrain.connectors.folder import SUFFIXES
from orgbrain.db import ConnectorSource, Document, Memory, Outbox, SourceFile
from orgbrain.scope import Scope


def upload_id(workspace_id: str) -> str:
    if workspace_id == "redwood":
        return "uploads"
    return "uploads-" + hashlib.sha256(workspace_id.encode()).hexdigest()[:32]


def upload_root(root: Path, workspace_id: str) -> Path:
    # Redwood sync walks the original folder recursively, so other folders must be siblings.
    return root if workspace_id == "redwood" else root.with_name(f"{root.name}-{upload_id(workspace_id)}")


def save_uploads(root: Path, files: list[tuple[str, bytes]]) -> list[str]:
    root.mkdir(parents=True, exist_ok=True)
    saved, rejected = [], []
    for name, data in files:
        base = PurePath(name.replace("\\", "/")).name
        if not base or base.startswith(".") or PurePath(base).suffix.lower() not in SUFFIXES:
            rejected.append(name)
            continue
        (root / base).write_bytes(data)
        saved.append(base)
    if not saved:
        raise ValueError(f"no supported files: {', '.join(rejected)}")
    return saved


async def document_is_current(sessions, doc_id: str, scope: Scope) -> bool:
    """Honor deletes and permission changes in Postgres while indexing catches up."""
    workspace_id = scope.workspace_id
    async with sessions() as s:
        if doc_id.startswith("memory:"):
            mid = doc_id.removeprefix("memory:")
            if not mid.isdecimal() or len(mid) > 10 or int(mid) > 2_147_483_647:
                return False
            memory = (await s.execute(select(Memory.private_context, Memory.proposed_by).where(
                Memory.id == int(mid), Memory.status == "approved", Memory.workspace_id == workspace_id))).one_or_none()
            return memory is not None and (not memory.private_context or f"user:{memory.proposed_by}" in scope.principals)
        if doc_id.startswith(("file:", "slack-live:")):
            return bool(await s.scalar(select(SourceFile.doc_id).join(ConnectorSource).where(
                SourceFile.doc_id == doc_id, ConnectorSource.workspace_id == workspace_id)))
        row = (await s.execute(select(Document.workspace_id, Document.principals, Document.deleted_at)
                               .where(Document.id == doc_id))).one_or_none()
        # Only synced documents have a Postgres record. DocReader always checks the indexed scope.
        return row is None or (row.workspace_id == workspace_id and row.deleted_at is None
                               and not set(scope.principals).isdisjoint(row.principals))


async def sources_overview(sessions, docs, scope: Scope) -> dict:
    workspace_id = scope.workspace_id
    async with sessions() as s:
        connectors = (await s.scalars(select(ConnectorSource).where(ConnectorSource.workspace_id == workspace_id)
                                      .order_by(ConnectorSource.id))).all()
        files = {}
        for c in connectors:
            files[c.id] = list((await s.execute(select(SourceFile.doc_id).where(SourceFile.source_id == c.id))).scalars())
        pending = await s.scalar(select(func.count()).select_from(Outbox).where(Outbox.published_at.is_(None),
                                 func.coalesce(Outbox.payload["workspace_id"].as_string(), "redwood") == workspace_id))
        memories = await s.scalars(select(Memory.id).where(Memory.workspace_id == workspace_id, Memory.status == "approved"))
        live_ids = {f"memory:{mid}" for mid in memories}
        for ids in files.values():
            live_ids.update(ids)
    corpus = await asyncio.to_thread(docs.counts, scope, live_ids) if docs is not None else {}
    indexed = {cid: len(await asyncio.to_thread(docs.has, ids, scope=scope)) if docs is not None else 0 for cid, ids in files.items()}
    return {"corpus": corpus, "pending": pending, "connectors": [
        {"id": "uploads" if c.id == upload_id(workspace_id) else c.id, "kind": c.kind, "path": (c.config or {}).get("path"),
         "last_synced_at": c.last_synced_at.isoformat() if c.last_synced_at else None,
         "files": len(files[c.id]), "indexed": indexed[c.id]} for c in connectors]}

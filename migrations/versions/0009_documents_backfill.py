"""Recover live Python documents from the last event for each id."""

import sqlalchemy as sa
from alembic import op

from orgbrain.db import document_hash

revision = "0009"
down_revision = "0008"


def upgrade() -> None:
    conn = op.get_bind()
    metadata = sa.MetaData()
    outbox = sa.Table("outbox", metadata, autoload_with=conn)
    documents = sa.Table("documents", metadata, autoload_with=conn)
    workspaces = sa.Table("workspaces", metadata, autoload_with=conn)
    known = set(conn.scalars(sa.select(workspaces.c.id)))
    latest = sa.select(sa.func.max(outbox.c.id)).group_by(outbox.c.doc_id)
    query = (sa.select(outbox.c.doc_id, outbox.c.payload, outbox.c.created_at)
             .outerjoin(documents, documents.c.id == outbox.c.doc_id)
             .where(outbox.c.id.in_(latest), outbox.c.kind == "upsert", documents.c.id.is_(None)))
    copied = skipped = 0
    for page in conn.execute(query.execution_options(yield_per=1000)).partitions(1000):
        rows = []
        for doc_id, payload, created_at in page:
            if not isinstance(payload, dict):
                skipped += 1
                continue
            workspace, principals = payload.get("workspace_id"), payload.get("principals")
            source, title, body = payload.get("source"), payload.get("title"), payload.get("content")
            url, author = payload.get("url"), payload.get("author")
            if (not isinstance(workspace, str) or workspace not in known
                    or not isinstance(principals, list) or not principals
                    or not all(isinstance(p, str) and p.strip() for p in principals)
                    or not isinstance(source, str) or not 0 < len(source) <= 32
                    or not isinstance(title, str) or not isinstance(body, str)
                    or any(value is not None and not isinstance(value, str) for value in (url, author))):
                skipped += 1
                continue
            if principals == [f"ws:{workspace}"]:
                visibility = "workspace"
            elif len(principals) == 1 and principals[0].startswith("user:"):
                visibility = "owner"
            else:
                visibility = "acl"
            rows.append(dict(id=doc_id, workspace_id=workspace, source=source, external_id=doc_id,
                             title=title, body=body, url=url, author=author, updated_at=created_at,
                             visibility=visibility, principals=principals,
                             content_hash=document_hash(title, body, url, author, visibility, principals)))
        if rows:
            conn.execute(documents.insert(), rows)
            copied += len(rows)
    print(f"Backfilled {copied} documents, skipped {skipped} unrecoverable payloads.")


def downgrade() -> None:
    # Recovered rows may already have been edited. They are valid in 0008.
    pass

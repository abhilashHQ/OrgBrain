import asyncio
import json
import sqlite3
from unittest.mock import Mock

import fakeredis
import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from orgbrain import cli
from orgbrain.db import document_hash
from orgbrain.index_writer import NewDoc
from orgbrain.worker import consume_once, ensure_group, relay_once


def test_backfill_and_filtered_replay(tmp_path, monkeypatch, capsys):
    db = tmp_path / "documents.db"
    url = f"sqlite+aiosqlite:///{db.as_posix()}"
    config = Config("alembic.ini")
    config.set_main_option("sqlalchemy.url", url)
    command.upgrade(config, "0008")
    old = {"source": "memory", "title": "freeze", "content": "old", "workspace_id": "redwood",
           "principals": ["ws:redwood"]}
    private = {**old, "workspace_id": "team", "principals": ["user:a"], "content": "new"}
    with sqlite3.connect(db) as conn:
        conn.execute("INSERT INTO workspaces(id,slug,name,kind) VALUES ('team','team','Team','team')")
        conn.execute("INSERT INTO documents(id,workspace_id,source,external_id,title,body,content_hash,visibility,"
                     "principals,deleted_at) VALUES ('existing','team','memory','e','t','preserve','h','owner',"
                     "'[\"user:a\"]',CURRENT_TIMESTAMP)")
        history = [("upsert", "private", old), ("upsert", "private", private), ("upsert", "other", old),
                   ("upsert", "another", {**private, "source": "files"}), ("upsert", "existing", private),
                   ("upsert", "gone", old), ("delete", "gone", {}), ("upsert", "empty", {}),
                   ("upsert", "unsafe", {**private, "principals": []})]
        conn.executemany("INSERT INTO outbox(kind,doc_id,payload,published_at) VALUES (?,?,?,CURRENT_TIMESTAMP)",
                         [(kind, key, json.dumps(payload)) for kind, key, payload in history])
    command.upgrade(config, "0009")
    assert "Backfilled 3 documents, skipped 2" in capsys.readouterr().out
    with sqlite3.connect(db) as conn:
        assert dict(conn.execute("SELECT id,body FROM documents")) == {
            "private": "new", "other": "old", "another": "new", "existing": "preserve"}
        digest = document_hash("freeze", "new", None, None, "owner", ["user:a"])
        assert conn.execute("SELECT visibility,content_hash FROM documents WHERE id='private'").fetchone() == ("owner", digest)
        conn.execute("UPDATE documents SET indexed_hash=content_hash")

    monkeypatch.setenv("ORGBRAIN_DATABASE_URL", url)
    assert cli.main(["reindex", "--workspace", "team", "--source", "memory"]) == 0
    assert "Queued documents: 1, batches: 1" in capsys.readouterr().out
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT id FROM documents WHERE indexed_hash IS NULL").fetchall() == [("private",)]
        assert conn.execute("SELECT kind,doc_id,payload FROM outbox WHERE published_at IS NULL").fetchall() == [
            ("upsert", "private", "{}")]

    async def replay():
        engine = create_async_engine(url)
        sessions = async_sessionmaker(engine)
        redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
        writer = Mock()
        writer.upsert_many.return_value = {"private": [1.]}
        await ensure_group(redis)
        assert await relay_once(sessions, redis) == 1
        assert await consume_once(redis, writer, sessions, block_ms=10) == 1
        writer.upsert_many.assert_called_once_with([NewDoc("private", "memory", "freeze", "new", "team", ["user:a"])])
        await engine.dispose()

    asyncio.run(replay())
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT indexed_hash FROM documents WHERE id='private'").fetchone() == (digest,)
        conn.executemany("INSERT INTO documents(id,workspace_id,source,external_id,title,body,content_hash,visibility,"
                         "principals) SELECT ?,workspace_id,source,external_id,title,body,content_hash,visibility,"
                         "principals FROM documents WHERE id='other'", [(str(i),) for i in range(1000)])
    assert cli.main(["reindex", "--all"]) == 0
    assert "Queued documents: 1003, batches: 2" in capsys.readouterr().out
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT count(DISTINCT doc_id) FROM outbox WHERE published_at IS NULL").fetchone() == (1003,)
        assert conn.execute("SELECT id FROM documents WHERE indexed_hash IS NOT NULL").fetchall() == [("existing",)]


@pytest.mark.parametrize("args", [[], ["--all", "--workspace", "team"]])
def test_reindex_requires_filters_or_all(args):
    with pytest.raises(SystemExit) as error:
        cli.main(["reindex", *args])
    assert error.value.code == 2

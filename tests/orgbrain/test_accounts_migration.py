import io
import sqlite3

from alembic import command
from alembic.config import Config


def test_private_context_defaults_to_shared_for_existing_data(tmp_path):
    db = tmp_path / "context.db"
    config = Config("alembic.ini")
    config.set_main_option("sqlalchemy.url", f"sqlite+aiosqlite:///{db.as_posix()}")
    command.upgrade(config, "0006")
    with sqlite3.connect(db) as conn:
        conn.execute("INSERT INTO conversations (id, runtime) VALUES ('old', 'codex')")
        conn.execute("INSERT INTO memories (text) VALUES ('remember')")
    command.upgrade(config, "0007")
    with sqlite3.connect(db) as conn:
        for table in ("conversations", "memories"):
            assert conn.execute(f"SELECT private_context FROM {table}").fetchone() == (0,)
    command.downgrade(config, "0006")


def test_connection_config(tmp_path):
    db = tmp_path / "connections.db"
    config = Config("alembic.ini")
    config.set_main_option("sqlalchemy.url", f"sqlite+aiosqlite:///{db.as_posix()}")
    command.upgrade(config, "0010")
    with sqlite3.connect(db) as conn:
        conn.execute("INSERT INTO connections (id,workspace_id,kind,scope,account_label,creds_ciphertext) "
                     "VALUES ('c','ws','slack','workspace','demo',X'01')")
    command.upgrade(config, "0011")
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT config FROM connections").fetchone() == ("{}",)
    command.downgrade(config, "0010")
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT creds_ciphertext FROM connections").fetchone() == (b"\x01",)


def test_unmapped_identities(tmp_path):
    db = tmp_path / "identities.db"
    config = Config("alembic.ini")
    config.set_main_option("sqlalchemy.url", f"sqlite+aiosqlite:///{db.as_posix()}")
    command.upgrade(config, "0010")
    with sqlite3.connect(db) as conn:
        conn.execute("INSERT INTO users (id,email,name,password_hash) VALUES ('a','a@example.com','A','hash')")
        conn.execute("INSERT INTO identities VALUES ('a','slack','U1','a@example.com')")
        conn.execute("INSERT INTO identities (provider,external_id,email) VALUES ('slack','U2','b@example.com')")
    command.downgrade(config, "0009")
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT external_id,user_id FROM identities").fetchall() == [("U1", "a")]
        assert conn.execute("SELECT [notnull] FROM pragma_table_info('identities') WHERE name='user_id'").fetchone() == (1,)


def test_accounts_backfill_and_downgrade(tmp_path):
    db = tmp_path / "accounts.db"
    config = Config("alembic.ini")
    config.set_main_option("sqlalchemy.url", f"sqlite+aiosqlite:///{db.as_posix()}")
    command.upgrade(config, "0004")
    with sqlite3.connect(db) as conn:
        conn.executescript("""
            INSERT INTO conversations (id, runtime) VALUES ('old', 'codex');
            INSERT INTO messages (conversation_id, role, text) VALUES ('old', 'user', 'Hello');
            INSERT INTO memories (text) VALUES ('remember');
            INSERT INTO people (id, name) VALUES ('first', 'First');
            INSERT INTO sources (id, kind) VALUES ('uploads', 'folder');
            INSERT INTO source_files (source_id, rel_path, doc_id, sha256) VALUES ('uploads', 'x', 'x', '');
        """)
    command.upgrade(config, "0005")
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT id, slug, name, kind FROM workspaces").fetchall() == [
            ("redwood", "redwood", "Redwood Inference", "demo")]
        for table in ("conversations", "memories", "people", "sources"):
            assert conn.execute(f"SELECT workspace_id FROM {table}").fetchall() == [("redwood",)]
            assert conn.execute(f"PRAGMA foreign_key_list({table})").fetchone()[2:5] == ("workspaces", "workspace_id", "id")
            assert conn.execute(f"PRAGMA index_info(ix_{table}_workspace_id)").fetchone()[2] == "workspace_id"
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
        assert conn.execute("SELECT text FROM messages").fetchone() == ("Hello",)
        assert conn.execute("SELECT source_id FROM source_files").fetchone() == ("uploads",)
    command.downgrade(config, "0004")
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT id FROM conversations").fetchone() == ("old",)
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []


def test_postgres_ddl_seeds_redwood_before_backfill():
    sql = io.StringIO()
    config = Config("alembic.ini", output_buffer=sql)
    config.set_main_option("sqlalchemy.url", "postgresql+asyncpg://localhost/orgbrain")
    command.upgrade(config, "0004:0005", sql=True)
    ddl = sql.getvalue()
    assert ddl.index("INSERT INTO workspaces") < ddl.index("ALTER TABLE conversations")
    assert ddl.count("DEFAULT 'redwood' NOT NULL") == 4
    assert ddl.count("FOREIGN KEY(workspace_id) REFERENCES workspaces (id)") == 7

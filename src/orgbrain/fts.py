"""Exact phrase lookup: a contentless SQLite FTS5 index over the docstore's titles and texts.

Lives in its own file beside the docstore and reads document text from it by rowid. Disk-backed, so it fits next to
Qdrant on a laptop (a Qdrant phrase index over the full texts needed more than 7 GB of RAM to build).

  uv run --extra app python -m orgbrain.fts                # builds data/index/fts.sqlite from data/index/docstore.sqlite
"""

import argparse
import json
import sqlite3
import time
from contextlib import closing
from itertools import zip_longest
from pathlib import Path

from entsearch.data import ROOT
from orgbrain.scope import Scope


VISIBLE = """d.workspace_id = ? AND EXISTS (
    SELECT 1 FROM json_each(d.principals) WHERE value IN (SELECT value FROM json_each(?))
)"""


def visibility_args(scope: Scope) -> tuple[str, str]:
    return scope.workspace_id, json.dumps(scope.principals)


def build(docstore: Path, out: Path) -> None:
    out.unlink(missing_ok=True)
    con = sqlite3.connect(f"file:{out.as_posix()}", uri=True)
    con.execute("PRAGMA journal_mode=OFF")
    con.execute("PRAGMA synchronous=OFF")
    con.execute("CREATE VIRTUAL TABLE fts USING fts5(title, content, content='', tokenize='unicode61 remove_diacritics 2')")
    con.execute("ATTACH DATABASE ? AS store", (f"file:{docstore.as_posix()}?mode=ro",))
    con.execute("INSERT INTO fts(rowid, title, content) SELECT rowid, title, content FROM store.docs")
    con.commit()
    con.execute("INSERT INTO fts(fts) VALUES('optimize')")
    con.commit()
    con.close()


def ensure_live(path: Path) -> None:
    """Keep live FTS keyed by docs.rowid, with the ACL stored only once in the external content table."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path, timeout=30)) as con, con:
        # The worker, API and search service can all start against the same old file.
        con.execute("BEGIN IMMEDIATE")
        con.execute("CREATE TABLE IF NOT EXISTS docs (doc_id TEXT PRIMARY KEY, source_type TEXT, title TEXT, "
                    "content TEXT, workspace_id TEXT NOT NULL, principals TEXT NOT NULL)")
        columns = {row[1] for row in con.execute("PRAGMA table_info(docs)")}
        if "workspace_id" not in columns:
            con.execute("ALTER TABLE docs ADD COLUMN workspace_id TEXT")
            con.execute("UPDATE docs SET workspace_id = 'redwood'")
        if "principals" not in columns:
            con.execute("ALTER TABLE docs ADD COLUMN principals TEXT")
            con.execute("""UPDATE docs SET principals = json_array('ws:redwood') WHERE workspace_id = 'redwood'""")
        if "principals" not in {row[1] for row in con.execute("PRAGMA table_info(fts)")}:
            con.execute("DROP TABLE IF EXISTS fts")
            con.execute("CREATE VIRTUAL TABLE fts USING fts5(title, content, workspace_id UNINDEXED, "
                        "principals UNINDEXED, content='docs', tokenize='unicode61 remove_diacritics 2')")
            con.execute("INSERT INTO fts(fts) VALUES('rebuild')")
        con.execute("CREATE INDEX IF NOT EXISTS docs_workspace ON docs(workspace_id)")


class PhraseIndex:
    """Phrase lookup over the Redwood index and, when given, the live store. Each index ranks its own matches by BM25;
    the two lists are interleaved by rank, live first, since FTS5 scores from separate indexes are not comparable (IDF
    is per index)."""

    def __init__(self, fts: Path, docstore: Path, live: Path | None = None):
        self.fts, self.docstore, self.con = fts, docstore, None
        self.live = (sqlite3.connect(f"file:{live.as_posix()}?mode=ro", uri=True, timeout=30, check_same_thread=False)
                     if live else None)

    @staticmethod
    def _query(con: sqlite3.Connection, docs: str, match: str, sources: list[str] | None, k: int,
               scope: Scope) -> list[tuple]:
        principals = "d.principals" if docs == "docs" else "NULL"
        sql = (f"SELECT d.doc_id, d.source_type, d.title, d.content, {principals} FROM fts JOIN {docs} d "
               "ON d.rowid = fts.rowid WHERE fts MATCH ?")
        args: list = [match]
        if docs == "docs":
            sql += f" AND {VISIBLE}"
            args.extend(visibility_args(scope))
        if sources:
            sql += f" AND d.source_type IN ({','.join('?' * len(sources))})"
            args += sources
        return con.execute(sql + " ORDER BY bm25(fts) LIMIT ?", [*args, k]).fetchall()

    def search(self, phrase: str, sources: list[str] | None, k: int, *, scope: Scope) -> list[tuple[str, str, str, str, bool]]:
        """Documents containing the phrase, including whether access is restricted, best BM25 first."""
        match = '"' + phrase.replace('"', '""') + '"'
        rows = []
        if scope.sees_redwood and self.fts.exists() and self.docstore.exists():
            if self.con is None:
                con = sqlite3.connect(f"file:{self.fts.as_posix()}?mode=ro", uri=True, check_same_thread=False)
                con.execute("ATTACH DATABASE ? AS store", (f"file:{self.docstore.as_posix()}?mode=ro",))
                self.con = con
            rows = self._query(self.con, "store.docs", match, sources, k, scope)
        if self.live is not None:
            pairs = zip_longest(self._query(self.live, "docs", match, sources, k, scope), rows)
            rows = [r for pair in pairs for r in pair if r is not None]
        return [(doc_id, source, title, content, acl is not None and f"ws:{scope.workspace_id}" not in json.loads(acl))
                for doc_id, source, title, content, acl in rows[:k]]


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--docstore", type=Path, default=ROOT / "data/index/docstore.sqlite")
    p.add_argument("--out", type=Path, default=ROOT / "data/index/fts.sqlite")
    a = p.parse_args()
    t0 = time.time()
    build(a.docstore, a.out)
    print(f"built {a.out} in {time.time() - t0:.0f}s, {a.out.stat().st_size / 1e9:.2f} GB")

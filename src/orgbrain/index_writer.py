"""Writes documents into every index search reads: Qdrant documents (BM25 sparse + full text), Qdrant chunks
(dense), and the live store (orgbrain.fts.ensure_live) for phrase lookup. The ingest worker is the only writer; the
Redwood docstore and FTS files are never touched."""

import json
import sqlite3
from dataclasses import dataclass
from pathlib import Path

from prometheus_client import Histogram
from qdrant_client import QdrantClient, models

from entsearch.data import doc_text
from entsearch.index.chunking import CHUNK_SIZE, chunk_text
from orgbrain.bm25 import doc_vector_from_text
from orgbrain.fts import ensure_live
from orgbrain.qdrant_store import CHUNKS, DOCS, chunk_point_id, doc_point_id, scope_filter
from orgbrain.scope import Scope

# The models service serializes the whole request under one lock.
EMBED_BATCH = 32
EMBED_SECONDS = Histogram("orgbrain_worker_embed_seconds", "Time per document embedding request")


@dataclass
class NewDoc:
    doc_id: str
    source: str
    title: str
    content: str
    workspace_id: str
    principals: list[str]


class IndexWriter:
    def __init__(self, client: QdrantClient, models_, avgdl: float, live: Path):
        self.client, self.models, self.avgdl = client, models_, avgdl
        ensure_live(live)
        self.db = sqlite3.connect(live, timeout=30, check_same_thread=False)

    def _first_vector(self, doc_id: str, scope: Scope) -> list[float] | None:
        flt = scope_filter(scope)
        flt.must.append(models.HasIdCondition(has_id=[chunk_point_id(doc_id, 0)]))
        pts, _ = self.client.scroll(CHUNKS, scroll_filter=flt, limit=1, with_payload=False, with_vectors=["dense"])
        return list(pts[0].vector["dense"]) if pts else None

    def indexed_scope(self, doc_id: str) -> Scope | None:
        row = self.db.execute("SELECT workspace_id, principals FROM docs WHERE doc_id = ?", (doc_id,)).fetchone()
        if row:
            return Scope.from_payload({"workspace_id": row[0], "principals": json.loads(row[1])})
        # A failed write can leave Qdrant ahead of the live SQLite transaction.
        points = self.client.retrieve(DOCS, [doc_point_id(doc_id)], with_payload=["workspace_id", "principals"])
        if points:
            return Scope.from_payload(points[0].payload)
        return None

    def _drop(self, doc_ids: list[str], workspace_id: str) -> None:
        # An ACL change must also remove chunks with the previous principals.
        selector = models.FilterSelector(filter=models.Filter(must=[
            models.FieldCondition(key="workspace_id", match=models.MatchValue(value=workspace_id)),
            models.FieldCondition(key="doc_id", match=models.MatchAny(any=doc_ids)),
        ]))
        self.client.delete(CHUNKS, selector, wait=True)
        self.client.delete(DOCS, selector, wait=True)
        where = "workspace_id = ? AND doc_id IN (SELECT value FROM json_each(?))"
        params = (workspace_id, json.dumps(doc_ids))
        self.db.execute("INSERT INTO fts(fts, rowid, title, content) SELECT 'delete', rowid, title, content "
                        "FROM docs WHERE " + where, params)
        self.db.execute("DELETE FROM docs WHERE " + where, params)

    def upsert(self, doc: NewDoc) -> list[float]:
        return self.upsert_many([doc])[doc.doc_id]

    def upsert_many(self, docs: list[NewDoc]) -> dict[str, list[float]]:
        if not docs:
            return {}
        by_workspace = {}
        chunks, doc_points, rows, offsets = [], [], [], []
        for doc in docs:
            by_workspace.setdefault(doc.workspace_id, []).append(doc.doc_id)
            text = doc_text(doc.title, doc.content)
            start = len(chunks)
            chunks.extend(chunk_text(text, CHUNK_SIZE))
            payload = {"doc_id": doc.doc_id, "source": doc.source, "workspace_id": doc.workspace_id,
                       "principals": doc.principals}
            offsets.append((start, len(chunks), payload))
            idx, val = doc_vector_from_text(text, self.avgdl)
            doc_points.append(models.PointStruct(
                id=doc_point_id(doc.doc_id), vector={"bm25": models.SparseVector(indices=idx, values=val)},
                payload={**payload, "title": doc.title, "content": doc.content}))
            rows.append((doc.doc_id, doc.source, doc.title, doc.content, doc.workspace_id, json.dumps(doc.principals)))

        vectors = []
        for start in range(0, len(chunks), EMBED_BATCH):
            batch = chunks[start:start + EMBED_BATCH]
            with EMBED_SECONDS.time():
                result = self.models.embed_documents(batch)
            if len(result) != len(batch):
                raise ValueError("wrong number of document embeddings")
            vectors.extend(result)

        first_vectors, chunk_points = {}, []
        for start, end, payload in offsets:
            doc_id = payload["doc_id"]
            first_vectors[doc_id] = list(vectors[start])
            for i, vector in enumerate(vectors[start:end]):
                chunk_points.append(models.PointStruct(id=chunk_point_id(doc_id, i), vector={"dense": vector},
                                                       payload={**payload, "chunk_idx": i}))
        with self.db:
            for workspace_id, doc_ids in by_workspace.items():
                self._drop(doc_ids, workspace_id)
            self.db.executemany("INSERT INTO docs (doc_id, source_type, title, content, workspace_id, principals) "
                                "VALUES (?, ?, ?, ?, ?, ?)", rows)
            self.db.execute("INSERT INTO fts(rowid, title, content) SELECT rowid, title, content FROM docs "
                            "WHERE doc_id IN (SELECT value FROM json_each(?))", (json.dumps(list(first_vectors)),))
            self.client.upsert(DOCS, doc_points, wait=True)
            self.client.upsert(CHUNKS, chunk_points, wait=True)
        return first_vectors

    def delete(self, doc_id: str, scope: Scope) -> list[float] | None:
        first = self._first_vector(doc_id, scope)
        with self.db:
            self._drop([doc_id], scope.workspace_id)
        return first

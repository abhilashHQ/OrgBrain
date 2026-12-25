package syncd

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"go.opentelemetry.io/otel/attribute"
)

func upsertPayload() map[string]any {
	return map[string]any{}
}

// Access fields are hashed too: a doc that only changes who can see it must still be rewritten and reindexed.
func contentHash(doc RawDoc) string {
	fields, _ := json.Marshal([]any{doc.Title, doc.Body, doc.URL, doc.Author, doc.Visibility, doc.Principals})
	return fmt.Sprintf("%x", sha256.Sum256(fields))
}

func tombstone(ctx context.Context, tx pgx.Tx, connectionID string, externalID *string) (int64, error) {
	result, err := tx.Exec(ctx, `
        WITH removed AS (
            UPDATE documents SET deleted_at=now(), indexed_hash=NULL
            WHERE connection_id=$1 AND ($2::text IS NULL OR external_id=$2) AND deleted_at IS NULL
            RETURNING id
        )
        INSERT INTO outbox(kind, doc_id) SELECT 'delete', id FROM removed`, connectionID, externalID)
	return result.RowsAffected(), err
}

func validText(value string) bool {
	return utf8.ValidString(value) && !strings.ContainsRune(value, 0)
}

func (job lease) prepare(doc *RawDoc) bool {
	if doc.Err != nil || !validText(doc.Title) || !validText(doc.Body) || !validText(doc.URL) || !validText(doc.Author) {
		return false
	}
	if doc.UpdatedAt.IsZero() {
		doc.UpdatedAt = time.Now().UTC()
	}
	if doc.Visibility == "" {
		doc.Visibility = "workspace"
		if job.user != nil {
			doc.Visibility = "owner"
		}
	}
	switch doc.Visibility {
	case "workspace":
		doc.Principals = []string{"ws:" + job.workspace}
	case "owner":
		if job.user == nil {
			return false
		}
		doc.Principals = []string{"user:" + *job.user}
	case "acl":
		if len(doc.Principals) == 0 {
			return false
		}
		for _, principal := range doc.Principals {
			if principal == "" || !validText(principal) {
				return false
			}
		}
	default:
		return false
	}
	return true
}

// Only live rows can suppress an upsert. The connection lock keeps this
// snapshot current while applying the page, including repeated IDs.
func liveHashes(ctx context.Context, tx pgx.Tx, id string, changes page) (map[string]string, error) {
	var ids []string
	for _, item := range changes {
		if !item.deleted && validText(item.doc.ExternalID) {
			ids = append(ids, item.doc.ExternalID)
		}
	}
	rows, err := tx.Query(ctx, `
        SELECT external_id, content_hash FROM documents
        WHERE connection_id=$1 AND deleted_at IS NULL AND external_id=ANY($2::text[])`, id, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	hashes := make(map[string]string, len(ids))
	for rows.Next() {
		var externalID, hash string
		if err := rows.Scan(&externalID, &hash); err != nil {
			return nil, err
		}
		hashes[externalID] = hash
	}
	return hashes, rows.Err()
}

func (job lease) apply(ctx context.Context, tx pgx.Tx, item change, hashes map[string]string) (string, error) {
	doc := item.doc
	id := job.kind + ":" + job.id + ":" + doc.ExternalID
	ctx, span := tracer.Start(ctx, "sync.document")
	defer span.End()
	span.SetAttributes(attribute.String("document.id", id))
	if doc.ExternalID == "" || !validText(id) || utf8.RuneCountInString(id) > 512 || (!item.deleted && !job.prepare(&doc)) {
		externalID := doc.ExternalID
		if !validText(externalID) || len(externalID) > 2048 {
			externalID = fmt.Sprintf("sha256:%x", sha256.Sum256([]byte(externalID)))
		}
		slog.Warn("skipping failed document", "connection", job.id, "external_id", externalID)
		message := "invalid or unavailable document"
		var note syncNote
		if errors.As(doc.Err, &note) {
			message = string(note)
		}
		_, err := tx.Exec(ctx, `
            INSERT INTO sync_errors(connection_id,external_id,message) VALUES ($1,$2,$3)
            ON CONFLICT(connection_id,external_id) DO UPDATE SET message=excluded.message,updated_at=now()`, job.id, externalID, message)
		return "failed", err
	}
	if item.deleted {
		count, err := tombstone(ctx, tx, job.id, &doc.ExternalID)
		delete(hashes, doc.ExternalID)
		if count == 0 {
			return "", err
		}
		return "deleted", err
	}
	hash := contentHash(doc)
	if hashes[doc.ExternalID] == hash {
		return "skipped_unchanged", nil
	}
	hashes[doc.ExternalID] = hash
	source := job.kind
	if doc.Source != "" {
		source = doc.Source
	} else if isGitHub(source) {
		source = "github"
	}
	_, err := tx.Exec(ctx, `
        WITH changed AS (
            INSERT INTO documents(id,workspace_id,connection_id,source,external_id,title,body,url,author,
                                  updated_at,content_hash,visibility,principals)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
            ON CONFLICT(connection_id,external_id) DO UPDATE SET
                title=excluded.title, body=excluded.body, url=excluded.url, author=excluded.author,
                updated_at=excluded.updated_at, content_hash=excluded.content_hash, visibility=excluded.visibility,
                principals=excluded.principals, deleted_at=NULL, indexed_hash=NULL
            RETURNING id
        )
        INSERT INTO outbox(kind,doc_id,payload) SELECT 'upsert', id, $14 FROM changed`,
		id, job.workspace, job.id, source, doc.ExternalID, doc.Title, doc.Body, doc.URL, doc.Author, doc.UpdatedAt,
		hash, doc.Visibility, doc.Principals, upsertPayload())
	return "upserted", err
}

func (e *engine) commitPage(ctx context.Context, job lease, changes page, next Cursor) error {
	counts := make(map[string]int)
	err := pgx.BeginFunc(ctx, e.db, func(tx pgx.Tx) error {
		if err := job.lock(ctx, tx); err != nil {
			return err
		}
		if next.slack != nil {
			if err := next.slack.prepare(ctx, tx, job, &changes); err != nil {
				return err
			}
		}
		if next.google != nil {
			if err := next.google.prepare(ctx, tx, job, changes); err != nil {
				return err
			}
			job.cursor.SkippedUnsupported += next.google.skipped
			if next.google.skipped > 0 {
				counts["skipped_unsupported"] = int(next.google.skipped)
			}
		}
		if next.github != nil {
			if err := next.github.prepare(ctx, tx, job, &changes); err != nil {
				return err
			}
		}
		if next.sweep != nil {
			if err := next.sweep.prepare(ctx, tx, job); err != nil {
				return err
			}
		}
		hashes, err := liveHashes(ctx, tx, job.id, changes)
		if err != nil {
			return err
		}
		for _, item := range changes {
			operation, err := job.apply(ctx, tx, item, hashes)
			if err != nil {
				return err
			}
			if operation != "" {
				counts[operation]++
			}
		}
		_, err = tx.Exec(ctx, `
            UPDATE sync_state SET cursor=$3, docs_seen=docs_seen+$4, last_ok_at=clock_timestamp(),
                lease_owner=NULL, lease_expires_at=NULL,
                next_run_at=CASE WHEN $8 THEN clock_timestamp()
                                 WHEN lane='incremental' AND next_run_at<>$5 THEN next_run_at
                                 WHEN lane='incremental' THEN clock_timestamp()+$6::interval
                                 WHEN $7 THEN NULL ELSE clock_timestamp() END
            WHERE connection_id=$1 AND lane=$2`,
			job.id, job.lane, checkpoint{Position: next.Position, SkippedUnsupported: job.cursor.SkippedUnsupported},
			len(changes), job.due, syncInterval(job.kind), next.Done, next.More)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE connections SET last_error=NULL WHERE id=$1 AND last_error IS NOT NULL`, job.id)
		return err
	})
	if err == nil {
		for operation, count := range counts {
			documents.WithLabelValues(job.kind, operation).Add(float64(count))
		}
	}
	return err
}

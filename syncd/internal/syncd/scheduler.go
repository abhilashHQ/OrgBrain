package syncd

import (
	"context"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
)

type engine struct {
	publicURL  string
	shutdown   <-chan struct{}
	pollers    sync.WaitGroup
	db         *pgxpool.Pool
	redis      *redis.Client
	cipher     cipher.AEAD
	connectors map[string]Connector
	maxLag     int64
}

// A failed request updates only the retry count, never the connector position.
type checkpoint struct {
	Position           json.RawMessage `json:"position,omitempty"`
	Attempt            int             `json:"attempt,omitempty"`
	SkippedUnsupported int64           `json:"skipped_unsupported,omitempty"`
}

type lease struct {
	id, kind, workspace, lane, owner string
	account                          string
	user                             *string
	ciphertext                       []byte
	config                           json.RawMessage
	cursor                           checkpoint
	due                              time.Time
}

var errLeaseLost = errors.New("lease no longer held")

func (e *engine) claim(ctx context.Context) (lease, error) {
	lag, err := ingestLag(ctx, e.redis)
	if err == nil {
		lagGauge.Set(float64(lag))
	} else {
		slog.Warn("ingest lag unavailable, deferring backfill")
	}
	allowBackfill := err == nil && lag <= e.maxLag
	job := lease{owner: rand.Text()}
	var takeover bool
	err = e.db.QueryRow(ctx, `
        WITH candidate AS (
            SELECT s.connection_id, s.lane, s.lease_expires_at IS NOT NULL AS takeover,
                   c.kind, c.workspace_id, c.owner_user_id, c.creds_ciphertext, c.account_label, c.config
            FROM sync_state s JOIN connections c ON c.id = s.connection_id
            WHERE s.next_run_at <= now() AND (s.lease_expires_at IS NULL OR s.lease_expires_at < now())
              AND c.status = 'active' AND ($1 OR s.lane = 'incremental')
              -- A stale backfill must never restore a concurrent removal or ACL change.
              AND (c.kind NOT IN ('gmail','google_drive','github','github_pat','notion','linear','atlassian') OR NOT EXISTS (
                  SELECT 1 FROM sync_state other WHERE other.connection_id=c.id
                  AND other.lane<>s.lane AND other.lease_expires_at>=now()))
            ORDER BY (s.lane = 'incremental') DESC, s.next_run_at
            FOR UPDATE SKIP LOCKED LIMIT 1
        )
        UPDATE sync_state s SET lease_owner = $2, lease_expires_at = now() + interval '2 minutes'
        FROM candidate c WHERE s.connection_id = c.connection_id AND s.lane = c.lane
        RETURNING s.connection_id, s.lane, s.cursor, s.next_run_at, c.kind, c.workspace_id,
                  c.owner_user_id, c.creds_ciphertext, c.account_label, c.config, c.takeover`, allowBackfill, job.owner).
		Scan(&job.id, &job.lane, &job.cursor, &job.due, &job.kind, &job.workspace, &job.user, &job.ciphertext, &job.account, &job.config, &takeover)
	if err == nil && takeover {
		takeovers.Inc()
	}
	return job, err
}

func (e *engine) renew(ctx context.Context, job lease) error {
	result, err := e.db.Exec(ctx, `
        UPDATE sync_state SET lease_expires_at = now() + interval '2 minutes'
        WHERE connection_id = $1 AND lane = $2 AND lease_owner = $3 AND lease_expires_at > clock_timestamp()`,
		job.id, job.lane, job.owner)
	if err == nil && result.RowsAffected() == 0 {
		return errLeaseLost
	}
	return err
}

func (e *engine) fetch(ctx context.Context, job lease, changes *page) (Cursor, error) {
	connector := e.connectors[job.kind]
	if connector == nil {
		return Cursor{}, errors.New("connector unavailable")
	}
	creds, err := e.pageCredentials(ctx, job, connector)
	if err != nil {
		return Cursor{}, err
	}

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		ticker := time.NewTicker(40 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if e.renew(ctx, job) != nil {
					cancel()
					return
				}
			}
		}
	}()
	cursor := Cursor{ConnectionID: job.id, Lane: job.lane, Position: job.cursor.Position, Config: job.config}
	if isGitHub(job.kind) {
		cursor.github = &githubPage{}
		if err := json.Unmarshal(job.config, &cursor.github.config); err != nil {
			return Cursor{}, err
		}
		if job.lane == backfill {
			// GitHub lanes are mutually exclusive. Both use the same tree snapshot.
			err := e.db.QueryRow(ctx, `SELECT cursor->'position'->'repos' FROM sync_state
				WHERE connection_id=$1 AND lane='incremental'`, job.id).Scan(&cursor.github.repos)
			if err != nil {
				return Cursor{}, err
			}
		}
	}
	if (job.kind == "notion" || job.kind == "linear" || job.kind == "atlassian") && job.lane == backfill {
		cursor.missing = e.missingDocs(job)
		if job.kind == "notion" {
			cursor.stored = e.storedTimes(job)
		}
	}
	if isGoogle(job.kind) {
		cursor.account, cursor.personal = job.account, job.user != nil
		cursor.refresh = func(ctx context.Context) (json.RawMessage, error) {
			return e.pageCredentials(ctx, job, connector)
		}
	}
	next, err := connector.Sync(ctx, creds, cursor, changes)
	if ctx.Err() != nil {
		return Cursor{}, errLeaseLost
	}
	return next, err
}

// Serialize the two lanes' writes with disconnect and pause. A stale worker
// must not publish even if the new holder has already released its lease.
func (job lease) lock(ctx context.Context, tx pgx.Tx) error {
	var id string
	err := tx.QueryRow(ctx, `SELECT id FROM connections WHERE id=$1 AND status='active' FOR UPDATE`, job.id).Scan(&id)
	if err == nil {
		err = tx.QueryRow(ctx, `
            SELECT connection_id FROM sync_state WHERE connection_id=$1 AND lane=$2
              AND lease_owner=$3 AND lease_expires_at>clock_timestamp() FOR UPDATE`,
			job.id, job.lane, job.owner).Scan(&id)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return errLeaseLost
	}
	return err
}

func (e *engine) fail(ctx context.Context, job lease, cause error) error {
	var vendor *VendorError
	if errors.As(cause, &vendor) && vendor.Status == 429 {
		throttled.WithLabelValues(job.kind).Inc()
	}
	return pgx.BeginFunc(ctx, e.db, func(tx pgx.Tx) error {
		if err := job.lock(ctx, tx); err != nil {
			return err
		}
		if errors.Is(cause, ErrAuth) || (vendor != nil && vendor.Status == 401) {
			if _, err := tx.Exec(ctx, `UPDATE connections SET status='needs_auth', last_error=$2 WHERE id=$1`,
				job.id, ErrAuth.Error()); err != nil {
				return err
			}
			return clearLeases(ctx, tx, job.id)
		}
		delay := retryDelay(cause, job.cursor.Attempt)
		job.cursor.Attempt++
		if _, err := tx.Exec(ctx, `UPDATE connections SET last_error='sync request failed' WHERE id=$1`, job.id); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `
            UPDATE sync_state SET lease_owner=NULL, lease_expires_at=NULL, cursor=$3,
                next_run_at=clock_timestamp()+$4::interval
            WHERE connection_id=$1 AND lane=$2`, job.id, job.lane, job.cursor, delay)
		return err
	})
}

func clearLeases(ctx context.Context, tx pgx.Tx, id string) error {
	_, err := tx.Exec(ctx, `UPDATE sync_state SET lease_owner=NULL, lease_expires_at=NULL WHERE connection_id=$1`, id)
	return err
}

func (e *engine) runPage(ctx context.Context, job lease) error {
	ctx, span := tracer.Start(ctx, "sync.page")
	defer span.End()
	span.SetAttributes(attribute.String("connection.id", job.id), attribute.String("kind", job.kind), attribute.String("lane", job.lane))
	runs.WithLabelValues(job.kind, job.lane).Inc()
	var changes page
	next, err := e.fetch(ctx, job, &changes)
	if err == nil {
		err = e.commitPage(ctx, job, changes, next)
	} else if !errors.Is(err, errLeaseLost) {
		if failure := e.fail(ctx, job, err); failure != nil {
			err = failure
		}
	}
	if err != nil {
		failures.WithLabelValues(job.kind, job.lane).Inc()
		span.SetStatus(codes.Error, "sync page failed")
	}
	return err
}

func (e *engine) worker(ctx context.Context) {
	for ctx.Err() == nil {
		job, err := e.claim(ctx)
		if err == nil {
			if err = e.runPage(ctx, job); err != nil {
				slog.Warn("sync page failed", "connection", job.id, "lane", job.lane, "lease_lost", errors.Is(err, errLeaseLost), "err", err)
			}
			continue
		}
		if !errors.Is(err, pgx.ErrNoRows) && ctx.Err() == nil {
			slog.Warn("could not claim sync lane")
		}
		select {
		case <-ctx.Done():
		case <-time.After(time.Second):
		}
	}
}

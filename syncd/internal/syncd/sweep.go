package syncd

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// Notion and Linear rerun the backfill weekly as a full listing. When it finishes, any stored doc it did not
// return is gone at the vendor (deleted, or unshared from the integration).
type sweepPage struct {
	done    bool
	started time.Time
	seen    []string
}

func (data *sweepPage) prepare(ctx context.Context, tx pgx.Tx, job lease, changes *page) error {
	if data.done {
		// Docs written by the other lane since the listing started carry a newer updated_at.
		rows, err := tx.Query(ctx, `SELECT external_id FROM documents WHERE connection_id=$1 AND deleted_at IS NULL
    AND updated_at<$2 AND external_id<>ALL($3::text[])`, job.id, data.started, data.seen)
		if err != nil {
			return err
		}
		if err := deleteGitHubRows(rows, changes); err != nil {
			return err
		}
	}
	if job.lane == incremental {
		_, err := tx.Exec(ctx, `UPDATE sync_state SET next_run_at=now(),cursor='{}' WHERE connection_id=$1
    AND lane='backfill' AND next_run_at IS NULL AND last_ok_at<now()-interval '7 days'`, job.id)
		return err
	}
	return nil
}

func (e *engine) storedTimes(job lease) func(context.Context, []string) (map[string]time.Time, error) {
	return func(ctx context.Context, ids []string) (map[string]time.Time, error) {
		rows, err := e.db.Query(ctx, `SELECT external_id,updated_at FROM documents WHERE connection_id=$1
    AND deleted_at IS NULL AND external_id=ANY($2::text[])`, job.id, ids)
		if err != nil {
			return nil, err
		}
		stored := make(map[string]time.Time, len(ids))
		var id string
		var at time.Time
		_, err = pgx.ForEachRow(rows, []any{&id, &at}, func() error {
			stored[id] = at
			return nil
		})
		return stored, err
	}
}

package syncd

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// Notion, Linear and Atlassian rerun the backfill weekly as a full listing. A listing is not a complete inventory, so a stored
// doc it missed is deleted only once the vendor confirms the item itself is gone.
type sweepPage struct{}

func (data *sweepPage) prepare(ctx context.Context, tx pgx.Tx, job lease) error {
	if job.lane != incremental {
		return nil
	}
	_, err := tx.Exec(ctx, `UPDATE sync_state SET next_run_at=now(),cursor='{}' WHERE connection_id=$1
    AND lane='backfill' AND next_run_at IS NULL AND last_ok_at<now()-interval '7 days'`, job.id)
	return err
}

// rejected reports a vendor refusal that a retry will not change.
func rejected(err error) bool {
	var vendor *VendorError
	return errors.As(err, &vendor) && vendor.Status >= 400 && vendor.Status < 500 && vendor.Status != 429
}

const verifyBatch = 25

// verifyMissing checks the next batch of ids. A rejected lookup is noted in sync_errors and the doc kept; rate
// limits, outages and revoked credentials fail the page so the batch is checked again.
func verifyMissing(ctx context.Context, pending *[]string, emit Emitter, gone func(context.Context, string) (bool, error)) error {
	batch := (*pending)[:min(verifyBatch, len(*pending))]
	for _, id := range batch {
		removed, err := gone(ctx, id)
		switch {
		case err == nil && removed:
			err = emit.Delete(id)
		case err == nil:
		case rejected(err):
			err = emit.Upsert(RawDoc{ExternalID: id, Err: err})
		}
		if err != nil {
			return err
		}
	}
	*pending = (*pending)[len(batch):]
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

// Docs written by the other lane since the listing started carry a newer updated_at and need no check.
func (e *engine) missingDocs(job lease) func(context.Context, time.Time, []string) ([]string, error) {
	return func(ctx context.Context, started time.Time, seen []string) ([]string, error) {
		rows, err := e.db.Query(ctx, `SELECT external_id FROM documents WHERE connection_id=$1 AND deleted_at IS NULL
    AND updated_at<$2 AND external_id<>ALL($3::text[]) ORDER BY external_id`, job.id, started, seen)
		if err != nil {
			return nil, err
		}
		return pgx.CollectRows(rows, pgx.RowTo[string])
	}
}

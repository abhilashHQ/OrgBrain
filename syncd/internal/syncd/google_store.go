package syncd

import (
	"context"
	"slices"

	"github.com/jackc/pgx/v5"
)

type googlePage struct {
	restart bool
	skipped int64
	emails  map[string][]string
}

func (data *googlePage) prepare(ctx context.Context, tx pgx.Tx, job lease, changes page) error {
	if data.restart {
		_, err := tx.Exec(ctx, `UPDATE sync_state SET cursor='{}', next_run_at=now(), lease_owner=NULL, lease_expires_at=NULL
   WHERE connection_id=$1 AND lane='backfill'`, job.id)
		return err
	}
	if len(data.emails) == 0 {
		return nil
	}
	var addresses []string
	for _, emails := range data.emails {
		addresses = append(addresses, emails...)
	}
	users := make(map[string]string)
	if len(addresses) > 0 {
		rows, err := tx.Query(ctx, `SELECT lower(email),id FROM users WHERE lower(email)=ANY($1)`, addresses)
		if err != nil {
			return err
		}
		var email, id string
		_, err = pgx.ForEachRow(rows, []any{&email, &id}, func() error {
			users[email] = id
			return nil
		})
		if err != nil {
			return err
		}
	}
	data.resolve(changes, users, job.user)
	return nil
}

func (data *googlePage) resolve(changes page, users map[string]string, owner *string) {
	for i := range changes {
		doc := &changes[i].doc
		if doc.Visibility != "acl" {
			continue
		}
		if owner != nil {
			doc.Principals = append(doc.Principals, "user:"+*owner)
		}
		for _, email := range data.emails[doc.ExternalID] {
			if id := users[email]; id != "" {
				doc.Principals = append(doc.Principals, "user:"+id)
			}
		}
		slices.Sort(doc.Principals)
		doc.Principals = slices.Compact(doc.Principals)
		if len(doc.Principals) == 0 {
			// Revoke an earlier grant even if this file now has no mapped readers.
			changes[i].deleted = true
		} else if owner != nil && len(doc.Principals) == 1 {
			doc.Visibility = "owner"
		}
	}
}

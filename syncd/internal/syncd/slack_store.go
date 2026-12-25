package syncd

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// Keep directory updates, ACL decisions and removals under the same connection
// lock and transaction as the documents and their checkpoint.
type slackPage struct {
	emails        map[string]string
	active        []string
	channel       slackChannel
	members       []string
	lost          bool
	lower, before int64
	seen          []string
}

func (data *slackPage) prepare(ctx context.Context, tx pgx.Tx, job lease, changes *page) error {
	if len(data.emails) > 0 {
		_, err := tx.Exec(ctx, `
            INSERT INTO identities(provider,external_id,email,user_id)
            SELECT 'slack', member.key, lower(member.value), u.id
            FROM jsonb_each_text($1::jsonb) member
            LEFT JOIN users u ON u.email=lower(member.value)
            ORDER BY member.key
            ON CONFLICT(provider,external_id) DO UPDATE SET email=excluded.email,user_id=excluded.user_id
            WHERE (identities.email,identities.user_id) IS DISTINCT FROM (excluded.email,excluded.user_id)`, data.emails)
		if err != nil {
			return err
		}
	}
	channel := data.channel.ID
	principals := []string{"ws:" + job.workspace}
	if data.channel.Private && !data.lost {
		rows, err := tx.Query(ctx, `
            SELECT DISTINCT 'user:' || user_id FROM identities
            WHERE provider='slack' AND external_id=ANY($1) AND user_id IS NOT NULL ORDER BY 1`, data.members)
		if err != nil {
			return err
		}
		principals, err = pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
	}
	if channel != "" && !data.lost {
		if len(principals) == 0 {
			_, err := tx.Exec(ctx, `
                INSERT INTO sync_errors(connection_id,external_id,message) VALUES ($1,$2,'no mapped members')
                ON CONFLICT(connection_id,external_id) DO UPDATE SET message=excluded.message,updated_at=now()`, job.id, channel)
			if err != nil {
				return err
			}
		} else {
			_, err := tx.Exec(ctx, `DELETE FROM sync_errors WHERE connection_id=$1 AND external_id=$2 AND message='no mapped members'`, job.id, channel)
			if err != nil {
				return err
			}
		}
	}
	removed := data.lost || len(principals) == 0
	if removed {
		// The bot can lose access between history and a replies call.
		*changes = nil
	} else if data.channel.Private {
		// Lets the bot answer in this channel from its own threads without borrowing a member's access.
		principals = append(principals, "slack:"+channel)
		for i := range *changes {
			(*changes)[i].doc.Principals = principals
		}
	}
	if data.active != nil || removed {
		rows, err := tx.Query(ctx, `
            SELECT external_id FROM documents WHERE connection_id=$1 AND deleted_at IS NULL
              AND (($2::text[] IS NOT NULL AND NOT (split_part(external_id,':',1)=ANY($2)))
                   OR ($3 AND split_part(external_id,':',1)=$4))`, job.id, data.active, removed, channel)
		if err != nil {
			return err
		}
		if err := deleteSlackRows(rows, changes); err != nil {
			return err
		}
	}
	if channel == "" || removed {
		return nil
	}
	if data.lower < data.before {
		rows, err := tx.Query(ctx, `
            SELECT external_id FROM documents WHERE connection_id=$1 AND deleted_at IS NULL
              AND external_id >= $2 AND external_id < $3 AND NOT (external_id=ANY($4::text[]))`,
			job.id, channel+":"+slackTimestamp(data.lower), channel+":"+slackTimestamp(data.before), append([]string{}, data.seen...))
		if err != nil {
			return err
		}
		if err := deleteSlackRows(rows, changes); err != nil {
			return err
		}
	}
	if job.lane != incremental {
		return nil
	}
	// Membership and public/private transitions also affect older threads
	// outside the history overlap. Reuse the normal hash and outbox path.
	visibility := "workspace"
	if data.channel.Private {
		visibility = "acl"
	}
	rows, err := tx.Query(ctx, `
        SELECT external_id,title,body,coalesce(url,''),coalesce(author,''),updated_at
        FROM documents WHERE connection_id=$1 AND deleted_at IS NULL AND split_part(external_id,':',1)=$2
          AND (visibility<>$3 OR principals<>$4)`, job.id, channel, visibility, principals)
	if err != nil {
		return err
	}
	defer rows.Close()
	pending := make(map[string]bool, len(*changes))
	for _, item := range *changes {
		pending[item.doc.ExternalID] = true
	}
	for rows.Next() {
		doc := RawDoc{Visibility: visibility, Principals: principals}
		if err := rows.Scan(&doc.ExternalID, &doc.Title, &doc.Body, &doc.URL, &doc.Author, &doc.UpdatedAt); err != nil {
			return err
		}
		if !pending[doc.ExternalID] {
			changes.Upsert(doc)
		}
	}
	return rows.Err()
}

func deleteSlackRows(rows pgx.Rows, changes *page) error {
	defer rows.Close()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		changes.Delete(id)
	}
	return rows.Err()
}

package syncd

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type slackTestRows struct {
	pgx.Rows
	values []string
}

func (rows *slackTestRows) Next() bool { return len(rows.values) != 0 }
func (rows *slackTestRows) Close()     {}
func (rows *slackTestRows) Err() error { return nil }
func (rows *slackTestRows) Scan(dest ...any) error {
	*dest[0].(*string) = rows.values[0]
	rows.values = rows.values[1:]
	return nil
}

type slackTestTx struct {
	pgx.Tx
	principals, missing, left []string
	skipped                   string
}

func (tx *slackTestTx) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	if strings.Contains(sql, "INSERT INTO sync_errors") && strings.Contains(sql, "no mapped members") {
		tx.skipped = args[1].(string)
	}
	return pgconn.CommandTag{}, nil
}

func (tx *slackTestTx) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	rows := &slackTestRows{}
	switch {
	case strings.Contains(sql, "FROM identities"):
		rows.values = tx.principals
	case strings.Contains(sql, "external_id >="):
		rows.values = tx.missing
	case strings.Contains(sql, "split_part") && strings.Contains(sql, "ANY"):
		rows.values = tx.left
	case strings.Contains(sql, "principals<>"):
	default:
		return nil, fmt.Errorf("unexpected query: %s", sql)
	}
	return rows, nil
}

func TestSlackPrivateMembers(t *testing.T) {
	channel := slackChannel{ID: "C2", Private: true}
	data := slackPage{channel: channel, members: []string{"U1", "U2"}}
	job := lease{id: "one", lane: backfill}
	raw := change{doc: RawDoc{ExternalID: "C2:1", Visibility: "acl"}}
	changes := page{raw}
	tx := &slackTestTx{principals: []string{"user:alice", "user:bob"}}
	if err := data.prepare(t.Context(), tx, job, &changes); err != nil || len(changes) != 1 ||
		!slices.Equal(changes[0].doc.Principals, []string{"user:alice", "user:bob", "slack:C2"}) || !job.prepare(&changes[0].doc) {
		t.Fatal(changes, err)
	}
	tx = &slackTestTx{left: []string{"C2:old"}}
	changes = page{raw}
	if err := data.prepare(t.Context(), tx, job, &changes); err != nil || tx.skipped != "C2" ||
		len(changes) != 1 || !changes[0].deleted || changes[0].doc.ExternalID != "C2:old" {
		t.Fatal(changes, tx.skipped, err)
	}
}

func TestSlackWeeklyReconcile(t *testing.T) {
	now := time.Now().UnixMicro()
	recent := slackTimestamp(now - 2*slackDay)
	connector := testSlack(t, func(method string, r *http.Request) string {
		if method != "conversations.history" {
			return ""
		}
		oldest := slackMicros(r.FormValue("oldest"))
		if oldest > now-89*slackDay {
			return `{"messages":[]}`
		}
		if r.FormValue("cursor") == "" {
			return fmt.Sprintf(`{"messages":[{"ts":"%s","user":"U1","reply_count":5}],"response_metadata":{"next_cursor":"more"}}`, recent)
		}
		return `{"messages":[]}`
	})
	position, _ := json.Marshal(slackState{LastReconcile: now - 8*slackDay, Newest: map[string]int64{"C1": now}})
	changes, next := slackFetch(t, connector, Cursor{Lane: incremental, Position: position})
	if !next.More || len(changes) != 0 || next.slack.lower != slackMicros(recent) ||
		!slices.Equal(next.slack.seen, []string{"C1:" + recent}) || !slices.Equal(next.slack.active, []string{"C1"}) {
		t.Fatal(changes, next.slack)
	}
	job := lease{id: "one", lane: incremental}
	tx := &slackTestTx{left: []string{"LEFT:1"}, missing: []string{"C1:gone"}}
	if err := next.slack.prepare(t.Context(), tx, job, &changes); err != nil || len(changes) != 2 ||
		!changes[0].deleted || changes[0].doc.ExternalID != "LEFT:1" || !changes[1].deleted || changes[1].doc.ExternalID != "C1:gone" {
		t.Fatal(changes, err)
	}
	_, next = slackFetch(t, connector, next)
	if next.More || next.slack.before != slackMicros(recent) || next.slack.lower < now-90*slackDay || next.slack.lower > now-89*slackDay {
		t.Fatal(next.slack)
	}
	_, next = slackFetch(t, connector, next)
	if next.More || next.slack.before != 0 {
		t.Fatal("repeated the weekly sweep")
	}
}

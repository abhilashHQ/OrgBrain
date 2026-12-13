package syncd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

var slackCreds = json.RawMessage(`{"bot_token":"xoxb-test"}`)

func testSlack(t *testing.T, respond func(string, *http.Request) string) slackConnector {
	t.Helper()
	client, clock := redisForTest(t)
	var calls atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		clock.SetTime(time.Unix(1700000000+calls.Add(2), 0))
		if r.Header.Get("Authorization") != "Bearer xoxb-test" || r.Method != "POST" {
			t.Error("missing bot authorization")
		}
		method := strings.TrimPrefix(r.URL.Path, "/")
		if method != "auth.test" && method != "conversations.info" && r.FormValue("limit") != "200" {
			t.Error("unexpected page size")
		}
		reply := respond(method, r)
		if reply == "429" {
			w.Header().Set("Retry-After", "17")
			w.WriteHeader(429)
			return
		}
		if reply == "" {
			switch method {
			case "auth.test":
				reply = `{"team_id":"T1","team":"Redwood","user":"brain","url":"https://redwood.slack.com/"}`
			case "users.list":
				reply = `{"members":[{"id":"U1","profile":{"display_name":"Jia","email":"JIA@example.org"}}]}`
			case "conversations.list":
				reply = `{"channels":[{"id":"C1","name":"eng","is_member":true}]}`
			default:
				t.Errorf("unexpected method %s", method)
				return
			}
		}
		if strings.Contains(reply, `"error":`) {
			fmt.Fprint(w, reply)
		} else {
			fmt.Fprintf(w, `{"ok":true,%s`, reply[1:])
		}
	}))
	t.Cleanup(server.Close)
	return slackConnector{baseURL: server.URL + "/", limiter: limiter{redis: client, kind: "slack"}}
}

func slackFetch(t *testing.T, connector slackConnector, cursor Cursor) (page, Cursor) {
	t.Helper()
	var changes page
	next, err := connector.Sync(t.Context(), slackCreds, cursor, &changes)
	if err != nil {
		t.Fatal(err)
	}
	return changes, next
}

func TestSlackAuthAndRateLimit(t *testing.T) {
	connector := testSlack(t, func(string, *http.Request) string { return "" })
	info := (&engine{}).describe(connector)
	if !info.Configured || info.Auth != Token || !slices.Equal(info.Scopes, []string{"workspace"}) ||
		len(info.Fields) != 1 || !info.Fields[0].Secret || info.Fields[0].Name != "bot_token" {
		t.Fatal(info)
	}
	account, err := connector.Validate(t.Context(), slackCreds)
	if err != nil || account.Label != "Redwood · brain" {
		t.Fatal(account, err)
	}
	if _, err := connector.Validate(t.Context(), json.RawMessage(`{"bot_token":"xapp-test"}`)); !errors.Is(err, ErrAuth) {
		t.Fatal(err)
	}
	for _, code := range []string{"invalid_auth", "account_inactive", "token_revoked"} {
		bad := testSlack(t, func(string, *http.Request) string { return `{"ok":false,"error":"` + code + `"}` })
		if _, err := bad.Sync(t.Context(), slackCreds, Cursor{Lane: incremental}, &page{}); !errors.Is(err, ErrAuth) {
			t.Fatal(code, err)
		}
	}
	limited := testSlack(t, func(string, *http.Request) string { return "429" })
	_, err = limited.Validate(t.Context(), slackCreds)
	if retryDelay(err, 1) != 17*time.Second {
		t.Fatal(err)
	}
	if syncInterval("slack") != 5*time.Minute || policies["slack"].rate != 50.0/60 {
		t.Fatal(policies["slack"])
	}
	for range 5 {
		if err := connector.limiter.Wait(t.Context(), "T1"); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Millisecond)
	defer cancel()
	api, _ := connector.client(slackCreds)
	api.teamID = "T1"
	if _, err := api.call(ctx, "auth.test", nil); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("expected a wait for the same team", err)
	}
	if err := connector.limiter.Wait(t.Context(), "T2"); err != nil {
		t.Fatal(err)
	}
}

func TestSlackBackfillResume(t *testing.T) {
	var directoryPages atomic.Int64
	connector := testSlack(t, func(method string, r *http.Request) string {
		cursor := r.FormValue("cursor")
		switch method {
		case "users.list":
			directoryPages.Add(1)
			if cursor == "" {
				return `{"members":[{"id":"U2","real_name":"Dev"}],"response_metadata":{"next_cursor":"users"}}`
			}
		case "conversations.list":
			if r.FormValue("types") != "public_channel,private_channel" || r.FormValue("exclude_archived") != "true" {
				t.Error("wrong channel filters")
			}
			if cursor == "" {
				return `{"channels":[{"id":"C0"},{"id":"CA","is_member":true,"is_archived":true},{"id":"C1","name":"eng","is_member":true}],"response_metadata":{"next_cursor":"private"}}`
			}
			return `{"channels":[{"id":"C2","name":"secret","is_member":true,"is_private":true}]}`
		case "conversations.members":
			if cursor == "" {
				return `{"members":["U2"],"response_metadata":{"next_cursor":"more"}}`
			}
			return `{"members":["U1"]}`
		case "conversations.history":
			if r.FormValue("oldest") != "" {
				t.Error("backfill unexpectedly truncated")
			}
			if r.FormValue("channel") == "C2" {
				return `{"messages":[{"ts":"1700000001.000001","user":"U1","text":"private"}]}`
			}
			if cursor == "next" {
				return `{"messages":[{"ts":"1700000000.000001","user":"U2","text":"older"}]}`
			}
			return `{"messages":[{"ts":"1700000001.000001","user":"U1","text":"Hi <@U2>\nnext","reply_count":4},
				{"ts":"1700000001.000002","user":"U1","bot_id":"B1"},{"ts":"1700000001.000003","user":"U1","subtype":"channel_join"},
				{"ts":"1700000002.000001","thread_ts":"1700000001.000001","user":"U2","subtype":"thread_broadcast"}],
				"response_metadata":{"next_cursor":"next"}}`
		case "conversations.replies":
			if r.FormValue("ts") != "1700000001.000001" {
				t.Error("wrong thread")
			}
			if cursor == "" {
				return `{"messages":[{"ts":"1700000001.000001","user":"U1"},{"ts":"1700000004.000001","user":"U2","text":"broadcast","subtype":"thread_broadcast"}],"response_metadata":{"next_cursor":"reply"}}`
			}
			return `{"messages":[{"ts":"1700000003.000001","user":"U1","text":"file","subtype":"file_share"},{"ts":"1700000002.000001","user":"U2","text":"<@U1> ok"},{"ts":"1700000005.000001","user":"U1","bot_id":"bot"}]}`
		}
		return ""
	})
	first, next := slackFetch(t, connector, Cursor{Lane: backfill})
	if next.Done || len(first) != 1 || next.slack.emails["U1"] != "JIA@example.org" || strings.Contains(string(next.Position), "example.org") {
		t.Fatal(first, next)
	}
	doc := first[0].doc
	if doc.ExternalID != "C1:1700000001.000001" || doc.Title != "#eng · Hi @Dev" || doc.Visibility != "workspace" ||
		doc.Body != "Jia: Hi @Dev next\nDev: @Jia ok\nJia: file\nDev: broadcast" || doc.URL != "https://redwood.slack.com/archives/C1/p1700000001000001" {
		t.Fatal(doc)
	}
	restarted := slackConnector{baseURL: connector.baseURL, limiter: connector.limiter}
	second, next := slackFetch(t, restarted, Cursor{Lane: backfill, Position: next.Position})
	if next.Done || len(second) != 1 || second[0].doc.Body != "Dev: older" {
		t.Fatal(second, next)
	}
	private, next := slackFetch(t, restarted, next)
	if !next.Done || len(private) != 1 || private[0].doc.Visibility != "acl" ||
		!slices.Equal(next.slack.members, []string{"U2", "U1"}) || directoryPages.Load() != 2 {
		t.Fatal(private, next)
	}
}

func TestSlackPausedBackfill(t *testing.T) {
	connector := testSlack(t, func(method string, r *http.Request) string {
		switch method {
		case "conversations.info":
			return `{"channel":{"id":"C1","name":"eng","is_member":true,"is_private":true}}`
		case "conversations.members":
			return `{"members":["U1"]}`
		case "conversations.history":
			if r.FormValue("cursor") == "expired" {
				return `{"ok":false,"error":"invalid_cursor"}`
			}
			if r.FormValue("latest") != "1700000001.000001" {
				t.Error("lost the last committed timestamp")
			}
			return `{"messages":[{"ts":"1700000000.000001","user":"U1","text":"older"}]}`
		}
		return ""
	})
	position, _ := json.Marshal(slackState{
		TeamID: "T1", Started: time.Now().Add(-time.Hour).UnixMicro(), Next: "expired",
		Remaining: []slackChannel{{ID: "C1", Member: true}}, Before: slackMicros("1700000001.000001"),
	})
	changes, next := slackFetch(t, connector, Cursor{Lane: backfill, Position: position})
	if !next.Done || len(changes) != 1 || changes[0].doc.Visibility != "acl" || !slices.Equal(next.slack.members, []string{"U1"}) {
		t.Fatal(changes, next.slack)
	}
}

func TestSlackIncrementalChanges(t *testing.T) {
	var poll atomic.Int64
	connector := testSlack(t, func(method string, r *http.Request) string {
		switch method {
		case "conversations.history":
			round := poll.Add(1)
			if round > 1 && r.FormValue("oldest") != "1699913600.123456" {
				t.Errorf("oldest=%s", r.FormValue("oldest"))
			}
			switch round {
			case 1:
				return `{"messages":[{"ts":"1700000000.123456","user":"U1","text":"old"}]}`
			case 2:
				return `{"messages":[{"ts":"1700000000.123456","user":"U1","text":"edited","edited":{"ts":"1700000001.000000"},"latest_reply":"1700000002.000000","reply_count":1}]}`
			case 3:
				return `{"messages":[{"ts":"1700000000.123456","subtype":"tombstone"}]}`
			default:
				return `{"messages":[{"ts":"1700000000.123456","user":"U1","reply_count":1}]}`
			}
		case "conversations.replies":
			if poll.Load() == 2 {
				return `{"messages":[{"ts":"1700000002.000000","user":"U1","text":"reply"}]}`
			}
			return `{"ok":false,"error":"thread_not_found"}`
		}
		return ""
	})
	first, next := slackFetch(t, connector, Cursor{Lane: incremental})
	if len(first) != 1 || next.More || first[0].doc.Body != "Jia: old" {
		t.Fatal(first, next)
	}
	edited, next := slackFetch(t, connector, next)
	if len(edited) != 1 || edited[0].doc.Body != "Jia: edited\nJia: reply" {
		t.Fatal(edited)
	}
	for range 2 {
		var deleted page
		deleted, next = slackFetch(t, connector, next)
		if len(deleted) != 1 || !deleted[0].deleted || deleted[0].doc.ExternalID != first[0].doc.ExternalID {
			t.Fatal(deleted)
		}
	}
}

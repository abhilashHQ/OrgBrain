//go:build integration

package syncd

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

func TestAtlassianSyncAndReconcile(t *testing.T) {
	f := connectFixture(t)
	var later, revoked, wiki atomic.Bool
	a := testAtlassian(t, func(w http.ResponseWriter, r *http.Request) {
		if revoked.Load() {
			w.Header().Set("X-Seraph-LoginReason", "AUTHENTICATED_FAILED")
			fmt.Fprint(w, `{"issues":[]}`)
			return
		}
		switch r.URL.Path {
		case "/rest/api/3/project/search":
			fmt.Fprint(w, `{}`)
		case "/wiki/api/v2/spaces":
			if !wiki.Load() {
				w.WriteHeader(404)
			}
			fmt.Fprint(w, `{}`)
		case "/wiki/api/v2/spaces/7":
			fmt.Fprint(w, `{"name":"Engineering"}`)
		case "/rest/api/3/search/jql":
			switch {
			case strings.HasPrefix(readJQL(t, r).JQL, "updated"):
				fmt.Fprint(w, `{"issues":[]}`)
			case later.Load():
				fmt.Fprintf(w, `{"issues":[%s]}`, jiraIssueJSON("ENG-1", ""))
			default:
				fmt.Fprintf(w, `{"issues":[%s,%s,%s,%s,{"key":"ENG-5","fields":{"summary":1}}]}`, jiraIssueJSON("ENG-1", ""),
					jiraIssueJSON("ENG-2", ""), jiraIssueJSON("ENG-3", ""), jiraIssueJSON("ENG-4", ""))
			}
		// Archived projects leave the listing although the issue is still there.
		case "/rest/api/3/issue/ENG-2":
			fmt.Fprint(w, `{"key":"ENG-2"}`)
		case "/rest/api/3/issue/ENG-3":
			fmt.Fprint(w, `{"key":"OPS-9"}`)
		case "/rest/api/3/issue/ENG-4":
			w.WriteHeader(404)
		case "/wiki/rest/api/content/search":
			fmt.Fprint(w, `{"results":[]}`)
		case "/wiki/api/v2/pages":
			fmt.Fprintf(w, `{"results":[%s]}`, confluenceJSON("1", "current", "<p>text</p>"))
		case "/wiki/api/v2/blogposts":
			fmt.Fprintf(w, `{"results":[%s]}`, confluenceJSON("2", "current", "<p>news</p>"))
		default:
			t.Error(r.URL)
			w.WriteHeader(500)
		}
	})
	f.connectors["atlassian"] = a
	// Pages here outpace the bucket.
	run := func(lane string) {
		t.Helper()
		a.limiter.redis.FlushAll(t.Context())
		f.runLane(t, lane)
	}
	fields := `{"site":"https://redwood.atlassian.net/","email":"ann@redwood.test","token":"secret"}`
	connectToken(t, &f, "atlassian", fields)
	f.check(t, `SELECT account_label='redwood.atlassian.net' AND config->>'account_id'='a1' AND config->>'time_zone'='America/New_York'
        AND config->'products'='["jira"]' FROM connections`)
	listed := request(f.api, "GET", "/connections?workspace_id=redwood", "", "token").Body.String()
	if !strings.Contains(listed, `"note":"jira enabled, confluence unavailable (status 404)"`) || strings.Contains(listed, "secret") {
		t.Fatal(listed)
	}
	run(incremental)
	run(backfill)
	f.idle(t)
	f.check(t, `SELECT count(*)=4 AND bool_and(source='jira' AND visibility='workspace' AND principals='{ws:redwood}') FROM documents`)
	f.check(t, `SELECT message='invalid or unavailable document' FROM sync_errors WHERE external_id='jira:ENG-5'`)

	// Reconnecting after Confluence was granted reads its history without waiting for the weekly relisting.
	wiki.Store(true)
	reconnect := func(fields string) int {
		return request(f.api, "POST", "/connections/"+f.id+"/reconnect", `{"workspace_id":"redwood","user_id":"alice","fields":`+fields+`}`, "token").Code
	}
	if code := reconnect(strings.Replace(fields, "redwood.atlassian", "other.atlassian", 1)); code != 404 {
		t.Fatal("reconnected to another site", code)
	}
	if code := reconnect(fields); code != 200 {
		t.Fatal(code)
	}
	run(incremental)
	run(incremental)
	for range 3 {
		run(backfill)
	}
	f.idle(t)
	f.check(t, `SELECT count(*)=2 FROM documents WHERE source='confluence' AND external_id IN ('confluence:1','confluence:2')`)
	if code := reconnect(fields); code != 200 {
		t.Fatal(code)
	}
	run(incremental)
	run(incremental)
	f.idle(t)

	later.Store(true)
	f.weekLater(t)
	run(incremental)
	run(incremental)
	for range 3 {
		run(backfill)
	}
	f.check(t, `SELECT count(*)=0 FROM documents WHERE deleted_at IS NOT NULL`)
	run(backfill)
	f.idle(t)
	f.check(t, `SELECT array_agg(external_id ORDER BY external_id)='{jira:ENG-3,jira:ENG-4}' FROM documents WHERE deleted_at IS NOT NULL`)

	revoked.Store(true)
	f.execute(t, `UPDATE sync_state SET next_run_at=now() WHERE lane='incremental'`)
	a.limiter.redis.FlushAll(t.Context())
	if err := f.runPage(t.Context(), f.claimLane(t, incremental)); err == nil {
		t.Fatal("accepted revoked token")
	}
	f.check(t, `SELECT status='needs_auth' FROM connections`)
	f.check(t, `SELECT count(*)=4 FROM documents WHERE deleted_at IS NULL`)
}

func TestAtlassianNotes(t *testing.T) {
	f := connectFixture(t)
	f.connectors["atlassian"] = testAtlassian(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/rest/api/3/search/jql" {
			fmt.Fprintf(w, `{"nextPageToken":"again","issues":[%s]}`, jiraIssueJSON("ENG-1", ""))
		} else {
			fmt.Fprint(w, `{}`)
		}
	})
	connectToken(t, &f, "atlassian", string(atlassianCreds))
	f.execute(t, `UPDATE sync_state SET next_run_at=NULL WHERE lane='incremental'`)
	f.runLane(t, backfill)
	f.runLane(t, backfill)
	f.check(t, `SELECT message LIKE 'Jira search stopped early:%' FROM sync_errors WHERE external_id='jira:search'`)
	// Jira finished and the malformed Confluence listing did not stop the lane.
	var position atlassianPosition
	var raw json.RawMessage
	f.runLane(t, backfill)
	if err := f.db.QueryRow(t.Context(), `SELECT cursor->'position' FROM sync_state WHERE lane='backfill'`).Scan(&raw); err != nil || json.Unmarshal(raw, &position) != nil || position.Step != "blogposts" {
		t.Fatal(string(raw), err)
	}
	f.check(t, `SELECT message='pages listing skipped: vendor request failed: status 400 (invalid Atlassian response)' FROM sync_errors WHERE external_id='confluence:pages'`)
}

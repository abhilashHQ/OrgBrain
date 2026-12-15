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

func connectToken(t *testing.T, f *fixture, kind, fields string) {
	t.Helper()
	response := request(f.api, "POST", "/connect", `{"workspace_id":"redwood","user_id":"alice","kind":"`+kind+`","scope":"workspace","fields":`+fields+`}`, "token")
	var result struct{ Connection connection }
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &result) != nil || result.Connection.ID == "" {
		t.Fatal(response.Body)
	}
	f.id = result.Connection.ID
}

// A weekly relisting reruns the backfill once the incremental lane sees it is a week old.
func (f fixture) weekLater(t *testing.T) {
	t.Helper()
	f.execute(t, `UPDATE sync_state SET last_ok_at=now()-interval '8 days' WHERE lane='backfill';
        UPDATE sync_state SET next_run_at=now() WHERE lane='incremental'`)
}

func TestNotionSyncAndReconcile(t *testing.T) {
	f := connectFixture(t)
	var shared atomic.Bool
	var blocks, status atomic.Int32
	shared.Store(true)
	f.connectors["notion"] = testNotion(t, func(w http.ResponseWriter, r *http.Request) {
		if status.Load() != 0 {
			w.WriteHeader(int(status.Load()))
			return
		}
		switch {
		case r.URL.Path == "/v1/users/me":
			fmt.Fprint(w, `{"object":"user","name":"orgbrain","bot":{"workspace_name":"Redwood"}}`)
		case r.URL.Path == "/v1/search" && readSearch(t, r).Filter["in_trash"] == true:
			fmt.Fprint(w, `{"results":[],"has_more":false}`)
		case r.URL.Path == "/v1/search":
			pages := notionPageJSON("a", "2026-01-02T00:00:00.000Z", "")
			if shared.Load() {
				pages += "," + notionPageJSON("b", "2026-01-01T00:00:00.000Z", "") + "," + notionPageJSON("c", "2026-01-01T00:00:00.000Z", "")
			}
			fmt.Fprintf(w, `{"results":[%s],"has_more":false}`, pages)
		// Search is not a complete inventory: c is still shared although the relisting left it out.
		case r.URL.Path == "/v1/pages/c":
			fmt.Fprint(w, notionPageJSON("c", "2026-01-01T00:00:00.000Z", ""))
		case r.URL.Path == "/v1/pages/b":
			w.WriteHeader(404)
			fmt.Fprint(w, `{"object":"error","status":404,"code":"object_not_found"}`)
		case strings.HasPrefix(r.URL.Path, "/v1/blocks/"):
			blocks.Add(1)
			fmt.Fprint(w, `{"results":[{"type":"paragraph","paragraph":{"rich_text":[{"plain_text":"text"}]}}],"has_more":false}`)
		default:
			t.Error(r.URL)
			w.WriteHeader(404)
		}
	})
	connectToken(t, &f, "notion", `{"token":"secret"}`)
	f.check(t, `SELECT account_label='Redwood' FROM connections`)
	f.runLane(t, incremental)
	f.runLane(t, incremental)
	f.check(t, `SELECT count(*)=0 FROM documents`)
	f.runLane(t, backfill)
	f.idle(t)
	f.check(t, `SELECT count(*)=3 AND bool_and(source='notion' AND visibility='workspace' AND principals='{ws:redwood}' AND body='text') FROM documents`)
	shared.Store(false)
	f.weekLater(t)
	f.runLane(t, incremental)
	f.runLane(t, incremental)
	f.runLane(t, backfill)
	f.check(t, `SELECT count(*)=0 FROM documents WHERE deleted_at IS NOT NULL`)
	f.runLane(t, backfill)
	f.idle(t)
	f.check(t, `SELECT deleted_at IS NOT NULL FROM documents WHERE external_id='b'`)
	f.check(t, `SELECT count(*)=2 FROM documents WHERE deleted_at IS NULL AND external_id IN ('a','c')`)
	if blocks.Load() != 3 {
		t.Fatalf("relisting reread unchanged pages: %d block calls", blocks.Load())
	}
	status.Store(401)
	f.execute(t, `UPDATE sync_state SET next_run_at=now() WHERE lane='incremental'`)
	if err := f.runPage(t.Context(), f.claimLane(t, incremental)); err == nil {
		t.Fatal("accepted revoked token")
	}
	f.check(t, `SELECT status='needs_auth' FROM connections`)
}

func TestLinearSyncAndReconcile(t *testing.T) {
	f := connectFixture(t)
	var removed atomic.Bool
	f.connectors["linear"] = testLinear(t, func(w http.ResponseWriter, r linearRequest) {
		switch {
		case strings.Contains(r.Query, "issue(id: $id) { id archivedAt trashed }"):
			fmt.Fprint(w, `{"data":null,"errors":[{"message":"Entity not found: Issue","extensions":{"code":"INPUT_ERROR"}}]}`)
		case strings.Contains(r.Query, "document(id: $id) { id archivedAt trashed }"):
			fmt.Fprint(w, `{"data":{"document":{"id":"d2","archivedAt":null,"trashed":false}}}`)
		case strings.Contains(r.Query, "viewer"):
			fmt.Fprint(w, `{"data":{"viewer":{"name":"Ann"},"organization":{"name":"Redwood","urlKey":"redwood"}}}`)
		case r.Variables["filter"] != nil:
			fmt.Fprint(w, `{"data":{"issues":{"nodes":[],"pageInfo":{}},"projects":{"nodes":[],"pageInfo":{}},"documents":{"nodes":[],"pageInfo":{}}}}`)
		case strings.Contains(r.Query, "issues("):
			nodes := `{"id":"i1","identifier":"ENG-1","title":"x","updatedAt":"2026-01-01T00:00:00Z","comments":{"nodes":[],"pageInfo":{}}}`
			if removed.Load() {
				nodes = ""
			}
			fmt.Fprintf(w, `{"data":{"issues":{"nodes":[%s],"pageInfo":{}}}}`, nodes)
		case strings.Contains(r.Query, "projects("):
			fmt.Fprint(w, `{"data":{"projects":{"nodes":[],"pageInfo":{}}}}`)
		default:
			nodes := `{"id":"d1","title":"RFC","content":"text","updatedAt":"2026-01-01T00:00:00Z"}`
			if !removed.Load() {
				nodes += `,{"id":"d2","title":"Notes","content":"text","updatedAt":"2026-01-01T00:00:00Z"}`
			}
			fmt.Fprintf(w, `{"data":{"documents":{"nodes":[%s],"pageInfo":{}}}}`, nodes)
		}
	})
	connectToken(t, &f, "linear", `{"api_key":"lin_api_secret"}`)
	for range 3 {
		f.runLane(t, incremental)
	}
	for range 3 {
		f.runLane(t, backfill)
	}
	f.idle(t)
	f.check(t, `SELECT count(*)=3 AND bool_and(source='linear' AND visibility='workspace') FROM documents WHERE deleted_at IS NULL`)
	removed.Store(true)
	f.weekLater(t)
	for range 3 {
		f.runLane(t, incremental)
	}
	for range 4 {
		f.runLane(t, backfill)
	}
	f.idle(t)
	f.check(t, `SELECT deleted_at IS NOT NULL FROM documents WHERE external_id='issue:i1'`)
	f.check(t, `SELECT count(*)=2 FROM documents WHERE deleted_at IS NULL AND external_id IN ('document:d1','document:d2')`)
}

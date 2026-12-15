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

func TestGitHubDeviceConnect(t *testing.T) {
	f := connectFixture(t)
	t.Setenv("SYNCD_GITHUB_CLIENT_ID", "client")
	g := testGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/login/device/code":
			if r.FormValue("client_id") != "client" || r.FormValue("scope") != "repo read:org" {
				t.Error("invalid device request")
			}
			fmt.Fprint(w, `{"device_code":"hidden","user_code":"CODE","verification_uri":"https://github.com/login/device","expires_in":30,"interval":1}`)
		case "/login/oauth/access_token":
			if r.FormValue("device_code") != "hidden" || r.FormValue("client_id") != "client" || r.FormValue("client_secret") != "" {
				t.Error("invalid token exchange")
			}
			fmt.Fprint(w, `{"access_token":"secret"}`)
		case "/user":
			fmt.Fprint(w, `{"login":"alice"}`)
		default:
			t.Error(r.URL)
			w.WriteHeader(404)
		}
	})
	g.pat = false
	f.connectors["github"] = g
	start := request(f.api, "POST", "/connect", `{"workspace_id":"redwood","user_id":"alice","kind":"github","scope":"workspace"}`, "token")
	var grant struct {
		FlowID string `json:"flow_id"`
	}
	if json.Unmarshal(start.Body.Bytes(), &grant) != nil || grant.FlowID == "" || strings.Contains(start.Body.String(), "hidden") {
		t.Fatal(start.Body)
	}
	f.pollers.Wait()
	result := request(f.api, "GET", "/connect/"+grant.FlowID, "", "token")
	var flow deviceFlow
	if json.Unmarshal(result.Body.Bytes(), &flow) != nil || flow.Status != "connected" || flow.Connection.AccountLabel != "alice" || strings.Contains(result.Body.String(), "secret") {
		t.Fatal(result.Body)
	}
	f.check(t, `SELECT kind='github' AND scope='workspace' FROM connections`)
}

func TestGitHubSelectionAndDeletes(t *testing.T) {
	f := connectFixture(t)
	var status atomic.Int32
	f.connectors["github_pat"] = testGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/user":
			fmt.Fprint(w, `{"login":"alice"}`)
		case "/user/repos":
			fmt.Fprint(w, `[{"full_name":"org/app"}]`)
		case "/user/orgs":
			fmt.Fprint(w, "[]")
		case "/repos/org/app":
			if status.Load() != 0 {
				w.WriteHeader(int(status.Load()))
				return
			}
			fmt.Fprint(w, "{}")
		case "/repos/org/app/issues":
			fmt.Fprint(w, `[{"number":7,"title":"test","body":"text","updated_at":"2026-01-01T00:00:00Z"}]`)
		case "/repos/org/app/issues/7/comments":
			fmt.Fprint(w, "[]")
		default:
			t.Error(r.URL)
			w.WriteHeader(404)
		}
	})
	create := request(f.api, "POST", "/connect", `{"workspace_id":"redwood","user_id":"alice","kind":"github_pat","scope":"workspace","fields":{"token":"secret"}}`, "token")
	var result struct{ Connection connection }
	if json.Unmarshal(create.Body.Bytes(), &result) != nil || result.Connection.ID == "" {
		t.Fatal(create.Body)
	}
	path := "/connections/" + result.Connection.ID
	options := request(f.api, "GET", path+"/options", "", "token")
	if options.Code != 200 || !strings.Contains(options.Body.String(), `"selected":[]`) || !strings.Contains(options.Body.String(), "org/app") {
		t.Fatal(options.Body)
	}
	f.runLane(t, incremental)
	f.runLane(t, backfill)
	f.check(t, `SELECT count(*)=0 FROM documents`)
	selectRepos := func(repos string) {
		response := request(f.api, "PUT", path+"/config", `{"repos":`+repos+`}`, "token")
		if response.Code != 200 {
			t.Fatal(response.Body)
		}
		f.runLane(t, incremental)
	}
	selectRepos(`["org/app"]`)
	f.runLane(t, incremental)
	f.check(t, `SELECT source='github' AND external_id='org/app#7' AND visibility='workspace' AND principals='{ws:redwood}' FROM documents`)
	stale := f.claimLane(t, backfill)
	selectRepos(`[]`)
	if err := f.runPage(t.Context(), stale); err == nil {
		t.Fatal("stale lease committed")
	}
	f.check(t, `SELECT deleted_at IS NOT NULL FROM documents`)
	selectRepos(`["org/app"]`)
	f.runLane(t, incremental)
	f.check(t, `SELECT deleted_at IS NULL FROM documents`)
	status.Store(404)
	f.runLane(t, backfill)
	f.check(t, `SELECT config->'repos'='[]'::jsonb FROM connections`)
	f.check(t, `SELECT deleted_at IS NOT NULL FROM documents`)
	f.check(t, `SELECT count(*)=1 FROM sync_errors WHERE external_id='org/app' AND message LIKE '%404%'`)
	status.Store(401)
	selectRepos(`["org/app"]`)
	if err := f.runPage(t.Context(), f.claimLane(t, incremental)); err == nil {
		t.Fatal("accepted revoked token")
	}
	f.check(t, `SELECT status='needs_auth' FROM connections`)
}

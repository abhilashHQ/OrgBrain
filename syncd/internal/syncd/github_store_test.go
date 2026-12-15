package syncd

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type githubTestTx struct {
	pgx.Tx
	note   string
	config githubConfig
}

func (tx *githubTestTx) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	if strings.Contains(sql, "INSERT INTO sync_errors") {
		tx.note = args[1].(string)
	}
	if strings.Contains(sql, "UPDATE connections SET config") {
		tx.config = args[1].(githubConfig)
	}
	return pgconn.CommandTag{}, nil
}

type githubTestRows struct{ slackTestRows }

func (*githubTestRows) CommandTag() pgconn.CommandTag { return pgconn.CommandTag{} }

func (tx *githubTestTx) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	if !strings.Contains(sql, "split_part") || !slices.Equal(args[1].([]string), []string{"org/kept"}) {
		return nil, fmt.Errorf("unexpected cleanup: %s %v", sql, args)
	}
	return &githubTestRows{slackTestRows{values: []string{"org/app#1", "org/app:docs/x.md", "org/app:discussion#3"}}}, nil
}

func TestGitHubCleanup(t *testing.T) {
	for _, missing := range []string{"org/app", ""} {
		tx := &githubTestTx{}
		data := githubPage{config: githubConfig{Repos: []string{"org/kept"}, Cleanup: missing == ""}, missing: missing}
		if missing != "" {
			data.config.Repos = append(data.config.Repos, missing)
		}
		var changes page
		if err := data.prepare(t.Context(), tx, lease{lane: incremental}, &changes); err != nil {
			t.Fatal(err)
		}
		if tx.note != missing || tx.config.Cleanup || !slices.Equal(tx.config.Repos, []string{"org/kept"}) || len(changes) != 3 {
			t.Fatal(tx, changes)
		}
		for _, item := range changes {
			if !item.deleted {
				t.Fatal(item)
			}
		}
	}
}

func TestGitHubDeviceGrant(t *testing.T) {
	t.Setenv("SYNCD_GITHUB_CLIENT_ID", "client")
	g := testGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/login/device/code":
			if r.FormValue("client_id") != "client" || r.FormValue("scope") != "repo read:org" {
				t.Error("wrong scopes")
			}
			fmt.Fprint(w, `{"device_code":"hidden","user_code":"CODE","verification_uri":"https://github.com/login/device","expires_in":10,"interval":1}`)
		case "/login/oauth/access_token":
			if r.FormValue("client_id") != "client" || r.FormValue("device_code") != "hidden" {
				t.Error("wrong grant")
			}
			fmt.Fprint(w, `{"error":"access_denied"}`)
		default:
			t.Error(r.URL)
			w.WriteHeader(404)
		}
	})
	g.pat = false
	e := engine{redis: g.limiter.redis, connectors: map[string]Connector{"github": g}}
	handler := e.handler("internal")
	start := request(handler, "POST", "/connect", `{"workspace_id":"ws","user_id":"alice","kind":"github","scope":"workspace"}`, "internal")
	var grant struct {
		FlowID   string `json:"flow_id"`
		UserCode string `json:"user_code"`
	}
	if json.Unmarshal(start.Body.Bytes(), &grant) != nil || grant.UserCode != "CODE" || strings.Contains(start.Body.String(), "hidden") {
		t.Fatal(start.Body)
	}
	e.pollers.Wait()
	flow := request(handler, "GET", "/connect/"+grant.FlowID, "", "internal")
	if !strings.Contains(flow.Body.String(), "access_denied") {
		t.Fatal(flow.Body)
	}
}

//go:build integration

package syncd

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sync/atomic"
	"testing"
	"time"
)

type googleTestOAuth struct{ googleConnector }

func (g googleTestOAuth) OAuthConfig(string) OAuthSpec {
	return OAuthSpec{AuthURL: g.baseURL + "authorize", TokenURL: g.baseURL + "token", ClientID: "client", ClientSecret: "secret"}
}

func TestGoogleMailboxIsolationAndRefresh(t *testing.T) {
	for _, failure := range []string{"invalid_grant", "401"} {
		t.Run(failure, func(t *testing.T) {
			f := connectFixture(t)
			var revoked atomic.Bool
			connector := testGoogle(t, "gmail", func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/profile":
					fmt.Fprint(w, `{"emailAddress":"alice@example.org","historyId":"1"}`)
				case "/token":
					if revoked.Load() {
						w.WriteHeader(400)
						fmt.Fprint(w, `{"error":"invalid_grant"}`)
						return
					}
					fmt.Fprint(w, `{"access_token":"fresh","expires_in":3600}`)
				case "/history":
					if revoked.Load() {
						w.WriteHeader(401)
						return
					}
					if r.FormValue("startHistoryId") != "1" || r.Header.Get("Authorization") != "Bearer fresh" {
						t.Error("incorrect history start or refresh")
					}
					fmt.Fprint(w, `{"historyId":"2"}`)
				case "/threads":
					fmt.Fprint(w, `{"threads":[{"id":"private"}]}`)
				case "/threads/private":
					fmt.Fprint(w, `{"messages":[{"payload":{"mimeType":"text/plain","body":{"data":"bWFpbA"}}}]}`)
				default:
					t.Error(r.URL)
				}
			})
			f.connectors["gmail"] = googleTestOAuth{connector}
			raw, _ := json.Marshal(OAuthCredentials{AccessToken: "access", RefreshToken: "refresh", Expiry: time.Now().Add(time.Minute)})
			result, err := f.finish(t.Context(), connectIntent{Kind: "gmail", Scope: "personal", WorkspaceID: "redwood", UserID: "alice"}, raw)
			if err != nil {
				t.Fatal(err)
			}
			f.id = result.ID
			job := f.claimLane(t, incremental)
			f.idle(t)
			if err := f.runPage(t.Context(), job); err != nil {
				t.Fatal(err)
			}
			var creds OAuthCredentials
			if json.Unmarshal(f.stored(t), &creds) != nil || creds.AccessToken != "fresh" || creds.RefreshToken != "refresh" {
				t.Fatal("refresh not persisted")
			}
			f.runLane(t, backfill)
			f.check(t, `SELECT array_agg(u.id)=ARRAY['alice']::varchar[] FROM users u JOIN documents d
    ON ('user:'||u.id)=ANY(d.principals) WHERE d.visibility='owner' AND d.external_id='private' AND d.deleted_at IS NULL`)
			revoked.Store(true)
			if failure == "invalid_grant" {
				if _, err := f.db.Exec(t.Context(), "UPDATE connections SET creds_ciphertext=$1", f.cipher.Seal(nil, nil, raw, []byte(f.id))); err != nil {
					t.Fatal(err)
				}
			}
			f.action(t, "POST", "/sync", 204)
			if err := f.runPage(t.Context(), f.claimLane(t, incremental)); !errors.Is(err, ErrAuth) {
				t.Fatal(err)
			}
			f.check(t, `SELECT status='needs_auth' FROM connections`)
		})
	}
}

func TestDriveStoredPermissions(t *testing.T) {
	f := connectFixture(t)
	f.execute(t, `ALTER TABLE users ADD COLUMN email varchar(320);
  UPDATE users SET email=id||'@example.org'`)
	var changed atomic.Bool
	f.connectors["google_drive"] = testGoogle(t, "google_drive", func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/about":
			fmt.Fprint(w, `{"user":{"emailAddress":"alice@example.org"}}`)
		case "/changes/startPageToken":
			fmt.Fprint(w, `{"startPageToken":"1"}`)
		case "/changes":
			if changed.Load() {
				fmt.Fprint(w, `{"changes":[{"fileId":"file"}],"newStartPageToken":"3"}`)
			} else {
				fmt.Fprint(w, `{"newStartPageToken":"2"}`)
			}
		case "/files":
			fmt.Fprint(w, `{"files":[{"id":"file","mimeType":"text/plain"},{"id":"skip","mimeType":"application/pdf"}]}`)
		case "/files/file":
			if r.FormValue("alt") == "media" {
				fmt.Fprint(w, "body")
			} else {
				fmt.Fprint(w, `{"id":"file","mimeType":"text/plain"}`)
			}
		case "/files/file/permissions":
			email := "ALICE@example.org"
			if changed.Load() {
				email = "bob@example.org"
			}
			fmt.Fprintf(w, `{"permissions":[{"type":"user","emailAddress":"%s"}]}`, email)
		default:
			t.Error(r.URL)
		}
	})
	result, err := f.finish(t.Context(), connectIntent{Kind: "google_drive", Scope: "workspace", WorkspaceID: "redwood", UserID: "alice"}, googleCreds)
	if err != nil {
		t.Fatal(err)
	}
	f.id = result.ID
	f.runLane(t, incremental)
	f.runLane(t, backfill)
	f.check(t, `SELECT principals=ARRAY['user:alice'] FROM documents WHERE external_id='file'`)
	changed.Store(true)
	f.action(t, "POST", "/sync", 204)
	f.runLane(t, incremental)
	f.check(t, `SELECT principals=ARRAY['user:bob'] FROM documents WHERE external_id='file'`)
	response := request(f.api, "GET", "/connections?workspace_id=redwood", "", "token")
	var accounts []connection
	if json.Unmarshal(response.Body.Bytes(), &accounts) != nil || len(accounts) != 1 || accounts[0].SkippedUnsupported != 1 {
		t.Fatal(response.Body.String())
	}
}

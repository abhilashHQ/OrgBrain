//go:build integration

package syncd

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/url"
	"strings"
	"testing"
	"time"
)

func connectFixture(t *testing.T) fixture {
	t.Helper()
	f := setup(t, `{}`)
	f.action(t, "DELETE", "", 204)
	f.execute(t, `
        ALTER TABLE users ADD COLUMN disabled_at timestamptz;
        INSERT INTO users(id) VALUES ('alice'), ('bob');
        CREATE TABLE memberships(workspace_id text, user_id text, role text);
        INSERT INTO memberships VALUES ('redwood','alice','admin'), ('redwood','bob','member')`)
	f.publicURL = "http://localhost:3000"
	server := f.registerFakes()
	t.Cleanup(server.Close)
	t.Cleanup(f.pollers.Wait)
	f.api = f.handler("token")
	return f
}

func (f fixture) authorize(t *testing.T, path, scope string) string {
	t.Helper()
	start := request(f.api, "POST", path, `{"workspace_id":"redwood","user_id":"alice","kind":"fake_oauth","scope":"`+scope+`"}`, "token")
	target := redirectURL(t, start)
	auth := request(f.api, "GET", strings.TrimPrefix(target.RequestURI(), "/api/connectors"), "", "token")
	callback := strings.TrimPrefix(auth.Header().Get("Location"), f.publicURL+"/api")
	if !strings.HasPrefix(callback, "/oauth/callback/") {
		t.Fatal(auth.Body)
	}
	return callback
}

func (f fixture) oauth(t *testing.T, path string) string {
	t.Helper()
	callback := f.authorize(t, path, "personal")
	result := request(f.api, "GET", callback, "", "token")
	id, ok := strings.CutPrefix(result.Header().Get("Location"), f.publicURL+"/connectors?connected=")
	if result.Code != 302 || !ok || id == "" {
		t.Fatal(result.Header())
	}
	replay := request(f.api, "GET", callback, "", "token")
	if !strings.HasSuffix(replay.Header().Get("Location"), "error=invalid_state") {
		t.Fatal("replayed OAuth state")
	}
	return id
}

func TestOAuthLoopbackAndRevokedMembership(t *testing.T) {
	f := connectFixture(t)
	loopback := f.connectors["fake_oauth"].(fakeVendor)
	loopback.auth = OAuthLoopback
	f.connectors[loopback.kind] = loopback
	callback := f.authorize(t, "/connect", "workspace")
	f.execute(t, `UPDATE memberships SET role='member' WHERE user_id='alice'`)
	result := request(f.api, "GET", callback, "", "token")
	if !strings.HasSuffix(result.Header().Get("Location"), "error=connect_failed") {
		t.Fatal("demoted admin connected a shared account")
	}
	f.check(t, `SELECT count(*)=0 FROM connections`)
	f.id = f.oauth(t, "/connect")
	callback = f.authorize(t, "/connections/"+f.id+"/reconnect", "personal")
	f.execute(t, `DELETE FROM memberships WHERE user_id='alice'`)
	result = request(f.api, "GET", callback, "", "token")
	if !strings.HasSuffix(result.Header().Get("Location"), "error=connect_failed") {
		t.Fatal("removed member reconnected")
	}
}

func (f fixture) stored(t *testing.T) []byte {
	t.Helper()
	var ciphertext []byte
	if err := f.db.QueryRow(t.Context(), "SELECT creds_ciphertext FROM connections WHERE id=$1", f.id).Scan(&ciphertext); err != nil {
		t.Fatal(err)
	}
	creds, err := f.cipher.Open(nil, nil, ciphertext, []byte(f.id))
	if err != nil || bytes.Contains(ciphertext, creds) {
		t.Fatal("invalid ciphertext")
	}
	return creds
}

func TestOAuthRefreshBeforeSyncAndReconnect(t *testing.T) {
	f := connectFixture(t)
	f.id = f.oauth(t, "/connect")
	f.check(t, `SELECT created_by='alice' AND owner_user_id='alice' AND scope='personal' FROM connections`)
	var creds OAuthCredentials
	if json.Unmarshal(f.stored(t), &creds) != nil || creds.RefreshToken != "demo-refresh" || creds.Expiry.IsZero() {
		t.Fatal("missing OAuth credentials")
	}
	expire := func(refresh string) {
		data, _ := json.Marshal(OAuthCredentials{AccessToken: "stale", RefreshToken: refresh, Expiry: time.Now().Add(time.Minute)})
		ciphertext := f.cipher.Seal(nil, nil, data, []byte(f.id))
		if _, err := f.db.Exec(t.Context(), "UPDATE connections SET creds_ciphertext=$1", ciphertext); err != nil {
			t.Fatal(err)
		}
	}
	expire("demo-refresh")
	first, second := f.claimLane(t, incremental), f.claimLane(t, backfill)
	if err := f.runPage(t.Context(), first); err != nil {
		t.Fatal(err)
	}
	if json.Unmarshal(f.stored(t), &creds) != nil || creds.AccessToken != "demo-access" || needsRefresh(creds) {
		t.Fatal("refresh not persisted")
	}
	if err := f.runPage(t.Context(), second); err != nil {
		t.Fatal(err)
	}
	f.check(t, `SELECT count(*)=3 FROM documents WHERE principals=ARRAY['user:alice']`)
	expire("revoked")
	f.action(t, "POST", "/sync", 204)
	if err := f.runPage(t.Context(), f.claimLane(t, incremental)); !errors.Is(err, ErrAuth) {
		t.Fatal(err)
	}
	f.check(t, `SELECT status='needs_auth' FROM connections`)
	f.idle(t)
	if f.oauth(t, "/connections/"+f.id+"/reconnect") != f.id {
		t.Fatal("replaced connection")
	}
	f.check(t, `SELECT count(*)=1 AND bool_and(status='active' AND last_error IS NULL) FROM connections`)
	f.runLane(t, incremental)
	f.check(t, `SELECT count(*)=4 FROM documents`)
}

func TestTokenConnectAndReconnect(t *testing.T) {
	f := connectFixture(t)
	const body = `{"workspace_id":"redwood","user_id":"alice","kind":"fake_token","scope":"personal","fields":{"token":"private"}}`
	start := request(f.api, "POST", "/connect", body, "token")
	var result struct {
		Connection connection `json:"connection"`
	}
	if json.Unmarshal(start.Body.Bytes(), &result) != nil || result.Connection.ID == "" || strings.Contains(start.Body.String(), "private") {
		t.Fatal(start.Body)
	}
	f.id = result.Connection.ID
	stale := f.claimLane(t, incremental)
	path := "/connections/" + f.id + "/reconnect"
	if request(f.api, "POST", path, strings.ReplaceAll(body, "alice", "bob"), "token").Code != 404 {
		t.Fatal("changed owner")
	}
	if request(f.api, "POST", path, strings.ReplaceAll(body, "private", "invalid"), "token").Code != 400 || string(f.stored(t)) != `{"token":"private"}` {
		t.Fatal("invalid reconnect changed credentials")
	}
	response := request(f.api, "POST", path, strings.ReplaceAll(body, "private", "replacement"), "token")
	if response.Code != 200 || strings.Contains(response.Body.String(), "replacement") || string(f.stored(t)) != `{"token":"replacement"}` {
		t.Fatal(response.Body)
	}
	if err := f.runPage(t.Context(), stale); !errors.Is(err, errLeaseLost) {
		t.Fatal("old lease survived reconnect")
	}
	f.runLane(t, incremental)
	f.runLane(t, backfill)
	f.check(t, `SELECT count(*)=3 FROM documents`)
}

func TestDeviceConnect(t *testing.T) {
	f := connectFixture(t)
	start := request(f.api, "POST", "/connect", `{"workspace_id":"redwood","user_id":"alice","kind":"fake_device","scope":"workspace"}`, "token")
	var grant struct {
		deviceGrant
		FlowID string `json:"flow_id"`
	}
	if json.Unmarshal(start.Body.Bytes(), &grant) != nil || grant.UserCode == "" || grant.DeviceCode != "" || grant.Interval != 1 {
		t.Fatal(start.Body)
	}
	check := func(status string) deviceFlow {
		resp := request(f.api, "GET", "/connect/"+grant.FlowID, "", "token")
		var flow deviceFlow
		if json.Unmarshal(resp.Body.Bytes(), &flow) != nil || flow.Status != status || flow.WorkspaceID != "redwood" || flow.Scope != "workspace" || strings.Contains(resp.Body.String(), "demo-access") {
			t.Fatal(resp.Body)
		}
		return flow
	}
	check("pending")
	link, err := url.Parse(grant.VerificationURI)
	if err != nil || request(f.api, "GET", strings.TrimPrefix(link.RequestURI(), "/api/connectors"), "", "token").Code != 200 {
		t.Fatal("verification failed")
	}
	f.pollers.Wait()
	flow := check("connected")
	if flow.Connection == nil || flow.Connection.OwnerUserID != nil {
		t.Fatal(flow)
	}
	f.runLane(t, incremental)
	f.runLane(t, backfill)
	f.check(t, `SELECT count(*)=3 FROM documents WHERE principals=ARRAY['ws:redwood']`)
}

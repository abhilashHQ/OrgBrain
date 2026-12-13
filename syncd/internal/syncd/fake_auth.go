package syncd

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"time"
)

type fakeVendor struct {
	fakeConnector
	kind      string
	auth      AuthSpec
	serverURL string
}

func (e *engine) registerFakes() *httptest.Server {
	// Only syncd uses these vendor endpoints. Browser steps go through the API.
	mux := http.NewServeMux()
	mux.HandleFunc("POST /device", e.fakeDevice)
	mux.HandleFunc("POST /token", e.fakeExchange)
	server := httptest.NewServer(mux)
	fake := fakeConnector{limiter{redis: e.redis, kind: "fake"}}
	e.connectors[fake.Kind()] = fake
	for kind, auth := range map[string]AuthSpec{"fake_token": Token, "fake_oauth": OAuthWeb, "fake_device": DeviceCode} {
		e.connectors[kind] = fakeVendor{fake, kind, auth, server.URL}
	}
	return server
}

func (fakeConnector) TokenFields() []Field {
	return []Field{{Name: "account", Label: "Test account", Help: "Account name for the sync simulator."}}
}

func (f fakeVendor) Kind() string             { return f.kind }
func (f fakeVendor) Auth() AuthSpec           { return f.auth }
func (fakeVendor) ConnectionScopes() []string { return []string{"workspace", "personal"} }

func (f fakeVendor) OAuthConfig(publicURL string) OAuthSpec {
	return OAuthSpec{
		AuthURL: publicURL + "/api/connectors/fake/authorize", TokenURL: f.serverURL + "/token",
		ClientID: "demo", ClientSecret: "demo-secret", Scopes: []string{"read"},
	}
}

func (f fakeVendor) DeviceConfig() DeviceSpec {
	return DeviceSpec{DeviceURL: f.serverURL + "/device", TokenURL: f.serverURL + "/token", ClientID: "demo", Scopes: []string{"read"}}
}

func (fakeVendor) TokenFields() []Field {
	return []Field{{Name: "token", Label: "Demo token", Secret: true, Help: "Use any test value. Use invalid to simulate rejection."}}
}

func (f fakeVendor) valid(creds json.RawMessage) bool {
	var fields struct {
		Token       string `json:"token"`
		AccessToken string `json:"access_token"`
	}
	if json.Unmarshal(creds, &fields) != nil {
		return false
	}
	if f.auth == Token {
		return strings.TrimSpace(fields.Token) != "" && fields.Token != "invalid"
	}
	return fields.AccessToken == "demo-access"
}

func (f fakeVendor) Validate(ctx context.Context, creds json.RawMessage) (AccountInfo, error) {
	if !f.valid(creds) {
		return AccountInfo{}, ErrAuth
	}
	return f.fakeConnector.Validate(ctx, creds)
}

func (f fakeVendor) Sync(ctx context.Context, creds json.RawMessage, cursor Cursor, emit Emitter) (Cursor, error) {
	if !f.valid(creds) {
		return cursor, ErrAuth
	}
	return f.fakeConnector.Sync(ctx, json.RawMessage(`{"docs":3}`), cursor, emit)
}

const fakePrefix = "orgbrain:syncd:fake:"

func (e *engine) fakeAuthorize(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	if query.Get("redirect_uri") != e.callbackURL("fake_oauth") || query.Get("client_id") != "demo" ||
		query.Get("code_challenge_method") != "S256" || query.Get("code_challenge") == "" {
		http.Error(w, "invalid authorization", http.StatusBadRequest)
		return
	}
	code := rand.Text()
	if e.redis.Set(r.Context(), fakePrefix+"code:"+code, query.Get("code_challenge"), time.Minute).Err() != nil {
		http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
		return
	}
	params := url.Values{"code": {code}, "state": {query.Get("state")}}
	http.Redirect(w, r, e.callbackURL("fake_oauth")+"?"+params.Encode(), http.StatusFound)
}

func (e *engine) fakeDevice(w http.ResponseWriter, r *http.Request) {
	device, code := rand.Text(), rand.Text()[:8]
	if e.redis.Set(r.Context(), fakePrefix+"user:"+code, device, 5*time.Minute).Err() != nil {
		http.Error(w, "device unavailable", http.StatusServiceUnavailable)
		return
	}
	respond(w, http.StatusOK, deviceGrant{
		DeviceCode: device, UserCode: code, ExpiresIn: 300, Interval: 1,
		VerificationURI: e.publicURL + "/api/connectors/fake/verify?user_code=" + code,
	})
}

func (e *engine) fakeVerify(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	device, err := e.redis.GetDel(ctx, fakePrefix+"user:"+r.URL.Query().Get("user_code")).Result()
	if err != nil || e.redis.Set(ctx, fakePrefix+"approved:"+device, "1", 5*time.Minute).Err() != nil {
		http.Error(w, "invalid code", http.StatusBadRequest)
		return
	}
	respond(w, http.StatusOK, map[string]string{"status": "approved"})
}

func (e *engine) fakeExchange(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	valid := false
	switch r.PostFormValue("grant_type") {
	case "authorization_code":
		expected, err := e.redis.GetDel(ctx, fakePrefix+"code:"+r.PostFormValue("code")).Result()
		valid = err == nil && expected == challenge(r.PostFormValue("code_verifier")) &&
			r.PostFormValue("client_secret") == "demo-secret" && r.PostFormValue("redirect_uri") == e.callbackURL("fake_oauth")
	case "urn:ietf:params:oauth:grant-type:device_code":
		if e.redis.GetDel(ctx, fakePrefix+"approved:"+r.PostFormValue("device_code")).Err() != nil {
			respond(w, http.StatusBadRequest, map[string]string{"error": "authorization_pending"})
			return
		}
		valid = true
	case "refresh_token":
		valid = r.PostFormValue("refresh_token") == "demo-refresh"
	}
	if !valid || r.PostFormValue("client_id") != "demo" {
		respond(w, http.StatusBadRequest, map[string]string{"error": "invalid_grant"})
		return
	}
	respond(w, http.StatusOK, map[string]any{"access_token": "demo-access", "refresh_token": "demo-refresh", "expires_in": 3600})
}

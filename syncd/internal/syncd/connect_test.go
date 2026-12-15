package syncd

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

type testOAuth struct {
	fakeVendor
}

func (testOAuth) OAuthConfig(publicURL string) OAuthSpec {
	return OAuthSpec{AuthURL: "https://vendor/authorize", TokenURL: "https://vendor/token", Scopes: []string{"mail", "docs"},
		ExtraParams: map[string]string{"access_type": "offline"}}
}

func TestKindsAndTokenValidation(t *testing.T) {
	client, _ := redisForTest(t)
	e := engine{redis: client, connectors: map[string]Connector{}}
	disabled := e.handler("internal")
	if request(disabled, "GET", "/kinds", "", "internal").Body.String() != "[]\n" ||
		request(disabled, "GET", "/fake/verify", "", "internal").Code != 404 {
		t.Fatal("fake vendors enabled by default")
	}
	server := e.registerFakes()
	defer server.Close()
	oauth := testOAuth{fakeVendor{kind: "test", auth: OAuthWeb}}
	e.connectors["test"] = oauth
	t.Setenv("SYNCD_TEST_CLIENT_ID", "")
	t.Setenv("SYNCD_TEST_CLIENT_SECRET", "")
	if info := e.describe(oauth); info.Configured || info.Reason != "set SYNCD_TEST_CLIENT_ID" {
		t.Fatal(info)
	}
	t.Setenv("SYNCD_TEST_CLIENT_ID", "private-id")
	if info := e.describe(oauth); info.Configured || info.Reason != "set SYNCD_TEST_CLIENT_SECRET" {
		t.Fatal(info)
	}
	t.Setenv("SYNCD_TEST_CLIENT_SECRET", "private-secret")
	handler := e.handler("internal")
	result := request(handler, "GET", "/kinds", "", "internal")
	var kinds []kindInfo
	if json.Unmarshal(result.Body.Bytes(), &kinds) != nil || len(kinds) != 5 || strings.Contains(result.Body.String(), "private") {
		t.Fatal(result.Body)
	}
	for _, info := range kinds {
		if !info.Configured || (info.Kind == "fake_token" && (len(info.Fields) != 1 || !info.Fields[0].Secret)) {
			t.Fatal(info)
		}
	}
	for _, fields := range []string{`{}`, `{"token":"invalid"}`, `{"token":" "}`, `{"other":"private"}`, `{"token":"t","other":"private"}`} {
		body := `{"kind":"fake_token","user_id":"u","workspace_id":"w","scope":"personal","fields":` + fields + `}`
		resp := request(handler, "POST", "/connect", body, "internal")
		if resp.Code != 400 || strings.Contains(resp.Body.String(), "private") {
			t.Fatal(resp.Body)
		}
	}
	for _, route := range []string{"GET /kinds", "POST /connect", "GET /connect/a", "GET /oauth/callback/fake_oauth", "POST /connections/c/reconnect", "GET /fake/verify"} {
		method, path, _ := strings.Cut(route, " ")
		if request(handler, method, path, "", "wrong").Code != 401 {
			t.Fatal(route)
		}
	}
}

func redirectURL(t *testing.T, response *httptest.ResponseRecorder) *url.URL {
	t.Helper()
	var result struct {
		URL string `json:"url"`
	}
	if json.Unmarshal(response.Body.Bytes(), &result) != nil || result.URL == "" {
		t.Fatal(response.Body)
	}
	target, err := url.Parse(result.URL)
	if err != nil {
		t.Fatal(err)
	}
	return target
}

func TestPKCEAndReconnectState(t *testing.T) {
	if challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") != "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM" {
		t.Fatal("S256 mismatch")
	}
	client, redis := redisForTest(t)
	t.Setenv("SYNCD_TEST_CLIENT_ID", "client")
	t.Setenv("SYNCD_TEST_CLIENT_SECRET", "")
	oauth := testOAuth{fakeVendor{kind: "test", auth: OAuthLoopback}}
	e := engine{redis: client, publicURL: "http://localhost:3000", connectors: map[string]Connector{"test": oauth}}
	handler := e.handler("internal")
	intent := connectIntent{"w", "u", "test", "personal", "existing"}
	for _, scenario := range []string{"denied", "expired", "wrong kind"} {
		resp := httptest.NewRecorder()
		e.startOAuth(resp, httptest.NewRequest("POST", "/connect", nil), intent, e.oauthSpec(oauth))
		query := redirectURL(t, resp).Query()
		key := oauthPrefix + query.Get("state")
		data, err := redis.Get(key)
		var state oauthState
		if err != nil || json.Unmarshal([]byte(data), &state) != nil || state.connectIntent != intent || redis.TTL(key) != 10*time.Minute ||
			query.Get("code_challenge_method") != "S256" || challenge(state.Verifier) != query.Get("code_challenge") ||
			len(state.Verifier) < 43 || query.Get("redirect_uri") != "http://localhost:3000/api/oauth/callback/test" ||
			query.Get("scope") != "mail docs" || query.Get("access_type") != "offline" || query.Has("code_verifier") {
			t.Fatal("invalid state or authorization URL")
		}
		kind, expected := "test", "invalid_state"
		switch scenario {
		case "denied":
			expected = "access_denied"
		case "expired":
			redis.FastForward(10 * time.Minute)
		case "wrong kind":
			kind = "other"
		}
		path := "/oauth/callback/" + kind + "?state=" + query.Get("state") + "&error=vendor-message"
		for _, code := range []string{expected, "invalid_state"} {
			result := request(handler, "GET", path, "", "internal")
			if result.Code != 302 || result.Header().Get("Location") != e.publicURL+"/connectors?error="+code {
				t.Fatal(scenario, result.Header())
			}
		}
	}
}

func TestDevicePolling(t *testing.T) {
	for _, terminal := range []string{"access_denied", "expired_token"} {
		t.Run(terminal, func(t *testing.T) {
			t.Parallel()
			client, _ := redisForTest(t)
			e := engine{redis: client}
			replies := []string{terminal}
			if terminal == "access_denied" {
				replies = []string{"authorization_pending", "slow_down", terminal}
			}
			polls := make(chan time.Time, 4)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				polls <- time.Now()
				if r.PostFormValue("device_code") != "secret" || len(replies) == 0 {
					t.Error("unexpected poll")
					http.Error(w, "failed", 500)
					return
				}
				respond(w, 400, map[string]string{"error": replies[0]})
				replies = replies[1:]
			}))
			defer server.Close()
			flow := deviceFlow{Status: "pending", Deadline: time.Now().Add(15 * time.Second)}
			start := time.Now()
			e.pollDevice("a", flow, deviceGrant{DeviceCode: "secret", Interval: 1}, DeviceSpec{TokenURL: server.URL})
			resp := request(e.handler("token"), "GET", "/connect/a", "", "token")
			var result deviceFlow
			if json.Unmarshal(resp.Body.Bytes(), &result) != nil || strings.Contains(resp.Body.String(), "secret") {
				t.Fatal(resp.Body)
			}
			if terminal == "expired_token" {
				if result.Status != "expired" || len(polls) != 1 {
					t.Fatal(result)
				}
				return
			}
			if result.Status != "failed" || result.Error != "access_denied" || len(polls) != 3 {
				t.Fatal(result)
			}
			for _, delay := range []time.Duration{time.Second, time.Second, 6 * time.Second} {
				poll := <-polls
				if poll.Sub(start) < delay-50*time.Millisecond {
					t.Fatal("polled too early", poll.Sub(start))
				}
				start = poll
			}
		})
	}
}

func TestRefreshWindow(t *testing.T) {
	now := time.Now()
	if needsRefresh(OAuthCredentials{}) || needsRefresh(OAuthCredentials{Expiry: now.Add(3 * time.Minute)}) ||
		!needsRefresh(OAuthCredentials{Expiry: now.Add(2 * time.Minute)}) || !needsRefresh(OAuthCredentials{Expiry: now.Add(-time.Hour)}) {
		t.Fatal("invalid refresh window")
	}
}

func TestRefreshRotationAndErrors(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.PostFormValue("grant_type") != "refresh_token" || r.PostFormValue("client_id") != "test" {
			t.Error("incorrect refresh request")
		}
		switch r.PostFormValue("refresh_token") {
		case "revoked":
			respond(w, 400, map[string]string{"error": "invalid_grant"})
		case "retry":
			http.Error(w, "unavailable", 503)
		case "rotate":
			respond(w, 200, map[string]string{"access_token": "fresh", "refresh_token": "new"})
		case "keep":
			respond(w, 200, map[string]string{"access_token": "fresh"})
		}
	}))
	defer server.Close()
	spec := OAuthSpec{ClientID: "test", TokenURL: server.URL}
	for token, want := range map[string]string{"keep": "keep", "rotate": "new"} {
		creds, err := spec.refresh(t.Context(), OAuthCredentials{RefreshToken: token})
		if err != nil || creds.AccessToken != "fresh" || creds.RefreshToken != want {
			t.Fatal("wrong refreshed credentials")
		}
	}
	for _, token := range []string{"", "revoked", "retry"} {
		_, err := spec.refresh(t.Context(), OAuthCredentials{RefreshToken: token})
		if err == nil || errors.Is(err, ErrAuth) != (token != "retry") {
			t.Fatal("wrong refresh error", err)
		}
	}
}

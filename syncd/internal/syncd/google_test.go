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

var googleCreds = json.RawMessage(`{"access_token":"access","refresh_token":"refresh"}`)

func testGoogle(t *testing.T, kind string, handler http.HandlerFunc) googleConnector {
	t.Helper()
	client, clock := redisForTest(t)
	var calls atomic.Int64
	clock.SetTime(time.Unix(1700000000, 0))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		clock.SetTime(time.Unix(1700000000+calls.Add(1), 0))
		if r.URL.Path != "/token" && (r.Method != "GET" || !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ")) {
			t.Error("missing Google authorization")
		}
		handler(w, r)
	}))
	t.Cleanup(server.Close)
	return googleConnector{baseURL: server.URL + "/", limiter: limiter{redis: client, kind: kind}, days: 365}
}

func googleFetch(t *testing.T, connector googleConnector, cursor Cursor) (page, Cursor) {
	t.Helper()
	var changes page
	cursor.account = "alice@example.org"
	next, err := connector.Sync(t.Context(), googleCreds, cursor, &changes)
	if err != nil {
		t.Fatal(err)
	}
	return changes, next
}

func TestGoogleOAuth(t *testing.T) {
	for _, kind := range []string{"gmail", "google_drive"} {
		t.Run(kind, func(t *testing.T) {
			connector := testGoogle(t, kind, func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/profile":
					fmt.Fprint(w, `{"emailAddress":"alice@example.org","historyId":"10"}`)
				case "/about":
					fmt.Fprint(w, `{"user":{"emailAddress":"alice@example.org"}}`)
				case "/changes/startPageToken":
					fmt.Fprint(w, `{"startPageToken":"10"}`)
				default:
					t.Error(r.URL)
				}
			})
			e := engine{publicURL: "http://localhost:3000", redis: connector.limiter.redis, connectors: map[string]Connector{kind: connector}}
			t.Setenv("SYNCD_GOOGLE_CLIENT_ID", "")
			t.Setenv("SYNCD_GOOGLE_CLIENT_SECRET", "")
			info := e.describe(connector)
			if info.Configured || info.Reason != "set SYNCD_GOOGLE_CLIENT_ID and SYNCD_GOOGLE_CLIENT_SECRET, see docs/google.md" {
				t.Fatal(info)
			}
			t.Setenv("SYNCD_GOOGLE_CLIENT_ID", "shared")
			t.Setenv("SYNCD_GOOGLE_CLIENT_SECRET", "secret")
			info = e.describe(connector)
			scopes := []string{"personal"}
			scope := "gmail.readonly"
			if kind == "google_drive" {
				scopes = append(scopes, "workspace")
				scope = "drive.readonly"
			}
			if !info.Configured || info.Auth != OAuthWeb || !slices.Equal(info.Scopes, scopes) {
				t.Fatal(info)
			}
			api := e.handler("token")
			body := `{"workspace_id":"redwood","user_id":"alice","scope":"personal","kind":"` + kind + `"}`
			if kind == "gmail" && request(api, "POST", "/connect", strings.Replace(body, `"personal"`, `"workspace"`, 1), "token").Code != 400 {
				t.Fatal("workspace Gmail accepted")
			}
			redirect := redirectURL(t, request(api, "POST", "/connect", body, "token"))
			q := redirect.Query()
			if q.Get("access_type") != "offline" || q.Get("prompt") != "consent" || q.Get("client_id") != "shared" || q.Get("scope") != "https://www.googleapis.com/auth/"+scope || q.Get("redirect_uri") != e.publicURL+"/api/oauth/callback/"+kind || q.Get("code_challenge_method") != "S256" {
				t.Fatal(q)
			}
			account, err := connector.Validate(t.Context(), googleCreds)
			if err != nil || account.Label != "alice@example.org" || string(account.IncrementalPosition) != `{"token":"10"}` {
				t.Fatal(account, err)
			}
		})
	}
}

func TestGoogleRateLimitsAndAuth(t *testing.T) {
	for _, status := range []int{429, 403, 401, 503} {
		connector := testGoogle(t, "gmail", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Retry-After", "23")
			w.WriteHeader(status)
			if status == 403 {
				fmt.Fprint(w, `{"error":{"errors":[{"reason":"rateLimitExceeded"}]}}`)
			}
		})
		_, err := connector.Sync(t.Context(), googleCreds, Cursor{Lane: backfill}, &page{})
		var vendor *VendorError
		switch status {
		case 401:
			if !errors.Is(err, ErrAuth) {
				t.Fatal(err)
			}
		case 503:
			if !errors.As(err, &vendor) || vendor.Status != 503 {
				t.Fatal(err)
			}
		default:
			if retryDelay(err, 0) != 23*time.Second {
				t.Fatal(status, err)
			}
		}
	}
}

func TestGoogleQuotaRejectionPausesTheWholeAccount(t *testing.T) {
	connector := testGoogle(t, "gmail", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
		fmt.Fprint(w, `{"error":{"message":"Quota exceeded for quota metric 'Total Query Cost'","errors":[{"reason":"rateLimitExceeded"}]}}`)
	})
	_, err := connector.Sync(t.Context(), googleCreds, Cursor{Lane: backfill, account: "alice@example.org"}, &page{})
	if retryDelay(err, 0) != time.Minute {
		t.Fatal("a 429 without Retry-After must wait out Google's per-minute window", err)
	}
	if !strings.Contains(err.Error(), "rateLimitExceeded: Quota exceeded") {
		t.Fatal("the vendor reason and message must reach the log", err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Millisecond)
	defer cancel()
	if err := connector.limiter.WaitN(ctx, "alice@example.org", 1); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("the other lane for the same account must also wait", err)
	}
	if err := connector.limiter.WaitN(t.Context(), "bob@example.org", 1); err != nil {
		t.Fatal("other accounts keep their own quota", err)
	}
}

func TestGoogleRefreshDuringPage(t *testing.T) {
	for _, revoked := range []bool{false, true} {
		connector := testGoogle(t, "gmail", func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/token":
				if r.FormValue("refresh_token") != "refresh" || r.FormValue("grant_type") != "refresh_token" {
					t.Error("missing refresh token")
				}
				if revoked {
					w.WriteHeader(400)
					fmt.Fprint(w, `{"error":"invalid_grant"}`)
					return
				}
				fmt.Fprint(w, `{"access_token":"renewed","expires_in":3600}`)
			case "/threads":
				if r.Header.Get("Authorization") != "Bearer renewed" {
					t.Error("stale token")
				}
				fmt.Fprint(w, `{}`)
			default:
				t.Error(r.URL)
			}
		})
		creds := OAuthCredentials{AccessToken: "access", RefreshToken: "refresh", Expiry: time.Now()}
		raw, _ := json.Marshal(creds)
		cursor := Cursor{Lane: backfill, refresh: func(ctx context.Context) (json.RawMessage, error) {
			spec := OAuthSpec{TokenURL: connector.baseURL + "token"}
			fresh, err := spec.refresh(ctx, creds)
			if err != nil {
				return nil, err
			}
			if fresh.RefreshToken != "refresh" {
				t.Fatal("lost refresh token")
			}
			return json.Marshal(fresh)
		}}
		_, err := connector.Sync(t.Context(), raw, cursor, &page{})
		if revoked && !errors.Is(err, ErrAuth) || !revoked && err != nil {
			t.Fatal(err)
		}
	}
}

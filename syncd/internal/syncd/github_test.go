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

var githubToken = json.RawMessage(`{"token":"secret"}`)

func testGitHub(t *testing.T, handler http.HandlerFunc) githubConnector {
	t.Helper()
	client, clock := redisForTest(t)
	var calls atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		clock.SetTime(time.Unix(1800000000+calls.Add(2), 0))
		if !strings.HasPrefix(r.URL.Path, "/login/") && r.Header.Get("Authorization") != "Bearer secret" {
			t.Error("missing token")
		}
		handler(w, r)
	}))
	t.Cleanup(server.Close)
	return githubConnector{pat: true, baseURL: server.URL, loginURL: server.URL + "/login", limiter: limiter{redis: client, kind: "github"}}
}

func githubFetch(t *testing.T, g githubConnector, cursor Cursor) (page, Cursor) {
	t.Helper()
	cursor.github = &githubPage{config: githubConfig{Repos: []string{"org/app"}}}
	var changes page
	next, err := g.Sync(t.Context(), githubToken, cursor, &changes)
	if err != nil {
		t.Fatal(err)
	}
	return changes, next
}

func TestGitHubAuthAndRepos(t *testing.T) {
	g := testGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.RequestURI() {
		case "/user":
			fmt.Fprint(w, `{"login":"alice"}`)
		case "/user/repos?per_page=100":
			w.Header().Set("Link", `<https://api.github.com/user/repos?page=2>; rel="next", <https://api.github.com/user/repos?page=2>; rel="last"`)
			fmt.Fprint(w, `[{"full_name":"alice/a"}]`)
		case "/user/repos?page=2":
			fmt.Fprint(w, `[{"full_name":"org/a"}]`)
		case "/user/orgs?per_page=100":
			fmt.Fprint(w, `[{"login":"org"}]`)
		case "/orgs/org/repos?per_page=100":
			fmt.Fprint(w, `[{"full_name":"org/a"},{"full_name":"org/b"}]`)
		default:
			t.Error(r.URL)
			w.WriteHeader(404)
		}
	})
	e := engine{}
	t.Setenv("SYNCD_GITHUB_CLIENT_ID", "")
	if info := e.describe(g); !info.Configured || info.Auth != Token || !info.Fields[0].Secret || !slices.Equal(info.Scopes, []string{"workspace"}) {
		t.Fatal(info)
	}
	account, err := g.Validate(t.Context(), githubToken)
	if err != nil || account.Label != "alice" {
		t.Fatal(account, err)
	}
	api, _ := g.client(githubToken)
	repos, err := api.repos(t.Context())
	if err != nil || !slices.Equal(repos, []string{"alice/a", "org/a", "org/b"}) {
		t.Fatal(repos, err)
	}
	g.pat = false
	if e.describe(g).Configured {
		t.Fatal("device flow enabled without client id")
	}
	t.Setenv("SYNCD_GITHUB_CLIENT_ID", "client")
	if info := e.describe(g); !info.Configured || info.Auth != DeviceCode {
		t.Fatal(info)
	}
	for _, name := range []string{"x/..", "foo", "/app", "foo/bar/baz", "org/app?query", "a/b#1"} {
		if validGitHubRepo(name) {
			t.Error(name)
		}
	}
}

func TestGitHubIssuesAndPRs(t *testing.T) {
	g := testGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/org/app":
			fmt.Fprint(w, `{}`)
		case "/repos/org/app/issues":
			query := r.URL.Query()
			if query.Get("page") == "2" {
				fmt.Fprint(w, `[{"number":2,"pull_request":{},"title":"fix","user":{"login":"sam"},"state":"closed","body":"fixed"}]`)
				return
			}
			if query.Get("state") != "all" || query.Get("sort") != "updated" || query.Get("direction") != "desc" || query.Has("since") {
				t.Error(query)
			}
			w.Header().Set("Link", `</repos/org/app/issues?page=2>; rel="next"`)
			fmt.Fprint(w, `[{"number":1,"user":{"login":"bob"},"html_url":"https://github.com/org/app/issues/1","title":"bug","body":"oops","labels":[{"name":"urgent"}],"state":"open"}]`)
		case "/repos/org/app/issues/1/comments", "/repos/org/app/issues/2/comments":
			fmt.Fprint(w, `[{"user":{"login":"alice"},"body":"reply","created_at":"2026-01-01T00:00:02Z"}]`)
		case "/repos/org/app/pulls/2/comments":
			fmt.Fprint(w, `[{"user":{"login":"bob"},"body":"review","created_at":"2026-01-01T00:00:01Z"}]`)
		default:
			t.Error(r.URL)
			w.WriteHeader(404)
		}
	})
	changes, next := githubFetch(t, g, Cursor{Lane: backfill})
	if len(changes) != 1 || !next.More || next.Done {
		t.Fatal(changes, next)
	}
	issue := changes[0].doc
	if issue.ExternalID != "org/app#1" || issue.Title != "org/app#1 bug" || issue.Body != "state: open | labels: urgent\n\nbob: oops\n\nalice: reply" || issue.Visibility != "workspace" || issue.URL != "https://github.com/org/app/issues/1" {
		t.Fatal(issue)
	}
	changes, next = githubFetch(t, g, next)
	if len(changes) != 1 || !next.Done || next.More || len(next.github.seen) != 2 {
		t.Fatal(changes, next)
	}
	pr := changes[0].doc
	if pr.Title != "org/app#2 PR fix" || !strings.HasSuffix(pr.Body, "sam: fixed\n\nbob: review\n\nalice: reply") {
		t.Fatal(pr)
	}
}

func TestGitHubIncremental(t *testing.T) {
	var poll, trees, blobs int
	g := testGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/org/app":
			poll++
			fmt.Fprint(w, `{"default_branch":"main"}`)
		case "/repos/org/app/commits/main":
			if poll > 1 && r.Header.Get("If-None-Match") == "" {
				t.Error("missing ETag")
			}
			if poll == 3 {
				w.WriteHeader(304)
				return
			}
			w.Header().Set("ETag", fmt.Sprint(poll))
			fmt.Fprintf(w, `{"sha":"head%d"}`, poll)
		case "/repos/org/app/git/trees/main":
			trees++
			if r.URL.Query().Get("recursive") != "1" {
				t.Error(r.URL)
			}
			if poll == 1 {
				fmt.Fprint(w, `{"tree":[{"type":"blob","path":"README","sha":"a"},{"type":"blob","path":"docs/sub/file.md","sha":"b"},{"type":"blob","path":"keep.md","sha":"k"},{"type":"blob","path":"src/x.md","sha":"skip"},{"type":"blob","path":"docs/big.md","size":204801,"sha":"skip"}]}`)
			} else {
				fmt.Fprint(w, `{"tree":[{"type":"blob","path":"README","sha":"c"},{"type":"blob","path":"docs/a b.md","sha":"d"},{"type":"blob","path":"keep.md","sha":"k"}]}`)
			}
		case "/repos/org/app/git/blobs/a", "/repos/org/app/git/blobs/b", "/repos/org/app/git/blobs/c", "/repos/org/app/git/blobs/d", "/repos/org/app/git/blobs/k":
			blobs++
			fmt.Fprint(w, `{"encoding":"base64","content":"dGV4dA=="}`)
		case "/repos/org/app/issues":
			if poll == 1 {
				fmt.Fprint(w, `[{"number":1,"updated_at":"2026-01-12T02:03:04Z"}]`)
			} else {
				if r.URL.Query().Get("since") != "2026-01-12T01:53:04Z" {
					t.Error(r.URL)
				}
				fmt.Fprint(w, "[]")
			}
		case "/repos/org/app/issues/1/comments":
			fmt.Fprint(w, "[]")
		default:
			t.Error(r.URL)
			w.WriteHeader(404)
		}
	})
	changes, next := githubFetch(t, g, Cursor{Lane: incremental})
	if len(changes) != 4 || next.More {
		t.Fatal(changes)
	}
	changes, next = githubFetch(t, g, next)
	if len(changes) != 3 {
		t.Fatal(changes)
	}
	for _, item := range changes {
		switch item.doc.ExternalID {
		case "org/app:docs/sub/file.md":
			if !item.deleted {
				t.Fatal(item)
			}
		case "org/app:README":
			if item.doc.Body != "text" {
				t.Fatal(item)
			}
		case "org/app:docs/a b.md":
			if item.doc.URL != "https://github.com/org/app/blob/main/docs/a%20b.md" {
				t.Fatal(item)
			}
		default:
			t.Fatal(item)
		}
	}
	changes, _ = githubFetch(t, g, next)
	if len(changes) != 0 || trees != 2 || blobs != 5 {
		t.Fatal(changes, trees, blobs)
	}
}

func TestGitHubBackfillTreeSharedWithIncremental(t *testing.T) {
	var trees atomic.Int64
	g := testGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/org/app":
			fmt.Fprint(w, `{"default_branch":"trunk"}`)
		case "/repos/org/app/commits/trunk":
			fmt.Fprint(w, `{"sha":"one"}`)
		case "/repos/org/app/git/trees/trunk":
			trees.Add(1)
			fmt.Fprint(w, `{"tree":[{"path":"README.md","type":"blob","sha":"file"}]}`)
		case "/repos/org/app/git/blobs/file":
			fmt.Fprint(w, `{"encoding":"base64","content":"dGV4dA=="}`)
		case "/repos/org/app/issues":
			fmt.Fprint(w, "[]")
		default:
			t.Error(r.URL)
			w.WriteHeader(404)
		}
	})
	changes, next := githubFetch(t, g, Cursor{Lane: backfill})
	if len(changes) != 1 || changes[0].doc.ExternalID != "org/app:README.md" || changes[0].doc.Body != "text" {
		t.Fatal(changes)
	}
	position, err := json.Marshal(githubPosition{Repos: next.github.repos})
	if err != nil {
		t.Fatal(err)
	}
	changes, _ = githubFetch(t, g, Cursor{Lane: incremental, Position: position})
	if len(changes) != 0 || trees.Load() != 1 {
		t.Fatal("unchanged head fetched again", changes)
	}
}

func TestGitHubDiscussions(t *testing.T) {
	var denied atomic.Bool
	g := testGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/org/app":
			fmt.Fprint(w, `{"has_discussions":true}`)
		case "/repos/org/app/issues":
			fmt.Fprint(w, "[]")
		case "/graphql":
			if denied.Load() {
				w.WriteHeader(403)
				return
			}
			var input struct{ Query string }
			if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&input) != nil {
				t.Error("invalid GraphQL request")
			}
			if strings.Contains(input.Query, "discussions(") {
				fmt.Fprint(w, `{"data":{"repository":{"discussions":{"nodes":[{"number":9,"id":"node","user":{"login":"alice"},"title":"why","body":"question","tags":{"nodes":[{"name":"help"}]}}]}}}}`)
			} else {
				fmt.Fprint(w, `{"data":{"node":{"comments":{"nodes":[{"body":"answer","user":{"login":"sam"},"replies":{"nodes":[{"body":"thanks","user":{"login":"alice"}}]}}]}}}}`)
			}
		default:
			t.Error(r.URL)
			w.WriteHeader(404)
		}
	})
	changes, _ := githubFetch(t, g, Cursor{Lane: backfill})
	if len(changes) != 1 || changes[0].doc.ExternalID != "org/app:discussion#9" ||
		changes[0].doc.Body != "state: open | labels: help\n\nalice: question\n\nsam: answer\n\nalice: thanks" {
		t.Fatal(changes)
	}
	denied.Store(true)
	changes, _ = githubFetch(t, g, Cursor{Lane: backfill})
	if len(changes) != 0 {
		t.Fatal(changes)
	}
}

func TestGitHubLimitsAndAuth(t *testing.T) {
	for _, status := range []int{200, 403, 429, 401} {
		g := testGitHub(t, func(w http.ResponseWriter, r *http.Request) {
			if status == 200 {
				w.Header().Set("X-RateLimit-Remaining", "0")
				w.Header().Set("X-RateLimit-Reset", fmt.Sprint(time.Now().Unix()+60))
			} else {
				w.Header().Set("Retry-After", "13")
			}
			w.WriteHeader(status)
			fmt.Fprint(w, `{"login":"alice"}`)
		})
		_, err := g.Validate(t.Context(), githubToken)
		switch status {
		case 401:
			if !errors.Is(err, ErrAuth) {
				t.Fatal(err)
			}
		case 200:
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
			_, err = g.Validate(ctx, githubToken)
			cancel()
			if !errors.Is(err, context.DeadlineExceeded) {
				t.Fatal("did not wait for reset", err)
			}
		default:
			if !githubStatus(err, 429) || retryDelay(err, 0) != 13*time.Second {
				t.Fatal(err)
			}
		}
	}
}

func TestGitHubMissingAndEmpty(t *testing.T) {
	var calls atomic.Int64
	g := testGitHub(t, func(w http.ResponseWriter, r *http.Request) { calls.Add(1); w.WriteHeader(404) })
	var changes page
	if _, err := g.Sync(t.Context(), githubToken, Cursor{Lane: incremental, github: &githubPage{}}, &changes); err != nil || calls.Load() != 0 {
		t.Fatal(err)
	}
	_, next := githubFetch(t, g, Cursor{Lane: backfill})
	if next.github.missing != "org/app" || !next.Done {
		t.Fatal(next)
	}
}

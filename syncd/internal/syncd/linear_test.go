package syncd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

var linearKey = json.RawMessage(`{"api_key":"lin_api_secret"}`)

type linearRequest struct {
	Query     string
	Variables map[string]any
}

func testLinear(t *testing.T, handler func(http.ResponseWriter, linearRequest)) linearConnector {
	t.Helper()
	client, _ := redisForTest(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "lin_api_secret" || r.Method != http.MethodPost || r.URL.Path != "/graphql" {
			t.Error("invalid request", r.Method, r.URL)
		}
		var request linearRequest
		if json.NewDecoder(r.Body).Decode(&request) != nil {
			t.Error("invalid body")
		}
		handler(w, request)
	}))
	t.Cleanup(server.Close)
	return linearConnector{baseURL: server.URL + "/graphql", limiter: limiter{redis: client, kind: "linear"}}
}

func linearFetch(t *testing.T, l linearConnector, cursor Cursor) (page, Cursor) {
	t.Helper()
	var changes page
	next, err := l.Sync(t.Context(), linearKey, cursor, &changes)
	if err != nil {
		t.Fatal(err)
	}
	return changes, next
}

func TestLinearValidate(t *testing.T) {
	l := testLinear(t, func(w http.ResponseWriter, r linearRequest) {
		if !strings.Contains(r.Query, "viewer { name } organization { name urlKey }") {
			t.Error(r.Query)
		}
		fmt.Fprint(w, `{"data":{"viewer":{"name":"Ann"},"organization":{"name":"Redwood","urlKey":"redwood"}}}`)
	})
	if info := (&engine{}).describe(l); !info.Configured || info.Auth != Token || info.Fields[0].Name != "api_key" || !strings.Contains(info.Fields[0].Help, "docs/linear.md") {
		t.Fatal(info)
	}
	account, err := l.Validate(t.Context(), linearKey)
	var position linearPosition
	if err != nil || account.Label != "Redwood" || json.Unmarshal(account.IncrementalPosition, &position) != nil ||
		len(position.Since) != 3 || time.Since(position.Since["documents"]) > time.Minute {
		t.Fatal(account, err)
	}
	if _, err := l.Validate(t.Context(), json.RawMessage(`{"api_key":""}`)); !errors.Is(err, ErrAuth) {
		t.Fatal(err)
	}
}

func TestLinearBackfill(t *testing.T) {
	var queries []string
	l := testLinear(t, func(w http.ResponseWriter, r linearRequest) {
		queries = append(queries, r.Query)
		if strings.Contains(r.Query, "(first: 50") && (r.Variables["filter"] != nil || !strings.Contains(r.Query, "orderBy: updatedAt") ||
			!strings.Contains(r.Query, "includeArchived: true")) {
			t.Error("backfill query", r.Query, r.Variables)
		}
		switch {
		case strings.Contains(r.Query, "issues(") && r.Variables["after"] == nil:
			fmt.Fprint(w, `{"data":{"issues":{"nodes":[
  {"id":"i1","identifier":"ENG-1","title":"Crash","description":"Steps","url":"https://linear.app/r/issue/ENG-1","updatedAt":"2026-02-01T00:00:00Z",
   "priorityLabel":"High","state":{"name":"Todo"},"assignee":{"name":"Ann"},"creator":{"name":"Bo"},"project":{"name":"Launch"},"team":{"name":"Eng"},
   "labels":{"nodes":[{"name":"bug"},{"name":"ios"}]},
   "comments":{"nodes":[{"body":"second","createdAt":"2026-01-03T00:00:00Z","user":{"name":"Ann"}},{"body":"first","createdAt":"2026-01-02T00:00:00Z","user":{"name":"Bo"}}],
     "pageInfo":{"hasNextPage":true,"endCursor":"k1"}}}
],"pageInfo":{"hasNextPage":true,"endCursor":"p2"}}}}`)
		case strings.Contains(r.Query, "issues("):
			if r.Variables["after"] != "p2" {
				t.Error(r.Variables)
			}
			fmt.Fprint(w, `{"data":{"issues":{"nodes":[
  {"id":"i2","identifier":"ENG-2","title":"Old","updatedAt":"2026-01-01T00:00:00Z","archivedAt":"2026-01-05T00:00:00Z","comments":{"nodes":[],"pageInfo":{}}}
],"pageInfo":{"hasNextPage":false,"endCursor":"p3"}}}}`)
		case strings.Contains(r.Query, "issue(id: $id) { comments(first: 100"):
			if r.Variables["id"] != "i1" {
				t.Error(r.Variables)
			}
			if r.Variables["after"] == "k1" {
				fmt.Fprint(w, `{"data":{"issue":{"comments":{"nodes":[{"body":"third","createdAt":"2026-01-04T00:00:00Z","user":{"name":"Cy"}}],"pageInfo":{"hasNextPage":true,"endCursor":"k2"}}}}}`)
			} else {
				fmt.Fprint(w, `{"data":{"issue":{"comments":{"nodes":[{"body":"zeroth","createdAt":"2026-01-01T00:00:00Z"}],"pageInfo":{"hasNextPage":false}}}}}`)
			}
		case strings.Contains(r.Query, "projects("):
			fmt.Fprint(w, `{"data":{"projects":{"nodes":[
  {"id":"p1","name":"Launch","url":"https://linear.app/r/project/launch","description":"Ship it","content":"Plan","updatedAt":"2026-02-02T00:00:00Z",
   "status":{"name":"Started"},"lead":{"name":"Ann"},"projectUpdates":{"nodes":[{"body":"on track","createdAt":"2026-01-10T00:00:00Z","user":{"name":"Ann"}}],"pageInfo":{"hasNextPage":false}}},
  {"id":"p9","name":"Dead","updatedAt":"2026-01-02T00:00:00Z","trashed":true,"projectUpdates":{"nodes":[],"pageInfo":{}}}
],"pageInfo":{"hasNextPage":false}}}}`)
		case strings.Contains(r.Query, "documents("):
			fmt.Fprint(w, `{"data":{"documents":{"nodes":[
  {"id":"d1","title":"RFC","content":"# Design","url":"https://linear.app/r/document/rfc","updatedAt":"2026-02-03T00:00:00Z","creator":{"name":"Bo"}}
],"pageInfo":{"hasNextPage":false}}}}`)
		default:
			t.Error(r.Query)
		}
	})
	var all page
	var seen []string
	cursor := Cursor{Lane: backfill}
	cursor.missing = func(_ context.Context, _ time.Time, ids []string) ([]string, error) {
		seen = ids
		return nil, nil
	}
	for range 4 {
		var changes page
		changes, cursor = linearFetch(t, l, cursor)
		all = append(all, changes...)
		if cursor.More || cursor.sweep == nil {
			t.Fatal(cursor)
		}
		if cursor.Done != (len(all) == 5) {
			t.Fatal(len(all), cursor.Done)
		}
	}
	issue := all[0].doc
	if issue.ExternalID != "issue:i1" || issue.Title != "ENG-1 Crash" || issue.URL != "https://linear.app/r/issue/ENG-1" || issue.Author != "Bo" ||
		issue.Body != "state: Todo | priority: High | labels: bug, ios | assignee: Ann | project: Launch | team: Eng\n\nSteps\n\n: zeroth\n\nBo: first\n\nAnn: second\n\nCy: third" {
		t.Fatalf("%+v", issue)
	}
	if !all[1].deleted || all[1].doc.ExternalID != "issue:i2" || !all[3].deleted || all[3].doc.ExternalID != "project:p9" {
		t.Fatal(all)
	}
	if project := all[2].doc; project.ExternalID != "project:p1" || project.Title != "Launch" ||
		project.Body != "state: Started | lead: Ann\n\nShip it\n\nPlan\n\nAnn: on track" {
		t.Fatalf("%+v", project)
	}
	if document := all[4].doc; document.ExternalID != "document:d1" || document.Title != "RFC" || document.Body != "# Design" || document.Author != "Bo" {
		t.Fatalf("%+v", document)
	}
	if !slices.Equal(seen, []string{"issue:i1", "project:p1", "document:d1"}) || string(cursor.Position) != "{}" {
		t.Fatal(seen, string(cursor.Position))
	}
}

func TestLinearIncremental(t *testing.T) {
	since := time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)
	var filters []string
	l := testLinear(t, func(w http.ResponseWriter, r linearRequest) {
		filter, _ := json.Marshal(r.Variables["filter"])
		filters = append(filters, string(filter))
		switch {
		case strings.Contains(r.Query, "issues("):
			fmt.Fprint(w, `{"data":{"issues":{"nodes":[{"id":"i1","identifier":"ENG-1","title":"x","updatedAt":"2026-03-01T13:00:00Z","comments":{"nodes":[],"pageInfo":{}}}],"pageInfo":{}}}}`)
		default:
			fmt.Fprint(w, `{"data":{"projects":{"nodes":[],"pageInfo":{}},"documents":{"nodes":[],"pageInfo":{}}}}`)
		}
	})
	position, _ := json.Marshal(linearPosition{Since: map[string]time.Time{"issues": since, "projects": since, "documents": since}})
	cursor := Cursor{Lane: incremental, Position: position}
	changes, cursor := linearFetch(t, l, cursor)
	if len(changes) != 1 || !cursor.More || cursor.Done {
		t.Fatal(changes, cursor)
	}
	_, cursor = linearFetch(t, l, cursor)
	_, cursor = linearFetch(t, l, cursor)
	var state linearPosition
	json.Unmarshal(cursor.Position, &state)
	if cursor.More || cursor.Done || state.Entity != 0 || !state.Since["issues"].Equal(since.Add(time.Hour)) || !state.Since["documents"].Equal(since) {
		t.Fatal(string(cursor.Position))
	}
	if filters[0] != `{"updatedAt":{"gt":"2026-03-01T11:50:00Z"}}` || len(filters) != 3 {
		t.Fatal(filters)
	}
}

func TestLinearLimits(t *testing.T) {
	reset := strconv.FormatInt(time.Now().Add(30*time.Second).UnixMilli(), 10)
	mode := "spent"
	l := testLinear(t, func(w http.ResponseWriter, r linearRequest) {
		switch mode {
		case "spent":
			w.Header().Set("X-RateLimit-Requests-Remaining", "10")
			w.Header().Set("X-RateLimit-Complexity-Remaining", "0")
			w.Header().Set("X-RateLimit-Complexity-Reset", reset)
		case "ratelimited":
			w.Header().Set("Retry-After", "45")
			w.WriteHeader(400)
			fmt.Fprint(w, `{"errors":[{"message":"Rate limit exceeded","extensions":{"code":"RATELIMITED"}}]}`)
			return
		case "unauthorized":
			w.WriteHeader(401)
			return
		case "authentication":
			w.WriteHeader(400)
			fmt.Fprint(w, `{"errors":[{"message":"bad key","extensions":{"code":"AUTHENTICATION_ERROR"}}]}`)
			return
		case "invalid":
			fmt.Fprint(w, `{"data":null,"errors":[{"message":"Cannot query field","extensions":{"code":"GRAPHQL_VALIDATION_FAILED"}}]}`)
			return
		}
		fmt.Fprint(w, `{"data":{"viewer":{"name":"Ann"},"organization":{"name":"Redwood"}}}`)
	})
	waited := func() int64 {
		t.Helper()
		wait, err := bucket.Run(t.Context(), l.limiter.redis, []string{l.limiter.key("lin_api_secret")}, 0.6, 10, 1).Int64()
		if err != nil {
			t.Fatal(err)
		}
		l.limiter.redis.FlushAll(t.Context())
		return wait
	}
	if _, err := l.Validate(t.Context(), linearKey); err != nil {
		t.Fatal(err)
	}
	if wait := waited(); wait < 28_000 || wait > 33_000 {
		t.Fatal("spent budget did not pause", wait)
	}
	mode = "ratelimited"
	_, err := l.Sync(t.Context(), linearKey, Cursor{Lane: backfill}, &page{})
	var vendor *VendorError
	if !errors.As(err, &vendor) || vendor.Status != 429 || vendor.RetryAfter != 45*time.Second || vendor.Reason != "RATELIMITED" {
		t.Fatal(err)
	}
	if wait := waited(); wait < 44_000 {
		t.Fatal("rate limit did not pause", wait)
	}
	for _, mode = range []string{"unauthorized", "authentication"} {
		if _, err := l.Validate(t.Context(), linearKey); !errors.Is(err, ErrAuth) {
			t.Fatal(mode, err)
		}
	}
	mode = "invalid"
	if _, err := l.Validate(t.Context(), linearKey); !errors.As(err, &vendor) || vendor.Status != 400 || vendor.Reason != "GRAPHQL_VALIDATION_FAILED" {
		t.Fatal(err)
	}
}

func TestLinearVerifyMissing(t *testing.T) {
	l := testLinear(t, func(w http.ResponseWriter, r linearRequest) {
		single := strings.Fields(strings.TrimPrefix(r.Query, "query($id: String!) { "))[0]
		single = strings.TrimSuffix(single, "(id:")
		switch r.Variables["id"] {
		case "live":
			fmt.Fprintf(w, `{"data":{"%s":{"id":"live","archivedAt":null,"trashed":null}}}`, single)
		case "archived":
			fmt.Fprintf(w, `{"data":{"%s":{"id":"archived","archivedAt":"2026-01-01T00:00:00Z"}}}`, single)
		case "trashed":
			fmt.Fprintf(w, `{"data":{"%s":{"id":"trashed","trashed":true}}}`, single)
		case "deleted":
			fmt.Fprint(w, `{"data":null,"errors":[{"message":"Entity not found: Issue","extensions":{"code":"INPUT_ERROR","type":"invalid input"}}]}`)
		case "invalid":
			w.WriteHeader(400)
			fmt.Fprint(w, `{"errors":[{"message":"Argument Validation Error","extensions":{"code":"INPUT_ERROR"}}]}`)
		case "down":
			w.WriteHeader(503)
		default:
			t.Error(r.Query, r.Variables)
		}
		if !strings.Contains(r.Query, "id archivedAt trashed") || !slices.Contains([]string{"issue", "project", "document"}, single) {
			t.Error(r.Query)
		}
	})
	position, _ := json.Marshal(linearPosition{Verify: []string{"issue:live", "project:archived", "document:trashed", "issue:deleted", "issue:invalid", "document:live"}})
	changes, next := linearFetch(t, l, Cursor{Lane: backfill, Position: position})
	var deleted, failed []string
	for _, change := range changes {
		if change.deleted {
			deleted = append(deleted, change.doc.ExternalID)
		} else if change.doc.Err != nil {
			failed = append(failed, change.doc.ExternalID)
		}
	}
	if !next.Done || string(next.Position) != "{}" || !slices.Equal(deleted, []string{"project:archived", "document:trashed", "issue:deleted"}) ||
		!slices.Equal(failed, []string{"issue:invalid"}) || len(changes) != 4 {
		t.Fatal(changes, string(next.Position))
	}
	position, _ = json.Marshal(linearPosition{Verify: []string{"issue:deleted", "issue:down"}})
	var outage page
	if _, err := l.Sync(t.Context(), linearKey, Cursor{Lane: backfill, Position: position}, &outage); err == nil || len(outage) != 1 {
		t.Fatal(err, outage)
	}
}

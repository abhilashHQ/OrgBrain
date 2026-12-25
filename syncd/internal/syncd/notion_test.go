package syncd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

var notionToken = json.RawMessage(`{"token":"secret"}`)

func testNotion(t *testing.T, handler http.HandlerFunc) notionConnector {
	t.Helper()
	client, _ := redisForTest(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret" || r.Header.Get("Notion-Version") != "2025-09-03" {
			t.Error("missing token or version")
		}
		handler(w, r)
	}))
	t.Cleanup(server.Close)
	return notionConnector{baseURL: server.URL, limiter: limiter{redis: client, kind: "notion"}}
}

type notionSearch struct {
	Filter      map[string]any
	Sort        map[string]string
	StartCursor string `json:"start_cursor"`
	PageSize    int    `json:"page_size"`
}

func readSearch(t *testing.T, r *http.Request) notionSearch {
	t.Helper()
	var search notionSearch
	body, _ := io.ReadAll(r.Body)
	if json.Unmarshal(body, &search) != nil || search.Filter["value"] != "page" || search.Sort["timestamp"] != "last_edited_time" ||
		search.Sort["direction"] != "descending" || search.PageSize != notionPageSize {
		t.Error("invalid search", string(body))
	}
	return search
}

func notionPageJSON(id, edited string, extra string) string {
	return fmt.Sprintf(`{"object":"page","id":%q,"url":"https://www.notion.so/%s","last_edited_time":%q,"in_trash":false,
  "properties":{"Name":{"type":"title","title":[{"plain_text":"Page "},{"plain_text":%q}]}%s}}`, id, id, edited, id, extra)
}

func notionFetch(t *testing.T, n notionConnector, cursor Cursor) (page, Cursor) {
	t.Helper()
	var changes page
	next, err := n.Sync(t.Context(), notionToken, cursor, &changes)
	if err != nil {
		t.Fatal(err)
	}
	return changes, next
}

func TestNotionValidate(t *testing.T) {
	workspace := `,"bot":{"workspace_name":"Redwood"}`
	n := testNotion(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/users/me" {
			t.Error(r.URL)
		}
		fmt.Fprintf(w, `{"object":"user","type":"bot","name":"orgbrain"%s}`, workspace)
	})
	if info := (&engine{}).describe(n); !info.Configured || info.Auth != Token || !info.Fields[0].Secret || !strings.Contains(info.Fields[0].Help, "docs/notion.md") {
		t.Fatal(info)
	}
	account, err := n.Validate(t.Context(), notionToken)
	var position notionPosition
	if err != nil || account.Label != "Redwood" || json.Unmarshal(account.IncrementalPosition, &position) != nil || time.Since(position.Since) > time.Minute {
		t.Fatal(account, err)
	}
	workspace = `,"bot":{}`
	if account, err := n.Validate(t.Context(), notionToken); err != nil || account.Label != "orgbrain" {
		t.Fatal(account, err)
	}
	workspace = ""
	if _, err := n.Validate(t.Context(), notionToken); err == nil {
		t.Fatal("accepted a person token")
	}
	if _, err := n.Validate(t.Context(), json.RawMessage(`{"token":" "}`)); !errors.Is(err, ErrAuth) {
		t.Fatal(err)
	}
}

func TestNotionBackfill(t *testing.T) {
	properties := `,"Status":{"type":"status","status":{"name":"Doing"}},"Tags":{"type":"multi_select","multi_select":[{"name":"a"},{"name":"b"}]},
  "Due":{"type":"date","date":{"start":"2026-01-01","end":"2026-01-03"}},"Owner":{"type":"people","people":[{"name":"Ann"},{"name":"Bo"}]},
  "Points":{"type":"number","number":2.5},"Done":{"type":"checkbox","checkbox":true},"Link":{"type":"url","url":"https://x.test"},
  "Notes":{"type":"rich_text","rich_text":[{"plain_text":"short"}]},"Kind":{"type":"select","select":{"name":"bug"}},
  "Empty":{"type":"select","select":null},"Formula":{"type":"formula","formula":{"string":"x"}}`
	var searches []string
	n := testNotion(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/v1/search":
			search := readSearch(t, r)
			searches = append(searches, search.StartCursor)
			if search.StartCursor == "" {
				fmt.Fprintf(w, `{"results":[%s,%s],"next_cursor":"c2","has_more":true}`,
					notionPageJSON("row", "2026-02-01T10:00:00.000Z", properties), notionPageJSON("same", "2026-01-15T00:00:00.000Z", ""))
			} else {
				fmt.Fprintf(w, `{"results":[%s],"next_cursor":null,"has_more":false}`, notionPageJSON("gone", "2026-01-01T00:00:00.000Z", ""))
			}
		case r.URL.Path == "/v1/blocks/row/children" && r.URL.Query().Get("start_cursor") == "":
			if r.URL.Query().Get("page_size") != "100" {
				t.Error(r.URL)
			}
			fmt.Fprint(w, `{"results":[
  {"id":"h","type":"heading_2","heading_2":{"rich_text":[{"plain_text":"Plan"}]}},
  {"id":"t","type":"toggle","has_children":true,"toggle":{"rich_text":[{"plain_text":"More"}]}},
  {"id":"img","type":"image","image":{"caption":[{"plain_text":"diagram"}],"type":"external","external":{"url":"https://x"}}},
  {"id":"img2","type":"image","image":{"caption":[]}},
  {"id":"sub","type":"child_page","has_children":true,"child_page":{"title":"Subpage"}}
],"next_cursor":"b2","has_more":true}`)
		case r.URL.Path == "/v1/blocks/row/children":
			fmt.Fprint(w, `{"results":[
  {"id":"c","type":"code","code":{"language":"go","rich_text":[{"plain_text":"x := 1"}]}},
  {"id":"q","type":"quote","quote":{"rich_text":[{"plain_text":"said"}]}},
  {"id":"tb","type":"table","has_children":true,"table":{}}
],"next_cursor":null,"has_more":false}`)
		case r.URL.Path == "/v1/blocks/t/children":
			fmt.Fprint(w, `{"results":[
  {"id":"d1","type":"to_do","to_do":{"checked":true,"rich_text":[{"plain_text":"ship"}]}},
  {"id":"d2","type":"to_do","to_do":{"checked":false,"rich_text":[{"plain_text":"test"}]}},
  {"id":"l","type":"bulleted_list_item","bulleted_list_item":{"rich_text":[{"plain_text":"item"}]}},
  {"id":"n","type":"numbered_list_item","numbered_list_item":{"rich_text":[{"plain_text":"step"}]}},
  {"id":"co","type":"callout","callout":{"rich_text":[{"plain_text":"note"}]}}
],"has_more":false}`)
		case r.URL.Path == "/v1/blocks/tb/children":
			fmt.Fprint(w, `{"results":[{"id":"r","type":"table_row","table_row":{"cells":[[{"plain_text":"a"}],[{"plain_text":"b"}]]}}],"has_more":false}`)
		case r.URL.Path == "/v1/blocks/gone/children":
			w.WriteHeader(404)
			fmt.Fprint(w, `{"object":"error","status":404,"code":"object_not_found"}`)
		default:
			t.Error(r.URL)
			w.WriteHeader(500)
		}
	})
	cursor := Cursor{Lane: backfill}
	var seen []string
	cursor.missing = func(_ context.Context, started time.Time, ids []string) ([]string, error) {
		if time.Since(started) > time.Minute {
			t.Error(started)
		}
		seen = ids
		return nil, nil
	}
	cursor.stored = func(_ context.Context, ids []string) (map[string]time.Time, error) {
		return map[string]time.Time{"same": time.Date(2026, 1, 15, 0, 0, 0, 0, time.UTC), "row": time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)}, nil
	}
	changes, next := notionFetch(t, n, cursor)
	if len(changes) != 1 || next.Done || next.sweep == nil || seen != nil {
		t.Fatal(changes, next)
	}
	doc := changes[0].doc
	want := "Done: true\nDue: 2026-01-01 to 2026-01-03\nKind: bug\nLink: https://x.test\nNotes: short\nOwner: Ann, Bo\nPoints: 2.5\nStatus: Doing\nTags: a, b\n\n" +
		"## Plan\nMore\n  [x] ship\n  [ ] test\n  - item\n  1. step\n  note\ndiagram\nSubpage\n```go\nx := 1\n```\n> said\n  a | b"
	if doc.ExternalID != "row" || doc.Title != "Page row" || doc.URL != "https://www.notion.so/row" || doc.Visibility != "workspace" ||
		!doc.UpdatedAt.Equal(time.Date(2026, 2, 1, 10, 0, 0, 0, time.UTC)) || doc.Body != want {
		t.Fatalf("%+v\n%s", doc, doc.Body)
	}
	next.stored = cursor.stored
	changes, next = notionFetch(t, n, next)
	if len(changes) != 1 || changes[0].doc.Err == nil || !next.Done || !slices.Equal(seen, []string{"row", "same", "gone"}) ||
		string(next.Position) != "{}" || !slices.Equal(searches, []string{"", "c2"}) {
		t.Fatal(changes, next, searches)
	}
}

func TestNotionUnreadableBlocks(t *testing.T) {
	nested := 400
	n := testNotion(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/search":
			fmt.Fprintf(w, `{"results":[%s,%s],"has_more":false}`,
				notionPageJSON("mixed", "2026-01-02T00:00:00.000Z", ""), notionPageJSON("withheld", "2026-01-01T00:00:00.000Z", ""))
		case "/v1/blocks/mixed/children":
			fmt.Fprint(w, `{"results":[
  {"id":"p1","type":"paragraph","paragraph":{"rich_text":[{"plain_text":"before"}]}},
  {"id":"ai","type":"unsupported","has_children":true,"unsupported":{}},
  {"id":"synced","type":"synced_block","has_children":true,"synced_block":{}},
  {"id":"p2","type":"paragraph","paragraph":{"rich_text":[{"plain_text":"after"}]}}
],"has_more":false}`)
		case "/v1/blocks/ai/children":
			w.WriteHeader(nested)
			fmt.Fprint(w, `{"object":"error","code":"validation_error"}`)
		case "/v1/blocks/synced/children":
			w.WriteHeader(404)
			fmt.Fprint(w, `{"object":"error","code":"object_not_found"}`)
		case "/v1/blocks/withheld/children":
			w.WriteHeader(400)
			fmt.Fprint(w, `{"object":"error","code":"validation_error"}`)
		default:
			t.Error(r.URL)
		}
	})
	changes, next := notionFetch(t, n, Cursor{Lane: backfill})
	if len(changes) != 2 || changes[0].doc.Err != nil || changes[0].doc.Body != "before\nafter" || changes[1].doc.Err == nil || !next.Done {
		t.Fatal(changes, next)
	}
	nested = 502
	if _, err := n.Sync(t.Context(), notionToken, Cursor{Lane: backfill}, &page{}); err == nil {
		t.Fatal("an outage dropped part of a page")
	}
}

func TestNotionBodyCap(t *testing.T) {
	long := strings.Repeat("é", 70<<10)
	calls := 0
	n := testNotion(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		block, _ := json.Marshal(map[string]any{"type": "paragraph", "paragraph": map[string]any{"rich_text": []map[string]string{{"plain_text": long}}}})
		fmt.Fprintf(w, `{"results":[%s],"next_cursor":"n%d","has_more":true}`, block, calls)
	})
	api, _ := n.client(notionToken)
	doc, err := api.document(t.Context(), notionPage{ID: "big"})
	if err != nil || len(doc.Body) > notionMaxBody || len(doc.Body) < notionMaxBody-4 || !utf8.ValidString(doc.Body) || calls != 2 || doc.Title != "Untitled" {
		t.Fatal(len(doc.Body), calls, err)
	}
}

func TestNotionIncremental(t *testing.T) {
	since := time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)
	var trash []bool
	n := testNotion(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/search":
			search := readSearch(t, r)
			inTrash := search.Filter["in_trash"] == true
			trash = append(trash, inTrash)
			if inTrash {
				fmt.Fprintf(w, `{"results":[%s],"next_cursor":"more","has_more":true}`,
					strings.Replace(notionPageJSON("trashed", "2026-03-01T12:30:00.000Z", ""), `"in_trash":false`, `"in_trash":true`, 1))
				return
			}
			// The overlap keeps a page edited 5 minutes before the cursor and stops at the first older one.
			fmt.Fprintf(w, `{"results":[%s,%s,%s],"next_cursor":"never","has_more":true}`,
				notionPageJSON("new", "2026-03-01T13:00:00.000Z", ""), notionPageJSON("overlap", "2026-03-01T11:55:00.000Z", ""),
				notionPageJSON("old", "2026-03-01T11:40:00.000Z", ""))
		case "/v1/blocks/new/children", "/v1/blocks/overlap/children":
			fmt.Fprint(w, `{"results":[],"has_more":false}`)
		default:
			t.Error(r.URL)
			w.WriteHeader(500)
		}
	})
	position, _ := json.Marshal(notionPosition{Since: since})
	changes, next := notionFetch(t, n, Cursor{Lane: incremental, Position: position})
	if len(changes) != 2 || changes[0].doc.ExternalID != "new" || changes[1].doc.ExternalID != "overlap" || !next.More || next.Done || next.sweep == nil {
		t.Fatal(changes, next)
	}
	changes, next = notionFetch(t, n, next)
	var state notionPosition
	json.Unmarshal(next.Position, &state)
	if len(changes) != 1 || !changes[0].deleted || changes[0].doc.ExternalID != "trashed" || !next.More || state.Next != "more" {
		t.Fatal(changes, string(next.Position))
	}
	// The trash listing has more pages, but this one ends below the cutoff.
	n2 := testNotion(t, func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `{"results":[%s],"next_cursor":"x","has_more":true}`,
			strings.Replace(notionPageJSON("older", "2026-02-01T00:00:00.000Z", ""), `"in_trash":false`, `"in_trash":true`, 1))
	})
	changes, next = notionFetch(t, n2, next)
	state = notionPosition{}
	json.Unmarshal(next.Position, &state)
	if len(changes) != 0 || next.More || !state.Since.Equal(time.Date(2026, 3, 1, 13, 0, 0, 0, time.UTC)) || state.Next != "" || state.Trash {
		t.Fatal(changes, string(next.Position))
	}
	if !slices.Equal(trash, []bool{false, true}) {
		t.Fatal(trash)
	}
}

func TestNotionErrors(t *testing.T) {
	status := 429
	n := testNotion(t, func(w http.ResponseWriter, r *http.Request) {
		if status == 429 {
			w.Header().Set("Retry-After", "30")
		}
		w.WriteHeader(status)
		fmt.Fprint(w, `{"object":"error","code":"rate_limited"}`)
	})
	_, err := n.Sync(t.Context(), notionToken, Cursor{Lane: backfill}, &page{})
	var vendor *VendorError
	if !errors.As(err, &vendor) || vendor.Status != 429 || vendor.RetryAfter != 30*time.Second || retryDelay(err, 0) != 30*time.Second {
		t.Fatal(err)
	}
	// The whole token waits, not just the failed lane.
	wait, err := bucket.Run(t.Context(), n.limiter.redis, []string{n.limiter.key("secret")}, 3, 6, 1).Int64()
	if err != nil || wait < 29_000 {
		t.Fatal(wait, err)
	}
	n.limiter.redis.FlushAll(t.Context())
	status = 401
	if _, err := n.Validate(t.Context(), notionToken); !errors.Is(err, ErrAuth) {
		t.Fatal(err)
	}
	status = 529
	if _, err := n.Validate(t.Context(), notionToken); !errors.As(err, &vendor) || vendor.Status != 429 || vendor.RetryAfter != time.Minute {
		t.Fatal(err)
	}
}

func TestNotionVerifyMissing(t *testing.T) {
	var fetched []string
	n := testNotion(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/search":
			fmt.Fprintf(w, `{"results":[%s],"has_more":false}`, notionPageJSON("listed", "2026-01-01T00:00:00.000Z", ""))
			return
		case "/v1/blocks/listed/children":
			fmt.Fprint(w, `{"results":[],"has_more":false}`)
			return
		}
		id := strings.TrimPrefix(r.URL.Path, "/v1/pages/")
		fetched = append(fetched, id)
		switch id {
		case "live":
			fmt.Fprint(w, notionPageJSON("live", "2026-01-01T00:00:00.000Z", ""))
		case "trashed":
			fmt.Fprint(w, strings.Replace(notionPageJSON("trashed", "2026-01-01T00:00:00.000Z", ""), `"in_trash":false`, `"in_trash":true`, 1))
		case "archived":
			fmt.Fprint(w, `{"object":"page","id":"archived","archived":true}`)
		case "unshared":
			w.WriteHeader(404)
			fmt.Fprint(w, `{"object":"error","status":404,"code":"object_not_found"}`)
		case "forbidden":
			w.WriteHeader(403)
			fmt.Fprint(w, `{"object":"error","status":403,"code":"restricted_resource"}`)
		case "flaky":
			w.WriteHeader(502)
		default:
			t.Error(r.URL)
		}
	})
	missing := []string{"live", "trashed", "archived", "unshared", "forbidden"}
	cursor := Cursor{Lane: backfill}
	cursor.missing = func(context.Context, time.Time, []string) ([]string, error) { return missing, nil }
	changes, next := notionFetch(t, n, cursor)
	if len(changes) != 1 || next.Done || len(fetched) != 0 {
		t.Fatal(changes, next, fetched)
	}
	changes, next = notionFetch(t, n, next)
	var deleted, failed []string
	for _, change := range changes {
		if change.deleted {
			deleted = append(deleted, change.doc.ExternalID)
		} else if change.doc.Err != nil {
			failed = append(failed, change.doc.ExternalID)
		}
	}
	if !next.Done || string(next.Position) != "{}" || !slices.Equal(deleted, []string{"trashed", "archived", "unshared"}) ||
		!slices.Equal(failed, []string{"forbidden"}) || len(changes) != 4 {
		t.Fatal(changes, string(next.Position))
	}
	// An outage fails the page, so none of its deletes commit and the batch is checked again.
	position, _ := json.Marshal(notionPosition{Verify: []string{"unshared", "flaky", "live"}})
	var changes2 page
	if _, err := n.Sync(t.Context(), notionToken, Cursor{Lane: backfill, Position: position}, &changes2); err == nil {
		t.Fatal("outage verified")
	}
	if len(changes2) != 1 || !changes2[0].deleted {
		t.Fatal(changes2)
	}
	// More than one batch keeps the rest for the next page.
	pending := make([]string, verifyBatch+1)
	checked := 0
	err := verifyMissing(t.Context(), &pending, &page{}, func(context.Context, string) (bool, error) {
		checked++
		return false, nil
	})
	if err != nil || checked != verifyBatch || len(pending) != 1 {
		t.Fatal(err, checked, pending)
	}
}

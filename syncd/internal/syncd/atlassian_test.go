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
	"testing"
	"time"
	"unicode/utf8"
)

var atlassianCreds = json.RawMessage(`{"site":"https://Redwood.atlassian.net/","email":"ann@redwood.test","token":"secret"}`)
var bothProducts = json.RawMessage(`{"products":["jira","confluence"]}`)
var jiraOnly = json.RawMessage(`{"products":["jira"]}`)
var confluenceOnly = json.RawMessage(`{"products":["confluence"]}`)

const atlassianMe = `{"accountId":"a1","displayName":"Ann","timeZone":"America/New_York"}`

// testAtlassian answers /myself itself. Handlers see every other request.
func testAtlassian(t *testing.T, handler http.HandlerFunc) atlassianConnector {
	t.Helper()
	client, _ := redisForTest(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if email, token, ok := r.BasicAuth(); !ok || email != "ann@redwood.test" || token != "secret" {
			t.Error("missing basic auth")
		}
		if r.URL.Path == "/rest/api/3/myself" {
			fmt.Fprint(w, atlassianMe)
			return
		}
		handler(w, r)
	}))
	t.Cleanup(server.Close)
	return atlassianConnector{baseURL: server.URL, limiter: limiter{redis: client, kind: "atlassian"}}
}

func atlassianFetch(t *testing.T, a atlassianConnector, cursor Cursor) (page, Cursor, atlassianPosition) {
	t.Helper()
	// Tests make more requests than the burst allows.
	a.limiter.redis.FlushAll(t.Context())
	var changes page
	next, err := a.Sync(t.Context(), atlassianCreds, cursor, &changes)
	if err != nil {
		t.Fatal(err)
	}
	var state atlassianPosition
	if err := json.Unmarshal(next.Position, &state); err != nil {
		t.Fatal(err)
	}
	return changes, next, state
}

type jiraSearch struct {
	JQL, NextPageToken, Expand string
	MaxResults                 int
	Fields                     []string
}

func readJQL(t *testing.T, r *http.Request) jiraSearch {
	t.Helper()
	var search jiraSearch
	if r.Method != http.MethodPost || r.URL.Path != "/rest/api/3/search/jql" || json.NewDecoder(r.Body).Decode(&search) != nil ||
		search.MaxResults != jiraPageSize || len(search.Fields) != 11 {
		t.Error("invalid search", r.Method, r.URL, search)
	}
	return search
}

func jiraIssueJSON(key, extra string) string {
	return fmt.Sprintf(`{"id":"1","key":%q,"fields":{"summary":"About %s","updated":"2026-03-01T12:00:00.000+0000"%s}}`, key, key, extra)
}

func confluenceJSON(id, status, body string) string {
	encoded, _ := json.Marshal(body)
	return fmt.Sprintf(`{"id":%q,"status":%q,"title":"Page %s","spaceId":"7","version":{"createdAt":"2026-03-01T12:00:00.000Z"},
  "body":{"storage":{"representation":"storage","value":%s}},"_links":{"webui":"/spaces/ENG/pages/%s"}}`, id, status, id, encoded, id)
}

func split(changes page) (saved, deleted, failed []string) {
	for _, change := range changes {
		switch {
		case change.deleted:
			deleted = append(deleted, change.doc.ExternalID)
		case change.doc.Err != nil:
			failed = append(failed, change.doc.ExternalID)
		default:
			saved = append(saved, change.doc.ExternalID)
		}
	}
	return
}

func TestAtlassianSite(t *testing.T) {
	for _, value := range []string{"https://redwood.atlassian.net", " https://Redwood.Atlassian.net// "} {
		if site, err := atlassianSite(value); err != nil || site != "https://redwood.atlassian.net" {
			t.Error(value, site, err)
		}
	}
	for _, value := range []string{"", "redwood.atlassian.net", "http://redwood.atlassian.net", "https://atlassian.net", "https://evil.test",
		"https://redwood.atlassian.net.evil.test", "https://evil.test/.atlassian.net", "https://evil.test#.atlassian.net", "https://evil.test?.atlassian.net",
		"https://user@redwood.atlassian.net", "https://redwood.atlassian.net:8443", "https://a.b.atlassian.net", "https://redwood.atlassian.net/wiki"} {
		if site, err := atlassianSite(value); err == nil {
			t.Error("accepted", value, site)
		}
	}
}

func TestAtlassianValidate(t *testing.T) {
	jira, confluence := 200, 200
	a := testAtlassian(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.RequestURI() {
		case "/rest/api/3/project/search":
			w.WriteHeader(jira)
		case "/wiki/api/v2/spaces?limit=1":
			w.WriteHeader(confluence)
		default:
			t.Error(r.URL)
		}
		fmt.Fprint(w, `{}`)
	})
	info := (&engine{}).describe(a)
	if !info.Configured || info.Auth != Token || len(info.Fields) != 3 || info.Fields[0].Secret || !info.Fields[2].Secret || !slices.Equal(info.Scopes, []string{"workspace"}) {
		t.Fatal(info)
	}
	validate := func() (AccountInfo, atlassianConfig, error) {
		a.limiter.redis.FlushAll(t.Context())
		account, err := a.Validate(t.Context(), atlassianCreds)
		var config atlassianConfig
		json.Unmarshal(account.Config, &config)
		return account, config, err
	}
	account, config, err := validate()
	var position atlassianPosition
	if err != nil || account.Label != "redwood.atlassian.net" || config.AccountID != "a1" || config.TimeZone != "America/New_York" ||
		!slices.Equal(config.Products, atlassianProducts) || config.Note != "jira and confluence enabled" ||
		json.Unmarshal(account.IncrementalPosition, &position) != nil || len(position.Since) != 2 || time.Since(position.Since["jira"]) > time.Minute {
		t.Fatal(account, config, err)
	}
	confluence = 404
	if _, config, err := validate(); err != nil || !slices.Equal(config.Products, []string{"jira"}) || config.Note != "jira enabled, confluence unavailable (status 404)" {
		t.Fatal(config, err)
	}
	jira = 403
	if _, _, err := validate(); err == nil {
		t.Fatal("connected with no product")
	}
	confluence = 200
	if _, config, err := validate(); err != nil || config.Note != "confluence enabled, jira unavailable (status 403)" {
		t.Fatal(config, err)
	}
	jira = 502
	if _, _, err := validate(); err == nil {
		t.Fatal("an outage disabled a product")
	}
	for _, creds := range []string{`{"site":"https://evil.test","email":"a","token":"b"}`, `{"site":"https://x.atlassian.net","email":" ","token":"b"}`, `{}`} {
		if _, err := a.Validate(t.Context(), json.RawMessage(creds)); err == nil {
			t.Fatal("accepted", creds)
		}
	}
}

func TestADFText(t *testing.T) {
	for source, want := range map[string]string{
		`null`:         "",
		`"plain text"`: "plain text",
		`{"type":"doc","content":[
  {"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"Plan"}]},
  {"type":"paragraph","content":[{"type":"text","text":"Ask "},{"type":"mention","attrs":{"id":"1","text":"@Bo Li"}},{"type":"text","text":" about "},
    {"type":"text","text":"the doc","marks":[{"type":"link","attrs":{"href":"https://x.test"}}]},{"type":"hardBreak"},{"type":"inlineCard","attrs":{"url":"https://card.test"}}]},
  {"type":"paragraph","content":[]}]}`: "## Plan\nAsk @Bo Li about the doc\nhttps://card.test",
		`{"type":"doc","content":[{"type":"bulletList","content":[
  {"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"one"}]},
    {"type":"orderedList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"a"}]}]},{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"b"}]}]}]}]},
  {"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"two"}]}]}]}]}`: "- one\n  1. a\n  2. b\n- two",
		`{"type":"codeBlock","attrs":{"language":"go"},"content":[{"type":"text","text":"if x {\n\ty()\n}"}]}`: "```go\nif x {\n\ty()\n}\n```",
		`{"type":"table","content":[
  {"type":"tableRow","content":[{"type":"tableHeader","content":[{"type":"paragraph","content":[{"type":"text","text":"k"}]}]},{"type":"tableHeader","content":[{"type":"paragraph","content":[{"type":"text","text":"v"}]}]}]},
  {"type":"tableRow","content":[{"type":"tableCell","content":[]},{"type":"tableCell","content":[{"type":"paragraph","content":[{"type":"text","text":"1"}]},{"type":"paragraph","content":[{"type":"text","text":"2"}]}]}]}]}`: "k | v\n | 1 2",
		`{"type":"futureNode","content":[{"type":"alsoNew","content":[{"type":"text","text":"kept"}]}]}`:                                                                                                                "kept",
		`{"type":"taskList","content":[{"type":"taskItem","attrs":{"state":"DONE"},"content":[{"type":"text","text":"ship"}]},{"type":"taskItem","attrs":{"state":"TODO"},"content":[{"type":"text","text":"test"}]}]}`: "[x] ship\n[ ] test",
		`{"type":"paragraph","content":[{"type":"status","attrs":{"text":"LIVE"}},{"type":"text","text":" "},{"type":"date","attrs":{"timestamp":"1767225600000"}},{"type":"emoji","attrs":{"shortName":":tada:"}}]}`:   "LIVE 2026-01-01:tada:",
	} {
		var node adfNode
		if err := json.Unmarshal([]byte(source), &node); err != nil || node.text() != want {
			t.Errorf("%s\ngot  %q\nwant %q %v", source, node.text(), want, err)
		}
	}
}

func TestStorageText(t *testing.T) {
	for source, want := range map[string]string{
		"": "",
		"<h1>Runbook</h1>\n  <p>Call&nbsp;<strong>Ann</strong> &amp; <a href=\"https://x\">Bo</a><br/>now</p><hr/>":                            "# Runbook\nCall\u00a0Ann & Bo\nnow",
		"<ul>\n <li>one<ol><li><p>a</p></li><li>b</li></ol></li>\n <li><p>two</p></li></ul>":                                                   "- one\n  1. a\n  2. b\n- two",
		"<table><colgroup><col/></colgroup><tbody>\n<tr><th>k</th> <th>v</th></tr><tr><td></td><td><p>1</p><p>2</p></td></tr></tbody></table>": "k | v\n | 1 2",
		`<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">go</ac:parameter><ac:parameter ac:name="title">t</ac:parameter>
  <ac:plain-text-body><![CDATA[if a < b {
	c()
}]]></ac:plain-text-body></ac:structured-macro>`: "```go\nif a < b {\n\tc()\n}\n```",
		`<p>see <ac:structured-macro ac:name="jira"><ac:parameter ac:name="key">ENG-1</ac:parameter></ac:structured-macro>this</p>`:                                                           "see this",
		`<ac:structured-macro ac:name="info"><ac:parameter ac:name="icon">false</ac:parameter><ac:rich-text-body><p>careful</p></ac:rich-text-body></ac:structured-macro>`:                    "careful",
		`<ac:structured-macro ac:name="html"><ac:plain-text-body><![CDATA[raw body]]></ac:plain-text-body></ac:structured-macro>`:                                                             "raw body",
		`<p><ac:link><ri:page ri:content-title="Home"/></ac:link> <ac:link><ri:page ri:content-title="X"/><ac:plain-text-link-body><![CDATA[label]]></ac:plain-text-link-body></ac:link></p>`: "Home label",
		`<ac:task-list><ac:task><ac:task-id>9</ac:task-id><ac:task-status>complete</ac:task-status><ac:task-body><span>ship</span></ac:task-body></ac:task></ac:task-list>`:                   "[x] ship",
		`<ac:image><ri:attachment ri:filename="a.png"/></ac:image><p>after</p>`:                                                                                                               "after",
	} {
		if got, err := storageText(source); err != nil || got != want {
			t.Errorf("%s\ngot  %q\nwant %q %v", source, got, want, err)
		}
	}
	if _, err := storageText("<p>open"); err == nil {
		t.Error("accepted a truncated body")
	}
}

func TestJiraBackfill(t *testing.T) {
	doc := func(text string) string {
		return `{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"` + text + `"}]}]}`
	}
	var tokens []string
	a := testAtlassian(t, func(w http.ResponseWriter, r *http.Request) {
		if key, ok := strings.CutSuffix(strings.TrimPrefix(r.URL.Path, "/rest/api/3/issue/"), "/comment"); ok {
			switch {
			case key == "ENG-3":
				w.WriteHeader(403)
			case key == "ENG-4":
				fmt.Fprint(w, `{"total":1,"comments":[{"author":{"displayName":"Di"},"body":"all of them"}]}`)
			case r.URL.Query().Get("startAt") == "0":
				fmt.Fprintf(w, `{"total":2,"comments":[{"author":{"displayName":"Late"},"created":"2026-02-02T00:00:00.000+0000","body":%s}]}`, doc("second"))
			default:
				fmt.Fprintf(w, `{"total":2,"comments":[{"author":{"displayName":"Early"},"created":"2026-02-01T00:00:00.000-0500","body":%s}]}`, doc("first"))
			}
			return
		}
		search := readJQL(t, r)
		tokens = append(tokens, search.NextPageToken)
		if search.JQL != "project is not EMPTY ORDER BY updated ASC" || search.Expand != "" {
			t.Error(search)
		}
		if search.NextPageToken == "" {
			fmt.Fprintf(w, `{"nextPageToken":"p2","issues":[%s,{"key":"ENG-2","fields":{"summary":["not a string"]}},%s]}`,
				jiraIssueJSON("ENG-1", `,"description":`+doc("broken")+`,"issuetype":{"name":"Bug"},"status":{"name":"Open"},"priority":{"name":"High"},
  "labels":["a","b"],"assignee":{"displayName":"Bo"},"reporter":{"displayName":"Cy"},"project":{"name":"Engine"},"comment":{"total":2,"comments":[]}`),
				jiraIssueJSON("ENG-3", `,"assignee":null,"description":null,"comment":{"total":30,"comments":[]}`))
			return
		}
		fmt.Fprintf(w, `{"isLast":true,"issues":[%s]}`, jiraIssueJSON("ENG-4", `,"comment":{"total":20,"comments":[{}`+strings.Repeat(",{}", 19)+`]}`))
	})
	var seen []string
	missing := func(_ context.Context, started time.Time, ids []string) ([]string, error) {
		seen = ids
		return []string{"jira:OLD-1", "confluence:1"}, nil
	}
	changes, next, _ := atlassianFetch(t, a, Cursor{Lane: backfill, Config: jiraOnly, missing: missing})
	saved, _, failed := split(changes)
	// A malformed issue and one with unreadable comments are noted, the page goes on.
	if !slices.Equal(saved, []string{"jira:ENG-1"}) || !slices.Equal(failed, []string{"jira:ENG-2", "jira:ENG-3"}) || next.Done || next.More {
		t.Fatal(saved, failed, next)
	}
	got := changes[0].doc
	want := "type: Bug | status: Open | priority: High | labels: a, b | assignee: Bo | reporter: Cy | project: Engine\n\nbroken\n\nEarly: first\n\nLate: second"
	if got.Body != want || got.Title != "ENG-1 About ENG-1" || got.URL != "https://redwood.atlassian.net/browse/ENG-1" || got.Source != "jira" ||
		got.Author != "Cy" || got.Visibility != "workspace" || !got.UpdatedAt.Equal(time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)) {
		t.Fatalf("%+v", got)
	}
	next.missing = missing
	changes, next, state := atlassianFetch(t, a, next)
	if changes[0].doc.Body != "Di: all of them" {
		t.Fatal(changes)
	}
	if next.Done || !slices.Equal(tokens, []string{"", "p2"}) || !slices.Equal(seen, []string{"jira:ENG-1", "jira:ENG-2", "jira:ENG-3", "jira:ENG-4"}) ||
		!slices.Equal(state.Verify, []string{"jira:OLD-1"}) {
		t.Fatal(next, tokens, seen, state)
	}
}

func TestJiraEndlessTokens(t *testing.T) {
	for name, tokens := range map[string][]string{"repeated token": {"p", "p"}, "no new issues": {"p", "q"}} {
		calls := 0
		a := testAtlassian(t, func(w http.ResponseWriter, r *http.Request) {
			key := "ENG-1"
			if name == "repeated token" {
				key = fmt.Sprintf("ENG-%d", calls+1)
			}
			fmt.Fprintf(w, `{"nextPageToken":%q,"issues":[%s]}`, tokens[calls], jiraIssueJSON(key, ""))
			calls++
		})
		_, next, _ := atlassianFetch(t, a, Cursor{Lane: backfill, Config: jiraOnly})
		changes, next, _ := atlassianFetch(t, a, next)
		_, _, failed := split(changes)
		var note syncNote
		if !next.Done || !slices.Equal(failed, []string{"jira:search"}) || !errors.As(changes[1].doc.Err, &note) {
			t.Fatal(name, changes, next)
		}
	}
}

func TestAtlassianIncremental(t *testing.T) {
	var jql, cql string
	a := testAtlassian(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/rest/api/3/search/jql":
			search := readJQL(t, r)
			jql = search.JQL
			if search.Expand != "changelog" {
				t.Error(search)
			}
			moved := strings.Replace(jiraIssueJSON("NEW-5", ""), `"id":"1"`, `"changelog":{"histories":[{"items":[{"field":"status","fromString":"Open"}]},
  {"items":[{"field":"Key","fromString":"ENG-1","toString":"NEW-5"}]},{"items":[{"field":"Key","fromString":"NEW-5","toString":"ENG-1"}]}]}`, 1)
			fmt.Fprintf(w, `{"issues":[%s]}`, moved)
		case "/wiki/rest/api/content/search":
			cql = r.URL.Query().Get("cql")
			if r.URL.Query().Get("cursor") == "" {
				if r.URL.Query().Get("expand") != "version" {
					t.Error(r.URL)
				}
				// Page 9 changed before the window and must not be fetched.
				fmt.Fprint(w, `{"results":[{"id":"9","type":"page","version":{"when":"2026-03-01T03:19:00.000Z"}},
  {"id":"1","type":"page","version":{"when":"2026-02-28T22:25:00.000-05:00"}},{"id":"2","type":"page"},{"id":"3","type":"blogpost"}],
  "_links":{"next":"/rest/api/content/search?cql=x&cursor=c%2B2"}}`)
				return
			}
			if r.URL.Query().Get("cursor") != "c+2" {
				t.Error(r.URL)
			}
			fmt.Fprint(w, `{"results":[{"id":"4","type":"page"},{"id":"5","type":"page"}],"_links":{}}`)
		case "/wiki/api/v2/pages/1":
			if r.URL.Query().Get("body-format") != "storage" {
				t.Error(r.URL)
			}
			fmt.Fprint(w, confluenceJSON("1", "current", "<p>hi</p>"))
		case "/wiki/api/v2/pages/2":
			fmt.Fprint(w, confluenceJSON("2", "trashed", ""))
		case "/wiki/api/v2/blogposts/3":
			fmt.Fprint(w, confluenceJSON("3", "deleted", ""))
		case "/wiki/api/v2/pages/4":
			w.WriteHeader(403)
		case "/wiki/api/v2/pages/5":
			w.WriteHeader(404)
		case "/wiki/api/v2/spaces/7":
			fmt.Fprint(w, `{"id":"7","name":"Engineering"}`)
		default:
			t.Error(r.URL)
		}
	})
	// 03:30 UTC is still the previous evening in New York.
	since := time.Date(2026, 3, 1, 3, 30, 40, 0, time.UTC)
	position, _ := json.Marshal(atlassianPosition{Since: map[string]time.Time{"jira": since, "confluence": since}})
	changes, next, state := atlassianFetch(t, a, Cursor{Lane: incremental, Position: position, Config: bothProducts})
	saved, deleted, _ := split(changes)
	if jql != `updated >= "2026/02/28 22:20" ORDER BY updated ASC` || !slices.Equal(saved, []string{"jira:NEW-5"}) ||
		!slices.Equal(deleted, []string{"jira:ENG-1"}) || !next.More || state.Step != "confluence" {
		t.Fatal(jql, saved, deleted, next, state)
	}
	changes, next, _ = atlassianFetch(t, a, next)
	saved, deleted, _ = split(changes)
	if cql != `type in (page, blogpost) and lastmodified >= "2026/02/28 15:20"` || !slices.Equal(saved, []string{"confluence:1"}) ||
		!slices.Equal(deleted, []string{"confluence:2", "confluence:3"}) || !next.More {
		t.Fatal(cql, saved, deleted, next)
	}
	doc := changes[0].doc
	if doc.Body != "Engineering\n\nhi" || doc.Source != "confluence" || doc.URL != "https://redwood.atlassian.net/wiki/spaces/ENG/pages/1" {
		t.Fatalf("%+v", doc)
	}
	changes, next, state = atlassianFetch(t, a, next)
	_, deleted, failed := split(changes)
	newest := time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)
	if !slices.Equal(failed, []string{"confluence:4"}) || !slices.Equal(deleted, []string{"confluence:5"}) || next.More || next.sweep == nil ||
		!state.Since["jira"].Equal(newest) || !state.Since["confluence"].Equal(newest) || state.Step != "" || state.Seen != nil {
		t.Fatal(changes, next, state)
	}
}

func TestConfluenceBackfill(t *testing.T) {
	spaces := 0
	a := testAtlassian(t, func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		switch r.URL.Path {
		case "/wiki/api/v2/pages":
			if query.Get("body-format") != "storage" || query.Get("limit") != "100" {
				t.Error(r.URL)
			}
			if query.Get("cursor") == "" {
				w.Header().Set("Link", `<https://evil.test/wiki/api/v2/pages?limit=1&cursor=n%3D%3D>; rel="next", <https://x>; rel="base"`)
				fmt.Fprintf(w, `{"results":[%s,%s,{"id":"3","title":7},%s],"_links":{"base":"https://docs.test/wiki"}}`,
					confluenceJSON("1", "current", "<p>"+strings.Repeat("é", 150<<10)+"</p>"), confluenceJSON("2", "current", "<p>broken"), confluenceJSON("4", "trashed", ""))
				return
			}
			if query.Get("cursor") != "n==" {
				t.Error(r.URL)
			}
			fmt.Fprintf(w, `{"results":[%s]}`, confluenceJSON("5", "current", "x"))
		case "/wiki/api/v2/blogposts":
			fmt.Fprintf(w, `{"results":[%s]}`, confluenceJSON("6", "current", "blog"))
		case "/wiki/api/v2/spaces/7":
			spaces++
			w.WriteHeader(403)
		default:
			t.Error(r.URL)
		}
	})
	changes, next, _ := atlassianFetch(t, a, Cursor{Lane: backfill, Config: confluenceOnly})
	saved, deleted, failed := split(changes)
	if !slices.Equal(saved, []string{"confluence:1"}) || !slices.Equal(failed, []string{"confluence:2", "confluence:3"}) || !slices.Equal(deleted, []string{"confluence:4"}) {
		t.Fatal(saved, deleted, failed)
	}
	doc := changes[0].doc
	if len(doc.Body) > 200<<10 || len(doc.Body) < 200<<10-4 || !utf8.ValidString(doc.Body) || doc.URL != "https://docs.test/wiki/spaces/ENG/pages/1" || spaces != 1 {
		t.Fatal(len(doc.Body), doc.URL, spaces)
	}
	_, next, state := atlassianFetch(t, a, next)
	if next.Done || state.Step != "blogposts" {
		t.Fatal(next, state)
	}
	changes, next, _ = atlassianFetch(t, a, next)
	if saved, _, _ := split(changes); !slices.Equal(saved, []string{"confluence:6"}) || !next.Done || string(next.Position) != "{}" {
		t.Fatal(saved, next)
	}
}

func TestAtlassianProductsFailApart(t *testing.T) {
	a := testAtlassian(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/rest/api/3/search/jql":
			w.WriteHeader(403)
		case "/wiki/api/v2/pages", "/wiki/rest/api/content/search":
			fmt.Fprint(w, `{"results":[]}`)
		case "/wiki/api/v2/blogposts":
			fmt.Fprint(w, `<html>maintenance</html>`)
		default:
			t.Error(r.URL)
		}
	})
	missing := func(context.Context, time.Time, []string) ([]string, error) {
		return []string{"jira:A-1", "confluence:1"}, nil
	}
	cursor := Cursor{Lane: backfill, Config: bothProducts}
	var failed []string
	for range 3 {
		cursor.missing = missing
		changes, next, _ := atlassianFetch(t, a, cursor)
		_, _, skipped := split(changes)
		failed = append(failed, skipped...)
		cursor = next
	}
	// Neither listing finished, so no doc of either product is up for deletion.
	if !cursor.Done || !slices.Equal(failed, []string{"jira:jira", "confluence:blogposts"}) {
		t.Fatal(cursor, failed)
	}
	since := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	position, _ := json.Marshal(atlassianPosition{Since: map[string]time.Time{"jira": since, "confluence": since}})
	_, next, state := atlassianFetch(t, a, Cursor{Lane: incremental, Position: position, Config: bothProducts})
	if !next.More || state.Step != "confluence" || !state.Since["jira"].Equal(since) {
		t.Fatal(next, state)
	}
}

func TestAtlassianVerifyMissing(t *testing.T) {
	probe := 200
	a := testAtlassian(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/rest/api/3/project/search":
			fmt.Fprint(w, `{}`)
		case "/wiki/api/v2/spaces":
			w.WriteHeader(probe)
			fmt.Fprint(w, `{}`)
		case "/rest/api/3/issue/LIVE-1":
			fmt.Fprint(w, `{"key":"LIVE-1"}`)
		case "/rest/api/3/issue/MOVED-1":
			fmt.Fprint(w, `{"key":"NEW-1"}`)
		case "/rest/api/3/issue/SECRET-1":
			w.WriteHeader(403)
		case "/rest/api/3/issue/ODD-1":
			fmt.Fprint(w, `<html>`)
		case "/rest/api/3/issue/FLAKY-1":
			w.WriteHeader(502)
		case "/wiki/api/v2/pages/1", "/wiki/api/v2/blogposts/2":
			fmt.Fprint(w, confluenceJSON("1", "current", ""))
		case "/wiki/api/v2/pages/3":
			fmt.Fprint(w, confluenceJSON("3", "trashed", ""))
		default:
			w.WriteHeader(404)
		}
	})
	verify := func(ids ...string) Cursor {
		position, _ := json.Marshal(atlassianPosition{Verify: ids})
		return Cursor{Lane: backfill, Position: position, Config: bothProducts}
	}
	changes, next, _ := atlassianFetch(t, a, verify("confluence:1", "confluence:2", "confluence:3", "confluence:4"))
	if saved, deleted, failed := split(changes); !next.Done || saved != nil || failed != nil || !slices.Equal(deleted, []string{"confluence:3", "confluence:4"}) {
		t.Fatal(saved, deleted, failed)
	}
	changes, next, _ = atlassianFetch(t, a, verify("jira:GONE-1", "jira:LIVE-1", "jira:MOVED-1", "jira:ODD-1", "jira:SECRET-1"))
	if _, deleted, failed := split(changes); !next.Done || !slices.Equal(deleted, []string{"jira:GONE-1", "jira:MOVED-1"}) || !slices.Equal(failed, []string{"jira:ODD-1", "jira:SECRET-1"}) {
		t.Fatal(deleted, failed)
	}
	a.limiter.redis.FlushAll(t.Context())
	if _, err := a.Sync(t.Context(), atlassianCreds, verify("jira:GONE-1", "jira:FLAKY-1"), &page{}); err == nil {
		t.Fatal("an outage verified")
	}
	// With Confluence gone from the account every page answers 404. That proves nothing.
	probe = 404
	changes, next, _ = atlassianFetch(t, a, verify("confluence:4", "jira:GONE-1"))
	if _, deleted, failed := split(changes); !next.Done || !slices.Equal(deleted, []string{"jira:GONE-1"}) || !slices.Equal(failed, []string{"confluence:relisting"}) {
		t.Fatal(deleted, failed)
	}
}

func TestAtlassianErrors(t *testing.T) {
	status, header, value := 429, "Retry-After", "30"
	a := testAtlassian(t, func(w http.ResponseWriter, r *http.Request) {
		if header != "" {
			w.Header().Set(header, value)
		}
		w.WriteHeader(status)
		fmt.Fprint(w, `{"issues":[]}`)
	})
	sync := func() error {
		a.limiter.redis.FlushAll(t.Context())
		_, err := a.Sync(t.Context(), atlassianCreds, Cursor{Lane: backfill, Config: jiraOnly}, &page{})
		return err
	}
	throttled := func(least, most time.Duration) {
		t.Helper()
		var vendor *VendorError
		if err := sync(); !errors.As(err, &vendor) || vendor.Status != 429 || vendor.RetryAfter < least || vendor.RetryAfter > most {
			t.Fatal(err, vendor)
		}
		// Both products share the bucket of the site and email, so the whole connection waits.
		key := a.limiter.key("https://redwood.atlassian.net ann@redwood.test")
		wait, err := bucket.Run(t.Context(), a.limiter.redis, []string{key}, 5, 10, 1).Int64()
		if err != nil || wait < least.Milliseconds()-1000 {
			t.Fatal(wait, err)
		}
	}
	throttled(30*time.Second, 30*time.Second)
	status = 503
	throttled(30*time.Second, 30*time.Second)
	status, header, value = 429, "X-RateLimit-Reset", time.Now().Add(5*time.Minute).UTC().Format("2006-01-02T15:04Z")
	throttled(3*time.Minute, 5*time.Minute)
	header = ""
	throttled(time.Minute, time.Minute)
	status = 503
	var vendor *VendorError
	if err := sync(); !errors.As(err, &vendor) || vendor.Status != 503 {
		t.Fatal(err)
	}
	status = 401
	if err := sync(); !errors.Is(err, ErrAuth) {
		t.Fatal(err)
	}
	// Jira answers a revoked token with an empty anonymous result.
	status, header, value = 200, "X-Seraph-LoginReason", "AUTHENTICATED_FAILED"
	if err := sync(); !errors.Is(err, ErrAuth) {
		t.Fatal(err)
	}
}

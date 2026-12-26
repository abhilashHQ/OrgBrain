package syncd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

const (
	jiraPageSize       = 50
	confluencePageSize = 100
	// Search embeds at most this many comments, and its total may count only those.
	jiraEmbeddedComments = 20
	// Each changed page costs a request of its own.
	confluenceChangedSize = 25
)

// Confluence does not say which time zone it reads CQL dates in. Written in the last zone to reach it, a date is never
// later than the moment meant, whichever zone that is.
var cqlZone = time.FixedZone("", -12*60*60)

type atlassianPosition struct {
	Step    string               `json:"step,omitempty"`
	Next    string               `json:"next,omitempty"`
	Since   map[string]time.Time `json:"since,omitempty"`
	Newest  time.Time            `json:"newest,omitzero"`
	Started time.Time            `json:"started,omitzero"`
	Seen    []string             `json:"seen,omitempty"`
	Failed  []string             `json:"failed,omitempty"`
	Verify  []string             `json:"verify,omitempty"`
}

func (state *atlassianPosition) saw(at time.Time) {
	if at.After(state.Newest) {
		state.Newest = at
	}
}

// Backfill lists pages and blog posts apart, incremental asks for both in one CQL query.
func atlassianSteps(products []string, history bool) []string {
	var steps []string
	for _, product := range products {
		if product == "confluence" && history {
			steps = append(steps, "pages", "blogposts")
		} else {
			steps = append(steps, product)
		}
	}
	return steps
}

func atlassianProduct(id string) string {
	product, _, _ := strings.Cut(id, ":")
	return product
}

func (a atlassianConnector) Sync(ctx context.Context, raw json.RawMessage, cursor Cursor, emit Emitter) (Cursor, error) {
	api, err := a.client(raw)
	if err != nil {
		return cursor, err
	}
	var state atlassianPosition
	if len(cursor.Position) > 0 {
		if err := json.Unmarshal(cursor.Position, &state); err != nil {
			return cursor, err
		}
	}
	var config atlassianConfig
	if len(cursor.Config) > 0 {
		if err := json.Unmarshal(cursor.Config, &config); err != nil {
			return cursor, err
		}
	}
	history := cursor.Lane == backfill
	steps := atlassianSteps(config.Products, history)
	if len(steps) == 0 {
		return cursor, errors.New("no Atlassian product enabled")
	}
	if len(state.Verify) > 0 {
		if err := api.verify(ctx, &state.Verify, emit); err != nil {
			return cursor, err
		}
		cursor.Done = len(state.Verify) == 0
		cursor.Position, err = json.Marshal(state)
		return cursor, err
	}
	// Unlike search, this fails for a revoked token. It also follows a changed profile time zone, which dates in JQL use.
	_, zone, err := api.myself(ctx)
	if err != nil {
		return cursor, err
	}
	now := time.Now().UTC()
	if state.Started.IsZero() && history {
		state.Started = now
	}
	at := max(slices.Index(steps, state.Step), 0)
	if state.Step != steps[at] {
		state.Step, state.Next, state.Newest = steps[at], "", time.Time{}
	}
	product := "confluence"
	if state.Step == "jira" {
		product = "jira"
	}
	var since time.Time
	if !history {
		if state.Since == nil {
			state.Since = make(map[string]time.Time)
		}
		if state.Since[product].IsZero() {
			state.Since[product] = now
		}
		since = state.Since[product].Add(-10 * time.Minute).In(zone)
	}
	switch {
	case product == "jira":
		err = api.issues(ctx, &state, since, emit)
	case history:
		err = api.listPages(ctx, &state, emit)
	default:
		err = api.changedPages(ctx, &state, since, emit)
	}
	if rejected(err) {
		// One product refusing must not hold up the other. Its cursor stays, so the next poll asks again.
		note := syncNote(fmt.Sprintf("%s listing skipped: %v", state.Step, err))
		err = emit.Upsert(RawDoc{ExternalID: product + ":" + state.Step, Err: note})
		state.Next, state.Newest = "", time.Time{}
		state.Failed = append(state.Failed, product)
	}
	if err != nil {
		return cursor, err
	}
	cursor.sweep, cursor.More = &sweepPage{}, true
	if state.Next == "" {
		if !history && state.Newest.After(state.Since[product]) {
			state.Since[product] = state.Newest
		}
		state.Newest = time.Time{}
		if !history {
			state.Seen = nil
		}
		if at+1 < len(steps) {
			state.Step = steps[at+1]
		} else if history {
			missing, err := atlassianMissing(ctx, cursor, state, config.Products)
			if err != nil {
				return cursor, err
			}
			state = atlassianPosition{Verify: missing}
			cursor.Done = len(missing) == 0
		} else {
			state = atlassianPosition{Since: state.Since}
			cursor.More = false
		}
	}
	cursor.More = cursor.More && !history
	cursor.Position, err = json.Marshal(state)
	return cursor, err
}

// A product that is off or refused its listing says nothing about which of its docs are gone.
func atlassianMissing(ctx context.Context, cursor Cursor, state atlassianPosition, products []string) ([]string, error) {
	if cursor.missing == nil {
		return nil, nil
	}
	missing, err := cursor.missing(ctx, state.Started, state.Seen)
	return slices.DeleteFunc(missing, func(id string) bool {
		product := atlassianProduct(id)
		return !slices.Contains(products, product) || slices.Contains(state.Failed, product)
	}), err
}

// Losing a product or the token turns every lookup into a 404, so both are checked around the batch.
func (api *atlassianAPI) verify(ctx context.Context, pending *[]string, emit Emitter) error {
	for _, product := range atlassianProducts {
		owned := func(id string) bool { return atlassianProduct(id) == product }
		if !slices.ContainsFunc(*pending, owned) {
			continue
		}
		err := api.probe(ctx, product)
		if rejected(err) {
			note := syncNote(fmt.Sprintf("%s relisting skipped: %v", product, err))
			err = emit.Upsert(RawDoc{ExternalID: product + ":relisting", Err: note})
			*pending = slices.DeleteFunc(*pending, owned)
		}
		if err != nil {
			return err
		}
	}
	if err := verifyMissing(ctx, pending, emit, api.gone); err != nil {
		return err
	}
	_, _, err := api.myself(ctx)
	return err
}

func (api *atlassianAPI) gone(ctx context.Context, id string) (bool, error) {
	if key, ok := strings.CutPrefix(id, "jira:"); ok {
		var issue struct{ Key string }
		err := api.get(ctx, "/rest/api/3/issue/"+url.PathEscape(key)+"?fields=updated", &issue)
		if githubStatus(err, http.StatusNotFound) {
			return true, nil
		}
		if err == nil && issue.Key == "" {
			err = errAtlassianResponse
		}
		// A moved issue still answers to its old key, with the new one in the body.
		return issue.Key != key, err
	}
	// The id does not say which kind it is.
	for _, kind := range []string{"pages", "blogposts"} {
		var item confluencePage
		err := api.get(ctx, "/wiki/api/v2/"+kind+"/"+url.PathEscape(strings.TrimPrefix(id, "confluence:")), &item)
		if !githubStatus(err, http.StatusNotFound) {
			return item.gone(), err
		}
	}
	return true, nil
}

type jiraComment struct {
	Author  *atlassianUser
	Body    adfNode
	Created atlassianTime
}

type jiraComments struct {
	Comments []jiraComment
	Total    int
}

type jiraIssue struct {
	Key    string
	Fields struct {
		Summary                     string
		Description                 adfNode
		Comment                     jiraComments
		Status, Priority, IssueType *linearName
		Project                     *linearName
		Labels                      []string
		Reporter, Assignee          *atlassianUser
		Updated                     atlassianTime
	}
	Changelog struct {
		Histories []struct {
			Items []struct{ Field, FromString string }
		}
	}
}

func (api *atlassianAPI) issues(ctx context.Context, state *atlassianPosition, since time.Time, emit Emitter) error {
	// Jira rejects a search without a restriction.
	jql := "project is not EMPTY ORDER BY updated ASC"
	body := map[string]any{"maxResults": jiraPageSize, "fields": []string{"summary", "description", "comment", "status", "priority",
		"labels", "issuetype", "project", "reporter", "assignee", "updated"}}
	if !since.IsZero() {
		jql = fmt.Sprintf(`updated >= "%s" ORDER BY updated ASC`, since.Format("2006/01/02 15:04"))
		// The changelog names the key an issue had before it moved to another project.
		body["expand"] = "changelog"
	}
	body["jql"] = jql
	if state.Next != "" {
		body["nextPageToken"] = state.Next
	}
	var result struct {
		Issues        []json.RawMessage
		NextPageToken string
		IsLast        bool
	}
	if _, err := api.request(ctx, http.MethodPost, "/rest/api/3/search/jql", body, &result); err != nil {
		return err
	}
	if result.Issues == nil {
		return errAtlassianResponse
	}
	seen := make(map[string]bool, len(state.Seen))
	for _, id := range state.Seen {
		seen[id] = true
	}
	unseen := false
	for _, raw := range result.Issues {
		var item struct{ Key string }
		if json.Unmarshal(raw, &item) != nil || item.Key == "" {
			return errAtlassianResponse
		}
		id := "jira:" + item.Key
		if !seen[id] {
			seen[id], unseen = true, true
			state.Seen = append(state.Seen, id)
		}
		var issue jiraIssue
		if err := json.Unmarshal(raw, &issue); err != nil {
			if err := emit.Upsert(RawDoc{ExternalID: id, Err: err}); err != nil {
				return err
			}
			continue
		}
		state.saw(issue.Fields.Updated.Time)
		for _, history := range issue.Changelog.Histories {
			for _, change := range history.Items {
				if change.Field == "Key" && change.FromString != "" && change.FromString != issue.Key {
					if err := emit.Delete("jira:" + change.FromString); err != nil {
						return err
					}
				}
			}
		}
		doc, err := api.issue(ctx, issue)
		if err != nil {
			return err
		}
		if err := emit.Upsert(doc); err != nil {
			return err
		}
	}
	next := result.NextPageToken
	if result.IsLast {
		next = ""
	}
	// Jira can hand out page tokens that never end.
	if next != "" && (next == state.Next || !unseen) {
		next = ""
		note := syncNote("Jira search stopped early: the page token repeated or a page brought no new issues")
		if err := emit.Upsert(RawDoc{ExternalID: "jira:search", Err: note}); err != nil {
			return err
		}
	}
	state.Next = next
	return nil
}

func (api *atlassianAPI) issue(ctx context.Context, issue jiraIssue) (RawDoc, error) {
	fields := issue.Fields
	doc := RawDoc{ExternalID: "jira:" + issue.Key, Title: issue.Key + " " + fields.Summary, URL: api.site + "/browse/" + issue.Key,
		Author: fields.Reporter.name(), UpdatedAt: fields.Updated.Time, Visibility: "workspace", Source: "jira"}
	comments := fields.Comment.Comments
	if fields.Comment.Total > len(comments) || len(comments) >= jiraEmbeddedComments {
		var err error
		comments, err = api.comments(ctx, issue.Key)
		if rejected(err) {
			doc.Err = err
			return doc, nil
		}
		if err != nil {
			return doc, err
		}
	}
	sections := []string{linearSummary("type", fields.IssueType.value(), "status", fields.Status.value(), "priority", fields.Priority.value(),
		"labels", strings.Join(fields.Labels, ", "), "assignee", fields.Assignee.name(), "reporter", fields.Reporter.name(),
		"project", fields.Project.value()), fields.Description.text()}
	slices.SortStableFunc(comments, func(a, b jiraComment) int { return a.Created.Compare(b.Created.Time) })
	for _, comment := range comments {
		sections = append(sections, comment.Author.name()+": "+comment.Body.text())
	}
	sections = slices.DeleteFunc(sections, func(section string) bool { return strings.TrimSpace(section) == "" })
	doc.Body = strings.Join(sections, "\n\n")
	return doc, nil
}

func (api *atlassianAPI) comments(ctx context.Context, key string) ([]jiraComment, error) {
	var comments []jiraComment
	for {
		var page jiraComments
		path := fmt.Sprintf("/rest/api/3/issue/%s/comment?startAt=%d&maxResults=100&orderBy=created", url.PathEscape(key), len(comments))
		if err := api.get(ctx, path, &page); err != nil {
			return nil, err
		}
		comments = append(comments, page.Comments...)
		if len(page.Comments) == 0 || len(comments) >= page.Total {
			return comments, nil
		}
	}
}

type confluencePage struct {
	ID, Status, Title, SpaceID string
	Version                    struct{ CreatedAt atlassianTime }
	Body                       struct{ Storage *struct{ Value string } }
	Links                      struct{ Base, WebUI string } `json:"_links"`
}

func (p confluencePage) gone() bool { return p.Status == "trashed" || p.Status == "deleted" }

func (api *atlassianAPI) listPages(ctx context.Context, state *atlassianPosition, emit Emitter) error {
	query := url.Values{"body-format": {"storage"}, "limit": {fmt.Sprint(confluencePageSize)}}
	if state.Next != "" {
		query.Set("cursor", state.Next)
	}
	var result struct {
		Results []json.RawMessage
		Links   struct{ Base string } `json:"_links"`
	}
	headers, err := api.request(ctx, http.MethodGet, "/wiki/api/v2/"+state.Step+"?"+query.Encode(), nil, &result)
	if err != nil {
		return err
	}
	next, err := confluenceCursor(nextLink(headers), state.Next)
	if err != nil || result.Results == nil {
		return errAtlassianResponse
	}
	spaces := make(map[string]string)
	for _, raw := range result.Results {
		var item struct{ ID string }
		if json.Unmarshal(raw, &item) != nil || item.ID == "" {
			return errAtlassianResponse
		}
		var page confluencePage
		if err := json.Unmarshal(raw, &page); err != nil {
			state.Seen = append(state.Seen, "confluence:"+item.ID)
			if err := emit.Upsert(RawDoc{ExternalID: "confluence:" + item.ID, Err: err}); err != nil {
				return err
			}
			continue
		}
		if page.Links.Base == "" {
			page.Links.Base = result.Links.Base
		}
		if !page.gone() {
			state.Seen = append(state.Seen, "confluence:"+page.ID)
		}
		if err := api.page(ctx, page, spaces, emit); err != nil {
			return err
		}
	}
	state.Next = next
	return nil
}

func (api *atlassianAPI) changedPages(ctx context.Context, state *atlassianPosition, since time.Time, emit Emitter) error {
	query := url.Values{"limit": {fmt.Sprint(confluenceChangedSize)}, "expand": {"version"},
		"cql": {fmt.Sprintf(`type in (page, blogpost) and lastmodified >= "%s"`, since.In(cqlZone).Format("2006/01/02 15:04"))}}
	if state.Next != "" {
		query.Set("cursor", state.Next)
	}
	var result struct {
		Results []struct {
			ID, Type string
			Version  struct{ When atlassianTime }
		}
		Links struct{ Next string } `json:"_links"`
	}
	if err := api.get(ctx, "/wiki/rest/api/content/search?"+query.Encode(), &result); err != nil {
		return err
	}
	next, err := confluenceCursor(result.Links.Next, state.Next)
	if err != nil || result.Results == nil {
		return errAtlassianResponse
	}
	spaces := make(map[string]string)
	for _, item := range result.Results {
		if item.ID == "" {
			return errAtlassianResponse
		}
		if at := item.Version.When; !at.IsZero() && at.Before(since) {
			continue
		}
		kind := "pages"
		if item.Type == "blogpost" {
			kind = "blogposts"
		}
		id := "confluence:" + item.ID
		var page confluencePage
		err := api.get(ctx, "/wiki/api/v2/"+kind+"/"+url.PathEscape(item.ID)+"?body-format=storage", &page)
		switch {
		case githubStatus(err, http.StatusNotFound):
			err = emit.Delete(id)
		case rejected(err):
			err = emit.Upsert(RawDoc{ExternalID: id, Err: err})
		case err == nil:
			page.ID = item.ID
			state.saw(page.Version.CreatedAt.Time)
			err = api.page(ctx, page, spaces, emit)
		}
		if err != nil {
			return err
		}
	}
	state.Next = next
	return nil
}

// confluenceCursor takes only the cursor from a next link, never its host or path.
func confluenceCursor(link, current string) (string, error) {
	if link == "" {
		return "", nil
	}
	target, err := url.Parse(link)
	if err != nil {
		return "", err
	}
	next := target.Query().Get("cursor")
	if next == "" || next == current {
		return "", errAtlassianResponse
	}
	return next, nil
}

func (api *atlassianAPI) page(ctx context.Context, page confluencePage, spaces map[string]string, emit Emitter) error {
	id := "confluence:" + page.ID
	if page.gone() {
		return emit.Delete(id)
	}
	doc := RawDoc{ExternalID: id, Title: page.Title, UpdatedAt: page.Version.CreatedAt.Time, Visibility: "workspace", Source: "confluence"}
	base := page.Links.Base
	if base == "" {
		base = api.site + "/wiki"
	}
	doc.URL = base + page.Links.WebUI
	if page.Body.Storage == nil {
		doc.Err = errAtlassianResponse
		return emit.Upsert(doc)
	}
	text, err := storageText(page.Body.Storage.Value)
	if err != nil {
		doc.Err = err
		return emit.Upsert(doc)
	}
	space, err := api.space(ctx, page.SpaceID, spaces)
	if err != nil {
		return err
	}
	doc.Body = notionTruncate(strings.TrimSpace(space + "\n\n" + text))
	return emit.Upsert(doc)
}

// Pages carry only the id of their space. A space that can't be read leaves the name out.
func (api *atlassianAPI) space(ctx context.Context, id string, known map[string]string) (string, error) {
	if name, ok := known[id]; ok || id == "" {
		return name, nil
	}
	var space struct{ Name string }
	err := api.get(ctx, "/wiki/api/v2/spaces/"+url.PathEscape(id), &space)
	if err != nil && !rejected(err) {
		return "", err
	}
	known[id] = space.Name
	return space.Name, nil
}

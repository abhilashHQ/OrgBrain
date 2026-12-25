package syncd

import (
	"context"
	"encoding/json"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	notionPageSize = 25
	notionMaxBody  = 200 << 10
)

type notionPosition struct {
	Since   time.Time `json:"since,omitzero"`
	Newest  time.Time `json:"newest,omitzero"`
	Next    string    `json:"next,omitempty"`
	Trash   bool      `json:"trash,omitempty"`
	Started time.Time `json:"started,omitzero"`
	Seen    []string  `json:"seen,omitempty"`
	Verify  []string  `json:"verify,omitempty"`
}

type notionText struct {
	PlainText string `json:"plain_text"`
}

func notionPlain(texts []notionText) string {
	var out strings.Builder
	for _, text := range texts {
		out.WriteString(text.PlainText)
	}
	return out.String()
}

type notionName struct{ Name string }

type notionProperty struct {
	Type        string
	Title       []notionText
	RichText    []notionText `json:"rich_text"`
	Select      *notionName
	Status      *notionName
	MultiSelect []notionName `json:"multi_select"`
	People      []notionName
	Date        *struct{ Start, End string }
	Number      *float64
	Checkbox    bool
	URL         *string `json:"url"`
}

func (p notionProperty) text() string {
	names := func(items []notionName) string {
		values := make([]string, 0, len(items))
		for _, item := range items {
			if item.Name != "" {
				values = append(values, item.Name)
			}
		}
		return strings.Join(values, ", ")
	}
	switch p.Type {
	case "rich_text":
		return notionPlain(p.RichText)
	case "select", "status":
		value := p.Select
		if p.Type == "status" {
			value = p.Status
		}
		if value != nil {
			return value.Name
		}
	case "multi_select":
		return names(p.MultiSelect)
	case "people":
		return names(p.People)
	case "date":
		if p.Date != nil && p.Date.End != "" {
			return p.Date.Start + " to " + p.Date.End
		} else if p.Date != nil {
			return p.Date.Start
		}
	case "number":
		if p.Number != nil {
			return strconv.FormatFloat(*p.Number, 'f', -1, 64)
		}
	case "checkbox":
		return strconv.FormatBool(p.Checkbox)
	case "url":
		if p.URL != nil {
			return *p.URL
		}
	}
	return ""
}

type notionPage struct {
	ID         string
	URL        string
	LastEdited time.Time `json:"last_edited_time"`
	InTrash    bool      `json:"in_trash"`
	Archived   bool
	IsArchived bool `json:"is_archived"`
	Properties map[string]notionProperty
}

func (p notionPage) gone() bool { return p.InTrash || p.Archived || p.IsArchived }

type notionBlock struct {
	ID          string
	Type        string
	HasChildren bool `json:"has_children"`
	data        struct {
		RichText []notionText `json:"rich_text"`
		Caption  []notionText
		Checked  bool
		Language string
		Title    string
		Cells    [][]notionText
	}
}

func (b *notionBlock) UnmarshalJSON(raw []byte) error {
	type plain notionBlock
	if err := json.Unmarshal(raw, (*plain)(b)); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return err
	}
	// An unexpected payload for one block type must not fail the whole page.
	_ = json.Unmarshal(fields[b.Type], &b.data)
	return nil
}

func (b notionBlock) text() string {
	text := notionPlain(b.data.RichText)
	switch b.Type {
	case "heading_1", "heading_2", "heading_3", "heading_4":
		return strings.Repeat("#", int(b.Type[8]-'0')) + " " + text
	case "bulleted_list_item":
		return "- " + text
	case "numbered_list_item":
		return "1. " + text
	case "to_do":
		if b.data.Checked {
			return "[x] " + text
		}
		return "[ ] " + text
	case "quote":
		return "> " + text
	case "code":
		return "```" + b.data.Language + "\n" + text + "\n```"
	case "table_row":
		cells := make([]string, 0, len(b.data.Cells))
		for _, cell := range b.data.Cells {
			cells = append(cells, notionPlain(cell))
		}
		return strings.Join(cells, " | ")
	case "child_page", "child_database":
		return b.data.Title
	case "image", "file", "video", "pdf", "audio", "embed", "bookmark":
		return notionPlain(b.data.Caption)
	}
	return text
}

func (n notionConnector) Sync(ctx context.Context, raw json.RawMessage, cursor Cursor, emit Emitter) (Cursor, error) {
	api, err := n.client(raw)
	if err != nil {
		return cursor, err
	}
	var state notionPosition
	if len(cursor.Position) > 0 {
		if err := json.Unmarshal(cursor.Position, &state); err != nil {
			return cursor, err
		}
	}
	history := cursor.Lane == backfill
	now := time.Now().UTC()
	if !history && state.Since.IsZero() {
		state.Since = now
	}
	if len(state.Verify) > 0 {
		if err := verifyMissing(ctx, &state.Verify, emit, api.gone); err != nil {
			return cursor, err
		}
		cursor.Done = len(state.Verify) == 0
		cursor.Position, err = json.Marshal(state)
		return cursor, err
	}
	if history && state.Started.IsZero() {
		state.Started = now
	}
	filter := map[string]any{"property": "object", "value": "page"}
	if state.Trash {
		filter["in_trash"] = true
	}
	body := map[string]any{"filter": filter, "page_size": notionPageSize,
		"sort": map[string]string{"direction": "descending", "timestamp": "last_edited_time"}}
	if state.Next != "" {
		body["start_cursor"] = state.Next
	}
	var result struct {
		Results    []notionPage
		NextCursor string `json:"next_cursor"`
		HasMore    bool   `json:"has_more"`
	}
	if err := api.request(ctx, http.MethodPost, "/v1/search", body, &result); err != nil {
		return cursor, err
	}
	if result.Results == nil || (result.HasMore && (result.NextCursor == "" || result.NextCursor == state.Next)) {
		return cursor, errNotionResponse
	}
	// A rerun backfill only rereads pages edited since they were stored.
	var stored map[string]time.Time
	if history && cursor.stored != nil {
		ids := make([]string, 0, len(result.Results))
		for _, item := range result.Results {
			ids = append(ids, item.ID)
		}
		if stored, err = cursor.stored(ctx, ids); err != nil {
			return cursor, err
		}
	}
	// Notion rounds last_edited_time to the minute.
	cutoff := state.Since.Add(-10 * time.Minute)
	finished := !result.HasMore
	for _, item := range result.Results {
		if item.ID == "" {
			return cursor, errNotionResponse
		}
		if !history && item.LastEdited.Before(cutoff) {
			finished = true
			break
		}
		if item.LastEdited.After(state.Newest) {
			state.Newest = item.LastEdited
		}
		if item.gone() {
			if err := emit.Delete(item.ID); err != nil {
				return cursor, err
			}
			continue
		}
		if history {
			state.Seen = append(state.Seen, item.ID)
			if at, ok := stored[item.ID]; ok && at.Equal(item.LastEdited) {
				continue
			}
		}
		doc, err := api.document(ctx, item)
		if err != nil {
			return cursor, err
		}
		if err := emit.Upsert(doc); err != nil {
			return cursor, err
		}
	}
	state.Next = result.NextCursor
	cursor.sweep, cursor.More = &sweepPage{}, false
	switch {
	case !finished:
		cursor.More = true
	case history:
		var missing []string
		if cursor.missing != nil {
			if missing, err = cursor.missing(ctx, state.Started, state.Seen); err != nil {
				return cursor, err
			}
		}
		state = notionPosition{Verify: missing}
		cursor.Done = len(missing) == 0
	case !state.Trash:
		// Search leaves trashed pages out unless asked for them.
		state.Trash, state.Next = true, ""
		cursor.More = true
	default:
		since := state.Since
		if state.Newest.After(since) {
			since = state.Newest
		}
		state = notionPosition{Since: since}
	}
	cursor.More = cursor.More && !history
	cursor.Position, err = json.Marshal(state)
	return cursor, err
}

// Notion answers 404 for a page that was deleted or is no longer shared with the integration.
func (api *notionAPI) gone(ctx context.Context, id string) (bool, error) {
	var item notionPage
	err := api.request(ctx, http.MethodGet, "/v1/pages/"+url.PathEscape(id), nil, &item)
	if githubStatus(err, http.StatusNotFound) {
		return true, nil
	}
	return item.gone(), err
}

func (api *notionAPI) document(ctx context.Context, item notionPage) (RawDoc, error) {
	title := ""
	var lines []string
	for _, name := range slices.Sorted(maps.Keys(item.Properties)) {
		property := item.Properties[name]
		if property.Type == "title" {
			title = notionPlain(property.Title)
		} else if value := property.text(); value != "" {
			lines = append(lines, name+": "+value)
		}
	}
	if title == "" {
		title = "Untitled"
	}
	var body strings.Builder
	if len(lines) > 0 {
		body.WriteString(strings.Join(lines, "\n") + "\n\n")
	}
	doc := RawDoc{ExternalID: item.ID, Title: title, URL: item.URL, UpdatedAt: item.LastEdited, Visibility: "workspace"}
	err := api.blocks(ctx, item.ID, 0, &body)
	if notionUnreadable(err) {
		doc.Err = err
		return doc, nil
	}
	doc.Body = notionTruncate(strings.TrimRight(body.String(), "\n"))
	return doc, err
}

// Notion answers 400 for block types the API withholds, such as AI blocks, and 404 for content that is not shared, such
// as the original of a synced block. Neither gets better on retry.
func notionUnreadable(err error) bool {
	return githubStatus(err, http.StatusBadRequest) || githubStatus(err, http.StatusNotFound)
}

func (api *notionAPI) blocks(ctx context.Context, id string, depth int, body *strings.Builder) error {
	next := ""
	for {
		query := url.Values{"page_size": {"100"}}
		if next != "" {
			query.Set("start_cursor", next)
		}
		var result struct {
			Results    []notionBlock
			NextCursor string `json:"next_cursor"`
			HasMore    bool   `json:"has_more"`
		}
		path := "/v1/blocks/" + url.PathEscape(id) + "/children?" + query.Encode()
		if err := api.request(ctx, http.MethodGet, path, nil, &result); err != nil {
			return err
		}
		if result.Results == nil || (result.HasMore && (result.NextCursor == "" || result.NextCursor == next)) {
			return errNotionResponse
		}
		for _, block := range result.Results {
			if text := block.text(); strings.TrimSpace(text) != "" {
				body.WriteString(strings.Repeat("  ", depth) + text + "\n")
			}
			if body.Len() >= notionMaxBody {
				return nil
			}
			// Child pages and databases are synced as pages of their own.
			if block.HasChildren && block.ID != "" && block.Type != "child_page" && block.Type != "child_database" {
				if err := api.blocks(ctx, block.ID, depth+1, body); err != nil && !notionUnreadable(err) {
					return err
				}
				if body.Len() >= notionMaxBody {
					return nil
				}
			}
		}
		if !result.HasMore {
			return nil
		}
		next = result.NextCursor
	}
}

func notionTruncate(text string) string {
	if len(text) <= notionMaxBody {
		return text
	}
	text = text[:notionMaxBody]
	for !utf8.ValidString(text) {
		text = text[:len(text)-1]
	}
	return text
}

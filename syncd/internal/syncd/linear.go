package syncd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
)

type linearEntity struct {
	name, single, prefix, filter, fields string
}

const linearThreadFields = `nodes { body createdAt user { name } } pageInfo { hasNextPage endCursor }`

// Complexity stays near 4,000 points a page: 50 issues, each with 20 labels and 20 comments.
var linearEntities = []linearEntity{
	{name: "issues", single: "issue", prefix: "issue:", filter: "IssueFilter", fields: `id identifier title description url updatedAt
    archivedAt trashed priorityLabel state { name } assignee { name } creator { name } project { name } team { name }
    labels(first: 20) { nodes { name } } comments(first: 20) { ` + linearThreadFields + ` }`},
	{name: "projects", single: "project", prefix: "project:", filter: "ProjectFilter", fields: `id name url description content
    updatedAt archivedAt trashed status { name } lead { name } creator { name } projectUpdates(first: 20) { ` + linearThreadFields + ` }`},
	{name: "documents", single: "document", prefix: "document:", filter: "DocumentFilter", fields: `id title content url updatedAt archivedAt trashed creator { name }`},
}

type linearPosition struct {
	Entity  int                  `json:"entity,omitempty"`
	After   string               `json:"after,omitempty"`
	Since   map[string]time.Time `json:"since,omitempty"`
	Newest  time.Time            `json:"newest,omitzero"`
	Started time.Time            `json:"started,omitzero"`
	Seen    []string             `json:"seen,omitempty"`
	Verify  []string             `json:"verify,omitempty"`
}

type linearName struct{ Name string }

func (n *linearName) value() string {
	if n == nil {
		return ""
	}
	return n.Name
}

type linearPageInfo struct {
	HasNextPage bool
	EndCursor   string
}

type linearEntry struct {
	Body      string
	CreatedAt time.Time
	User      *linearName
}

type linearThread struct {
	Nodes    []linearEntry
	PageInfo linearPageInfo
}

type linearNode struct {
	ID, Identifier, Title, Name, Description, Content, URL, PriorityLabel string
	UpdatedAt                                                             time.Time
	ArchivedAt                                                            *time.Time
	Trashed                                                               bool
	State, Status, Assignee, Creator, Project, Team, Lead                 *linearName
	Labels                                                                struct{ Nodes []linearName }
	Comments, ProjectUpdates                                              linearThread
}

func (l linearConnector) Sync(ctx context.Context, raw json.RawMessage, cursor Cursor, emit Emitter) (Cursor, error) {
	api, err := l.client(raw)
	if err != nil {
		return cursor, err
	}
	var state linearPosition
	if len(cursor.Position) > 0 {
		if err := json.Unmarshal(cursor.Position, &state); err != nil {
			return cursor, err
		}
	}
	if state.Entity < 0 || state.Entity >= len(linearEntities) {
		state.Entity = 0
	}
	if len(state.Verify) > 0 {
		if err := verifyMissing(ctx, &state.Verify, emit, api.gone); err != nil {
			return cursor, err
		}
		cursor.Done = len(state.Verify) == 0
		cursor.Position, err = json.Marshal(state)
		return cursor, err
	}
	history := cursor.Lane == backfill
	now := time.Now().UTC()
	if history && state.Started.IsZero() {
		state.Started = now
	}
	entity := linearEntities[state.Entity]
	variables := map[string]any{"after": nil, "filter": nil}
	if state.After != "" {
		variables["after"] = state.After
	}
	if !history {
		if state.Since == nil {
			state.Since = make(map[string]time.Time)
		}
		if state.Since[entity.name].IsZero() {
			state.Since[entity.name] = now
		}
		variables["filter"] = map[string]any{"updatedAt": map[string]string{
			"gt": state.Since[entity.name].Add(-10 * time.Minute).Format(time.RFC3339Nano)}}
	}
	query := fmt.Sprintf(`query($after: String, $filter: %s) { %s(first: 50, after: $after, orderBy: updatedAt,
  includeArchived: true, filter: $filter) { nodes { %s } pageInfo { hasNextPage endCursor } } }`, entity.filter, entity.name, entity.fields)
	var result map[string]*struct {
		Nodes    []linearNode
		PageInfo linearPageInfo
	}
	if err := api.query(ctx, query, variables, &result); err != nil {
		return cursor, err
	}
	list := result[entity.name]
	if list == nil || list.Nodes == nil || (list.PageInfo.HasNextPage && (list.PageInfo.EndCursor == "" || list.PageInfo.EndCursor == state.After)) {
		return cursor, errLinearResponse
	}
	for _, node := range list.Nodes {
		if node.ID == "" {
			return cursor, errLinearResponse
		}
		if node.UpdatedAt.After(state.Newest) {
			state.Newest = node.UpdatedAt
		}
		id := entity.prefix + node.ID
		if node.ArchivedAt != nil || node.Trashed {
			if err := emit.Delete(id); err != nil {
				return cursor, err
			}
			continue
		}
		if history {
			state.Seen = append(state.Seen, id)
		}
		doc, err := api.document(ctx, entity, node)
		if err != nil {
			return cursor, err
		}
		if err := emit.Upsert(doc); err != nil {
			return cursor, err
		}
	}
	cursor.sweep, cursor.More = &sweepPage{}, true
	if list.PageInfo.HasNextPage {
		state.After = list.PageInfo.EndCursor
	} else {
		if !history && state.Newest.After(state.Since[entity.name]) {
			state.Since[entity.name] = state.Newest
		}
		state.After, state.Newest = "", time.Time{}
		state.Entity++
		if state.Entity == len(linearEntities) {
			state.Entity = 0
			cursor.More = false
			if history {
				var missing []string
				if cursor.missing != nil {
					if missing, err = cursor.missing(ctx, state.Started, state.Seen); err != nil {
						return cursor, err
					}
				}
				state = linearPosition{Verify: missing}
				cursor.Done = len(missing) == 0
			}
		}
	}
	cursor.More = cursor.More && !history
	cursor.Position, err = json.Marshal(state)
	return cursor, err
}

func (api *linearAPI) gone(ctx context.Context, id string) (bool, error) {
	for _, entity := range linearEntities {
		node, ok := strings.CutPrefix(id, entity.prefix)
		if !ok {
			continue
		}
		single := entity.single
		query := fmt.Sprintf(`query($id: String!) { %s(id: $id) { id archivedAt trashed } }`, single)
		var result map[string]*linearNode
		err := api.query(ctx, query, map[string]any{"id": node}, &result)
		if errors.Is(err, errLinearNotFound) {
			return true, nil
		}
		if err != nil {
			return false, err
		}
		if found := result[single]; found != nil {
			return found.ArchivedAt != nil || found.Trashed, nil
		}
		return false, &VendorError{Status: http.StatusBadRequest, Reason: "empty " + single + " response"}
	}
	return false, &VendorError{Status: http.StatusBadRequest, Reason: "unknown external id"}
}

// rest pages a nested connection past what the list query returned.
func (api *linearAPI) rest(ctx context.Context, entity linearEntity, id, field string, thread *linearThread) error {
	after := thread.PageInfo.EndCursor
	for has := thread.PageInfo.HasNextPage; has; {
		query := fmt.Sprintf(`query($id: String!, $after: String) { %s(id: $id) { %s(first: 100, after: $after) { %s } } }`,
			entity.single, field, linearThreadFields)
		var result map[string]map[string]*linearThread
		if err := api.query(ctx, query, map[string]any{"id": id, "after": after}, &result); err != nil {
			return err
		}
		page := result[entity.single][field]
		if page == nil || page.Nodes == nil || (page.PageInfo.HasNextPage && (page.PageInfo.EndCursor == "" || page.PageInfo.EndCursor == after)) {
			return errLinearResponse
		}
		thread.Nodes = append(thread.Nodes, page.Nodes...)
		has, after = page.PageInfo.HasNextPage, page.PageInfo.EndCursor
	}
	return nil
}

func linearSummary(fields ...string) string {
	var parts []string
	for i := 0; i+1 < len(fields); i += 2 {
		if fields[i+1] != "" {
			parts = append(parts, fields[i]+": "+fields[i+1])
		}
	}
	return strings.Join(parts, " | ")
}

func (api *linearAPI) document(ctx context.Context, entity linearEntity, node linearNode) (RawDoc, error) {
	doc := RawDoc{ExternalID: entity.prefix + node.ID, URL: node.URL, Author: node.Creator.value(), UpdatedAt: node.UpdatedAt, Visibility: "workspace"}
	var sections []string
	var thread *linearThread
	switch entity.name {
	case "issues":
		labels := make([]string, 0, len(node.Labels.Nodes))
		for _, label := range node.Labels.Nodes {
			labels = append(labels, label.Name)
		}
		doc.Title = node.Identifier + " " + node.Title
		sections = []string{linearSummary("state", node.State.value(), "priority", node.PriorityLabel, "labels", strings.Join(labels, ", "),
			"assignee", node.Assignee.value(), "project", node.Project.value(), "team", node.Team.value()), node.Description}
		thread = &node.Comments
		if err := api.rest(ctx, entity, node.ID, "comments", thread); err != nil {
			return doc, err
		}
	case "projects":
		doc.Title = node.Name
		sections = []string{linearSummary("state", node.Status.value(), "lead", node.Lead.value()), node.Description, node.Content}
		thread = &node.ProjectUpdates
		if err := api.rest(ctx, entity, node.ID, "projectUpdates", thread); err != nil {
			return doc, err
		}
	default:
		doc.Title = node.Title
		sections = []string{node.Content}
	}
	if thread != nil {
		slices.SortStableFunc(thread.Nodes, func(a, b linearEntry) int { return a.CreatedAt.Compare(b.CreatedAt) })
		for _, item := range thread.Nodes {
			sections = append(sections, item.User.value()+": "+item.Body)
		}
	}
	sections = slices.DeleteFunc(sections, func(section string) bool { return strings.TrimSpace(section) == "" })
	doc.Body = strings.Join(sections, "\n\n")
	return doc, nil
}

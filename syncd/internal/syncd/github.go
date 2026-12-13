package syncd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"
	"time"
)

type githubPosition struct {
	Repos          map[string]*githubProgress `json:"repos,omitempty"`
	Remaining      []string                   `json:"remaining,omitempty"`
	IssuesNext     string                     `json:"issues_next,omitempty"`
	DiscussionNext string                     `json:"discussion_next,omitempty"`
	Started        time.Time                  `json:"started"`
	Seen           []string                   `json:"seen,omitempty"`
	Latest         time.Time                  `json:"latest"`
}

type githubProgress struct {
	Issues             time.Time
	Discussions        time.Time
	Head, ETag, Branch string
	Files              map[string]string
}

func (g githubConnector) Sync(ctx context.Context, raw json.RawMessage, cursor Cursor, emit Emitter) (Cursor, error) {
	api, err := g.client(raw)
	if err != nil {
		return cursor, err
	}
	var state githubPosition
	if len(cursor.Position) > 0 {
		if err := json.Unmarshal(cursor.Position, &state); err != nil {
			return cursor, err
		}
	}
	data := &githubPage{}
	if cursor.github != nil {
		data.config = cursor.github.config
		data.repos = cursor.github.repos
	}
	cursor.github = data
	selected := data.config.Repos
	for repo := range state.Repos {
		if !slices.Contains(selected, repo) {
			delete(state.Repos, repo)
		}
	}
	if len(state.Remaining) == 0 {
		state.Remaining = slices.Clone(selected)
	}
	for len(state.Remaining) > 0 && !slices.Contains(selected, state.Remaining[0]) {
		state.advance()
	}
	// Publish removals before waiting on any vendor calls.
	if !data.config.Cleanup && len(state.Remaining) > 0 {
		repo := state.Remaining[0]
		var info githubRepo
		err := api.get(ctx, "/repos/"+repo, &info)
		switch {
		case githubStatus(err, 404):
			data.missing = repo
			delete(state.Repos, repo)
			state.advance()
		case err != nil:
			return cursor, err
		default:
			if err := api.syncRepo(ctx, repo, info, cursor.Lane, &state, data, emit); err != nil {
				return cursor, err
			}
		}
	}
	cursor.More = len(state.Remaining) > 0
	cursor.Done = cursor.Lane == backfill && !cursor.More
	cursor.Position, err = json.Marshal(state)
	return cursor, err
}

func (state *githubPosition) advance() {
	state.Remaining = state.Remaining[1:]
	state.IssuesNext = ""
	state.DiscussionNext = ""
	state.Started = time.Time{}
	state.Latest = time.Time{}
	state.Seen = nil
}

func (api *githubAPI) syncRepo(ctx context.Context, repo string, info githubRepo, lane string, state *githubPosition, data *githubPage, emit Emitter) error {
	history := lane == backfill
	progress := &githubProgress{}
	if !history {
		if state.Repos == nil {
			state.Repos = make(map[string]*githubProgress)
		}
		if state.Repos[repo] == nil {
			// History belongs to the backfill lane. Poll new activity while that lane catches up.
			now := time.Now().UTC()
			state.Repos[repo] = &githubProgress{Issues: now, Discussions: now}
		}
		progress = state.Repos[repo]
	}
	if state.Started.IsZero() {
		state.Started = time.Now().UTC()
		snapshot := progress
		if history {
			if data.repos == nil {
				data.repos = make(map[string]*githubProgress)
			}
			if data.repos[repo] == nil {
				data.repos[repo] = &githubProgress{Issues: state.Started, Discussions: state.Started}
			}
			snapshot = data.repos[repo]
			data.snapshot = repo
		}
		if err := api.markdown(ctx, repo, info.DefaultBranch, snapshot, emit); err != nil {
			return err
		}
	}
	if state.DiscussionNext == "" {
		path := state.IssuesNext
		if path == "" {
			query := url.Values{"state": {"all"}, "sort": {"updated"}, "direction": {"desc"}, "per_page": {"30"}}
			if !history {
				query.Set("since", progress.Issues.Add(-10*time.Minute).Format(time.RFC3339))
			}
			path = "/repos/" + repo + "/issues?" + query.Encode()
		}
		var issues []githubIssue
		next, err := api.listPage(ctx, path, &issues)
		if err == nil && issues == nil {
			return errGitHubResponse
		}
		if err != nil && !githubStatus(err, 410) && !githubStatus(err, 403) && !githubStatus(err, 404) {
			return err
		}
		for _, issue := range issues {
			doc, err := api.issue(ctx, repo, issue)
			if err != nil {
				return err
			}
			if err := emit.Upsert(doc); err != nil {
				return err
			}
			if history {
				state.Seen = append(state.Seen, doc.ExternalID)
			}
			if issue.UpdatedAt.After(state.Latest) {
				state.Latest = issue.UpdatedAt
			}
		}
		state.IssuesNext = next
		if next != "" {
			return nil
		}
		if history && err == nil {
			data.reconcile = repo
			data.started = state.Started
			data.seen = append([]string{}, state.Seen...)
			state.Seen = nil
		}
		if !state.Latest.IsZero() {
			progress.Issues = state.Latest
		}
		state.Latest = time.Time{}
	}
	if info.Discussions {
		next, err := api.discussions(ctx, repo, state, progress.Discussions, emit)
		if err != nil {
			return err
		}
		state.DiscussionNext = next
		if next != "" {
			return nil
		}
		if !state.Latest.IsZero() {
			progress.Discussions = state.Latest
		}
	}
	state.advance()
	return nil
}

type githubComment struct {
	User      githubUser
	Body      string
	CreatedAt time.Time `json:"created_at"`
}

type githubIssue struct {
	Number             int
	Title, Body, State string
	User               githubUser
	URL                string    `json:"html_url"`
	UpdatedAt          time.Time `json:"updated_at"`
	Labels             []struct{ Name string }
	PullRequest        *struct{} `json:"pull_request"`
}

func (issue githubIssue) document(repo, marker string, comments []githubComment) RawDoc {
	id := fmt.Sprintf("%s#%d", repo, issue.Number)
	if marker == "Discussion " {
		id = fmt.Sprintf("%s:discussion#%d", repo, issue.Number)
	}
	labels := make([]string, 0, len(issue.Labels))
	for _, label := range issue.Labels {
		labels = append(labels, label.Name)
	}
	var body strings.Builder
	fmt.Fprintf(&body, "state: %s | labels: %s\n\n%s: %s", issue.State, strings.Join(labels, ", "), issue.User.Login, issue.Body)
	slices.SortStableFunc(comments, func(a, b githubComment) int { return a.CreatedAt.Compare(b.CreatedAt) })
	for _, comment := range comments {
		fmt.Fprintf(&body, "\n\n%s: %s", comment.User.Login, comment.Body)
	}
	return RawDoc{ExternalID: id, Title: fmt.Sprintf("%s#%d %s%s", repo, issue.Number, marker, issue.Title), Body: body.String(),
		URL: issue.URL, Author: issue.User.Login, UpdatedAt: issue.UpdatedAt, Visibility: "workspace"}
}

func (api *githubAPI) issue(ctx context.Context, repo string, issue githubIssue) (RawDoc, error) {
	marker := ""
	comments, err := githubList[githubComment](ctx, api, fmt.Sprintf("/repos/%s/issues/%d/comments?per_page=100", repo, issue.Number))
	if issue.PullRequest != nil && err == nil {
		marker = "PR "
		var reviews []githubComment
		reviews, err = githubList[githubComment](ctx, api, fmt.Sprintf("/repos/%s/pulls/%d/comments?per_page=100", repo, issue.Number))
		comments = append(comments, reviews...)
	}
	doc := issue.document(repo, marker, comments)
	if githubStatus(err, 404) || githubStatus(err, 403) || githubStatus(err, 410) {
		doc.Err = err
		return doc, nil
	}
	return doc, err
}

var errGitHubGraphQL = errors.New("GitHub Discussions unavailable")

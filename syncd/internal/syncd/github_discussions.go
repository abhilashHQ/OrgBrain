package syncd

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

const githubDiscussionQuery = `query($owner:String!, $name:String!, $after:String) {
 repository(owner:$owner,name:$name) {
  discussions(first:25,after:$after,orderBy:{field:UPDATED_AT,direction:DESC}) {
   nodes {
    id number title body closed html_url:url updated_at:updatedAt user:author { login }
    tags:labels(first:100) { nodes { name } }
   }
   pageInfo { hasNextPage endCursor }
  }
 }
}`

const githubCommentsQuery = `query($id:ID!, $after:String) {
 node(id:$id) { ... on Discussion {
  comments(first:100,after:$after) {
   nodes {
    body user:author { login } created_at:createdAt id
    replies(first:10) {
     nodes { body user:author { login } created_at:createdAt }
     pageInfo { hasNextPage endCursor }
    }
   }
   pageInfo { hasNextPage endCursor }
  }
 } }
}`

const githubRepliesQuery = `query($id:ID!, $after:String) {
 node(id:$id) { ... on DiscussionComment {
  replies(first:100,after:$after) {
   nodes { body user:author { login } created_at:createdAt }
   pageInfo { hasNextPage endCursor }
  }
 } }
}`

type githubNodes[T any] struct {
	Nodes    []T
	PageInfo struct {
		HasNextPage bool
		EndCursor   string
	}
}

func (nodes githubNodes[T]) next() string {
	if nodes.PageInfo.HasNextPage {
		return nodes.PageInfo.EndCursor
	}
	return ""
}

func (api *githubAPI) graph(ctx context.Context, query string, variables map[string]any, data any) error {
	if variables["after"] == "" {
		variables["after"] = nil
	}
	body, _ := json.Marshal(map[string]any{"query": query, "variables": variables})
	result := struct {
		Data   any
		Errors []json.RawMessage
	}{Data: data}
	_, err := api.request(ctx, "/graphql", body, "", &result)
	if errors.Is(err, ErrAuth) || githubStatus(err, 429) || ctx.Err() != nil {
		return err
	}
	if err != nil || len(result.Errors) > 0 || result.Data == nil {
		return errGitHubGraphQL
	}
	return nil
}

type githubDiscussion struct {
	githubIssue
	ID     string
	Closed bool
	Tags   githubNodes[struct{ Name string }]
}

func (api *githubAPI) discussions(ctx context.Context, repo string, state *githubPosition, since time.Time, emit Emitter) (string, error) {
	owner, name, _ := strings.Cut(repo, "/")
	var result struct {
		Repository struct{ Discussions githubNodes[githubDiscussion] }
	}
	err := api.graph(ctx, githubDiscussionQuery, map[string]any{"owner": owner, "name": name, "after": state.DiscussionNext}, &result)
	if errors.Is(err, errGitHubGraphQL) {
		state.Latest = time.Time{}
		return "", nil
	}
	if err != nil {
		return "", err
	}
	discussions := result.Repository.Discussions
	for _, discussion := range discussions.Nodes {
		if !since.IsZero() && discussion.UpdatedAt.Before(since.Add(-10*time.Minute)) {
			return "", nil
		}
		comments, err := api.discussionComments(ctx, discussion.ID)
		if errors.Is(err, errGitHubGraphQL) {
			state.Latest = time.Time{}
			return "", nil
		}
		if err != nil {
			return "", err
		}
		discussion.State = "open"
		if discussion.Closed {
			discussion.State = "closed"
		}
		discussion.Labels = discussion.Tags.Nodes
		if err := emit.Upsert(discussion.document(repo, "Discussion ", comments)); err != nil {
			return "", err
		}
		if discussion.UpdatedAt.After(state.Latest) {
			state.Latest = discussion.UpdatedAt
		}
	}
	return discussions.next(), nil
}

func (api *githubAPI) discussionComments(ctx context.Context, id string) ([]githubComment, error) {
	var comments []githubComment
	type comment struct {
		githubComment
		ID      string
		Replies githubNodes[githubComment]
	}
	after := ""
	for {
		var result struct {
			Node struct{ Comments githubNodes[comment] }
		}
		if err := api.graph(ctx, githubCommentsQuery, map[string]any{"id": id, "after": after}, &result); err != nil {
			return nil, err
		}
		for _, entry := range result.Node.Comments.Nodes {
			comments = append(comments, entry.githubComment)
			comments = append(comments, entry.Replies.Nodes...)
			for cursor := entry.Replies.next(); cursor != ""; {
				var replies struct {
					Node struct{ Replies githubNodes[githubComment] }
				}
				if err := api.graph(ctx, githubRepliesQuery, map[string]any{"id": entry.ID, "after": cursor}, &replies); err != nil {
					return nil, err
				}
				comments = append(comments, replies.Node.Replies.Nodes...)
				cursor = replies.Node.Replies.next()
			}
		}
		after = result.Node.Comments.next()
		if after == "" {
			return comments, nil
		}
	}
}

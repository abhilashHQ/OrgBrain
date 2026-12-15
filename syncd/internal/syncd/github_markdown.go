package syncd

import (
	"context"
	"encoding/base64"
	"net/url"
	"path"
	"strings"
)

const githubMaxMarkdown = 200 * 1024

type githubTreeEntry struct {
	Path, Type, SHA string
	Size            int
}

func githubDocumentPath(name string) bool {
	if strings.Contains(name, "/") && !strings.HasPrefix(name, "docs/") {
		return false
	}
	switch strings.ToLower(path.Ext(name)) {
	case ".md", ".markdown", ".mdx", ".mdown":
		return true
	}
	return strings.EqualFold(name, "README") || strings.EqualFold(name, "README.txt") || strings.EqualFold(name, "README.rst")
}

func (api *githubAPI) tree(ctx context.Context, root, ref, prefix string, recursive bool, files map[string]string) error {
	endpoint := root + "/git/trees/" + url.PathEscape(ref)
	if recursive {
		endpoint += "?recursive=1"
	}
	var result struct {
		Tree      []githubTreeEntry
		Truncated bool
	}
	if err := api.get(ctx, endpoint, &result); err != nil {
		return err
	}
	if result.Truncated && recursive {
		// A truncated snapshot is unsafe for deciding which paths to delete.
		return api.tree(ctx, root, ref, prefix, false, files)
	}
	if result.Truncated || result.Tree == nil {
		return errGitHubResponse
	}
	for _, entry := range result.Tree {
		name := prefix + entry.Path
		if entry.Type == "tree" && !recursive && (name == "docs" || prefix != "") {
			if err := api.tree(ctx, root, entry.SHA, name+"/", false, files); err != nil {
				return err
			}
		}
		if entry.Type == "blob" && entry.Size <= githubMaxMarkdown && githubDocumentPath(name) {
			files[name] = entry.SHA
		}
	}
	return nil
}

func (api *githubAPI) markdown(ctx context.Context, repo, branch string, progress *githubProgress, emit Emitter) error {
	if branch == "" {
		return nil
	}
	root := "/repos/" + repo
	var head struct{ SHA string }
	etag := progress.ETag
	if branch != progress.Branch {
		etag = ""
	}
	headers, err := api.request(ctx, root+"/commits/"+url.PathEscape(branch), nil, etag, &head)
	if githubStatus(err, 403) || githubStatus(err, 404) {
		return nil
	}
	if githubStatus(err, 409) {
		// Empty repositories have no head.
		head.SHA = ""
	} else if err != nil {
		return err
	} else if head.SHA == "" {
		if etag != "" {
			return nil
		}
		return errGitHubResponse
	}
	progress.ETag = headers.Get("ETag")
	if progress.Head == head.SHA && branch == progress.Branch {
		return nil
	}
	files := make(map[string]string)
	if head.SHA != "" {
		if err := api.tree(ctx, root, branch, "", true, files); err != nil {
			return err
		}
	}
	for name, sha := range files {
		if progress.Files[name] == sha && branch == progress.Branch {
			continue
		}
		var blob struct{ Content, Encoding string }
		err := api.get(ctx, root+"/git/blobs/"+url.PathEscape(sha), &blob)
		if err != nil && !githubStatus(err, 404) && !githubStatus(err, 403) {
			return err
		}
		content, decodeErr := base64.StdEncoding.DecodeString(blob.Content)
		if decodeErr != nil || blob.Encoding != "base64" || len(content) > githubMaxMarkdown {
			err = errGitHubResponse
		}
		link := url.URL{Scheme: "https", Host: "github.com", Path: "/" + repo + "/blob/" + branch + "/" + name}
		doc := RawDoc{ExternalID: repo + ":" + name, Title: repo + " " + name, Body: string(content), URL: link.String(), Visibility: "workspace", Err: err}
		if err := emit.Upsert(doc); err != nil {
			return err
		}
	}
	for name := range progress.Files {
		if _, ok := files[name]; !ok {
			if err := emit.Delete(repo + ":" + name); err != nil {
				return err
			}
		}
	}
	progress.Files = files
	progress.Head = head.SHA
	progress.Branch = branch
	return nil
}

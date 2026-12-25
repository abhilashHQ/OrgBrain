package syncd

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

type githubConnector struct {
	baseURL, loginURL string
	pat               bool
	limiter           limiter
}

func isGitHub(kind string) bool { return kind == "github" || kind == "github_pat" }

func (g githubConnector) Kind() string {
	if g.pat {
		return "github_pat"
	}
	return "github"
}

func (g githubConnector) Auth() AuthSpec {
	if g.pat {
		return Token
	}
	return DeviceCode
}

func (g githubConnector) DeviceConfig() DeviceSpec {
	return DeviceSpec{DeviceURL: g.loginURL + "/device/code", TokenURL: g.loginURL + "/oauth/access_token", Scopes: []string{"repo", "read:org"}}
}

func (githubConnector) TokenFields() []Field {
	return []Field{{Name: "token", Label: "personal access token", Secret: true, Help: "Fine-grained or classic GitHub token. See docs/github.md for read permissions."}}
}

type githubAPI struct {
	githubConnector
	token string
}

var errGitHubResponse = errors.New("invalid GitHub response")

func (g githubConnector) client(raw json.RawMessage) (*githubAPI, error) {
	var credentials struct {
		Token       string
		AccessToken string `json:"access_token"`
	}
	if json.Unmarshal(raw, &credentials) != nil {
		return nil, ErrAuth
	}
	token := credentials.AccessToken
	if g.pat {
		token = credentials.Token
	}
	if strings.TrimSpace(token) == "" {
		return nil, ErrAuth
	}
	return &githubAPI{g, strings.TrimSpace(token)}, nil
}

type githubUser struct{ Login string }

func (g githubConnector) Validate(ctx context.Context, raw json.RawMessage) (AccountInfo, error) {
	api, err := g.client(raw)
	if err != nil {
		return AccountInfo{}, err
	}
	var user githubUser
	if err := api.get(ctx, "/user", &user); err != nil {
		return AccountInfo{}, err
	}
	if user.Login == "" {
		return AccountInfo{}, errGitHubResponse
	}
	return AccountInfo{Label: user.Login}, nil
}

func githubDelay(headers http.Header) time.Duration {
	seconds, _ := strconv.Atoi(headers.Get("Retry-After"))
	delay := time.Duration(seconds) * time.Second
	if headers.Get("X-RateLimit-Remaining") == "0" {
		reset, _ := strconv.ParseInt(headers.Get("X-RateLimit-Reset"), 10, 64)
		delay = max(delay, time.Until(time.Unix(reset, 0)))
	}
	return delay
}

// All connections using the same token share GitHub's cooldown, even across page boundaries.
func (api *githubAPI) request(ctx context.Context, path string, body []byte, etag string, result any) (http.Header, error) {
	method := http.MethodGet
	if body != nil {
		method = http.MethodPost
	}
	req, err := http.NewRequestWithContext(ctx, method, api.baseURL+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+api.token)
	req.Header.Set("Accept", "application/vnd.github+json")
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	cooldown := fmt.Sprintf("orgbrain:syncd:github:wait:%x", sha256.Sum256([]byte(api.token)))
	for {
		delay, err := api.limiter.redis.PTTL(ctx, cooldown).Result()
		if err != nil {
			return nil, err
		}
		if delay <= 0 {
			break
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(delay):
		}
	}
	if err := api.limiter.Wait(ctx, api.token); err != nil {
		return nil, err
	}
	response, err := vendorHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	status := response.StatusCode
	if status == 401 {
		return nil, ErrAuth
	}
	delay := githubDelay(response.Header)
	if delay > 0 {
		if err := api.limiter.redis.Set(ctx, cooldown, "1", delay).Err(); err != nil {
			return nil, err
		}
	}
	if status == 304 && etag != "" {
		return response.Header, nil
	}
	if status != 200 {
		if status == 403 && delay > 0 {
			status = 429
		}
		return nil, &VendorError{Status: status, RetryAfter: delay}
	}
	if json.NewDecoder(io.LimitReader(response.Body, 64<<20)).Decode(result) != nil {
		return nil, errGitHubResponse
	}
	return response.Header, nil
}

func (api *githubAPI) get(ctx context.Context, path string, result any) error {
	_, err := api.request(ctx, path, nil, "", result)
	return err
}

func githubStatus(err error, status int) bool {
	var vendor *VendorError
	return errors.As(err, &vendor) && vendor.Status == status
}

func (api *githubAPI) listPage(ctx context.Context, path string, result any) (string, error) {
	headers, err := api.request(ctx, path, nil, "", result)
	if err != nil {
		return "", err
	}
	link := nextLink(headers)
	if link == "" {
		return "", nil
	}
	next, err := url.Parse(link)
	// Follow the vendor's path and query only, never forward a token to a Link host.
	if err != nil || !strings.HasPrefix(next.Path, "/") || next.RequestURI() == path {
		return "", errGitHubResponse
	}
	return next.RequestURI(), nil
}

func nextLink(headers http.Header) string {
	for _, line := range headers.Values("Link") {
		for _, link := range strings.Split(line, ",") {
			target, rel, _ := strings.Cut(link, ";")
			if strings.TrimSpace(rel) == `rel="next"` {
				return strings.Trim(strings.TrimSpace(target), "<>")
			}
		}
	}
	return ""
}

func githubList[T any](ctx context.Context, api *githubAPI, path string) ([]T, error) {
	var items []T
	for path != "" {
		var batch []T
		next, err := api.listPage(ctx, path, &batch)
		if err != nil {
			return nil, err
		}
		items = append(items, batch...)
		path = next
	}
	return items, nil
}

type githubRepo struct {
	FullName      string `json:"full_name"`
	DefaultBranch string `json:"default_branch"`
	Discussions   bool   `json:"has_discussions"`
}

func (api *githubAPI) repos(ctx context.Context) ([]string, error) {
	repos, err := githubList[githubRepo](ctx, api, "/user/repos?per_page=100")
	if err != nil {
		return nil, err
	}
	orgs, err := githubList[githubUser](ctx, api, "/user/orgs?per_page=100")
	// Fine-grained tokens can list repositories without organization membership access.
	if err != nil && !githubStatus(err, 403) {
		return nil, err
	}
	for _, org := range orgs {
		batch, err := githubList[githubRepo](ctx, api, "/orgs/"+url.PathEscape(org.Login)+"/repos?per_page=100")
		if githubStatus(err, 403) || githubStatus(err, 404) {
			continue
		}
		if err != nil {
			return nil, err
		}
		repos = append(repos, batch...)
	}
	names := make([]string, 0, len(repos))
	for _, repo := range repos {
		if validGitHubRepo(repo.FullName) {
			names = append(names, repo.FullName)
		}
	}
	slices.Sort(names)
	return slices.Compact(names), nil
}

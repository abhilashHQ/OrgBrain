package syncd

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata"
)

type atlassianConnector struct {
	baseURL string // Tests only. Requests go to the connection's site when empty.
	limiter limiter
}

func (atlassianConnector) Kind() string   { return "atlassian" }
func (atlassianConnector) Auth() AuthSpec { return Token }
func (atlassianConnector) TokenFields() []Field {
	return []Field{
		{Name: "site", Label: "site URL", Help: "https://<name>.atlassian.net"},
		{Name: "email", Label: "account email", Help: "The Atlassian account that owns the token."},
		{Name: "token", Label: "API token", Secret: true,
			Help: "Created without scopes at id.atlassian.com > Security > API tokens. See docs/atlassian.md."},
	}
}

type atlassianAPI struct {
	atlassianConnector
	site, email, token string
}

// Connection state from the last connect or reconnect.
type atlassianConfig struct {
	AccountID string   `json:"account_id"`
	TimeZone  string   `json:"time_zone"`
	Products  []string `json:"products"`
	Note      string   `json:"note"`
}

var atlassianProducts = []string{"jira", "confluence"}

var atlassianHost = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*\.atlassian\.net$`)

var errAtlassianSite = errors.New("site must be https://<name>.atlassian.net")

func atlassianSite(value string) (string, error) {
	site, err := url.Parse(strings.TrimRight(strings.TrimSpace(value), "/"))
	if err != nil || site.Scheme != "https" || site.User != nil || site.Path != "" || site.RawQuery != "" || site.Fragment != "" ||
		!atlassianHost.MatchString(strings.ToLower(site.Host)) {
		return "", errAtlassianSite
	}
	return "https://" + strings.ToLower(site.Host), nil
}

func (a atlassianConnector) client(raw json.RawMessage) (*atlassianAPI, error) {
	var credentials struct{ Site, Email, Token string }
	if json.Unmarshal(raw, &credentials) != nil {
		return nil, ErrAuth
	}
	email, token := strings.TrimSpace(credentials.Email), strings.TrimSpace(credentials.Token)
	if email == "" || token == "" {
		return nil, ErrAuth
	}
	site, err := atlassianSite(credentials.Site)
	if err != nil {
		return nil, err
	}
	a.baseURL = cmp.Or(a.baseURL, site)
	return &atlassianAPI{a, site, email, token}, nil
}

type atlassianUser struct {
	AccountID   string
	DisplayName string
	TimeZone    string
}

func (u *atlassianUser) name() string {
	if u == nil {
		return ""
	}
	return u.DisplayName
}

func (api *atlassianAPI) myself(ctx context.Context) (atlassianUser, *time.Location, error) {
	var user atlassianUser
	if err := api.get(ctx, "/rest/api/3/myself", &user); err != nil {
		return user, nil, err
	}
	if user.AccountID == "" || user.TimeZone == "" {
		return user, nil, errAtlassianResponse
	}
	zone, err := time.LoadLocation(user.TimeZone)
	return user, zone, err
}

func (api *atlassianAPI) probe(ctx context.Context, product string) error {
	path := "/rest/api/3/project/search"
	if product == "confluence" {
		path = "/wiki/api/v2/spaces?limit=1"
	}
	return api.get(ctx, path, new(struct{}))
}

func (a atlassianConnector) Validate(ctx context.Context, raw json.RawMessage) (AccountInfo, error) {
	api, err := a.client(raw)
	if err != nil {
		return AccountInfo{}, err
	}
	user, _, err := api.myself(ctx)
	if err != nil {
		return AccountInfo{}, err
	}
	config := atlassianConfig{AccountID: user.AccountID, TimeZone: user.TimeZone}
	var unavailable []string
	for _, product := range atlassianProducts {
		err := api.probe(ctx, product)
		var vendor *VendorError
		switch {
		case err == nil:
			config.Products = append(config.Products, product)
		case errors.As(err, &vendor) && (vendor.Status == http.StatusForbidden || vendor.Status == http.StatusNotFound):
			unavailable = append(unavailable, fmt.Sprintf("%s unavailable (status %d)", product, vendor.Status))
		default:
			return AccountInfo{}, err
		}
	}
	if len(config.Products) == 0 {
		return AccountInfo{}, errors.New("neither Jira nor Confluence is available to this account")
	}
	config.Note = strings.Join(append([]string{strings.Join(config.Products, " and ") + " enabled"}, unavailable...), ", ")
	info := AccountInfo{Label: strings.TrimPrefix(api.site, "https://")}
	if info.Config, err = json.Marshal(config); err != nil {
		return AccountInfo{}, err
	}
	// History belongs to the backfill lane.
	now := time.Now().UTC()
	info.IncrementalPosition, err = json.Marshal(atlassianPosition{Since: map[string]time.Time{"jira": now, "confluence": now}})
	return info, err
}

// A body that is not the documented JSON will not improve on retry, so it counts as a refusal.
var errAtlassianResponse = &VendorError{Status: http.StatusBadRequest, Reason: "invalid Atlassian response"}

func atlassianDelay(headers http.Header) time.Duration {
	seconds, _ := strconv.Atoi(headers.Get("Retry-After"))
	delay := time.Duration(seconds) * time.Second
	reset := headers.Get("X-RateLimit-Reset")
	// Documented as ISO 8601 with minute precision.
	for _, layout := range []string{time.RFC3339, "2006-01-02T15:04Z07:00"} {
		if at, err := time.Parse(layout, reset); err == nil {
			delay = max(delay, time.Until(at))
		}
	}
	if epoch, err := strconv.ParseInt(reset, 10, 64); err == nil {
		delay = max(delay, time.Until(time.Unix(epoch, 0)))
	}
	return delay
}

func (api *atlassianAPI) request(ctx context.Context, method, path string, body any, result any) (http.Header, error) {
	var payload io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		payload = bytes.NewReader(encoded)
	}
	account := api.site + " " + strings.ToLower(api.email)
	if err := api.limiter.Wait(ctx, account); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, method, api.baseURL+path, payload)
	if err != nil {
		return nil, err
	}
	req.SetBasicAuth(api.email, api.token)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	response, err := vendorHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	status := response.StatusCode
	// Jira serves a revoked token as an anonymous user: an empty 200 search and 404 issues. Only this header tells.
	login := response.Header.Get("X-Seraph-LoginReason")
	if status == http.StatusUnauthorized || strings.Contains(login, "AUTHENTICATED_FAILED") || strings.Contains(login, "AUTHENTICATION_DENIED") {
		return nil, ErrAuth
	}
	if status == http.StatusOK {
		err := json.NewDecoder(io.LimitReader(response.Body, 64<<20)).Decode(result)
		var syntax *json.SyntaxError
		var mismatch *json.UnmarshalTypeError
		if errors.As(err, &syntax) || errors.As(err, &mismatch) || errors.Is(err, io.EOF) {
			err = errAtlassianResponse
		}
		return response.Header, err
	}
	var delay time.Duration
	// Atlassian also sheds load with a 503 that carries Retry-After.
	if status == http.StatusTooManyRequests || (status == http.StatusServiceUnavailable && response.Header.Get("Retry-After") != "") {
		status = http.StatusTooManyRequests
		if delay = atlassianDelay(response.Header); delay <= 0 {
			delay = time.Minute
		}
		if err := api.limiter.Pause(ctx, account, delay); err != nil {
			return nil, err
		}
	}
	if status < http.StatusBadRequest {
		return nil, errAtlassianResponse
	}
	return nil, &VendorError{Status: status, RetryAfter: delay}
}

func (api *atlassianAPI) get(ctx context.Context, path string, result any) error {
	_, err := api.request(ctx, http.MethodGet, path, nil, result)
	return err
}

// Jira writes offsets as +0000, Confluence as Z.
type atlassianTime struct{ time.Time }

func (t *atlassianTime) UnmarshalJSON(raw []byte) error {
	var value *string
	if err := json.Unmarshal(raw, &value); err != nil || value == nil {
		return err
	}
	at, err := time.Parse(time.RFC3339, *value)
	if err != nil {
		at, err = time.Parse("2006-01-02T15:04:05-0700", *value)
	}
	t.Time = at.UTC()
	return err
}

package syncd

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type googleConnector struct {
	baseURL string
	limiter limiter
	days    int
}

func isGoogle(kind string) bool { return kind == "gmail" || kind == "google_drive" }

func (g googleConnector) Kind() string { return g.limiter.kind }
func (googleConnector) Auth() AuthSpec { return OAuthWeb }

func (g googleConnector) ConnectionScopes() []string {
	if g.Kind() == "gmail" {
		return []string{"personal"}
	}
	return []string{"personal", "workspace"}
}

func (g googleConnector) OAuthConfig(string) OAuthSpec {
	scope := "drive.readonly"
	if g.Kind() == "gmail" {
		scope = "gmail.readonly"
	}
	return OAuthSpec{
		AuthURL: "https://accounts.google.com/o/oauth2/v2/auth", TokenURL: "https://oauth2.googleapis.com/token",
		Scopes:      []string{"https://www.googleapis.com/auth/" + scope},
		ExtraParams: map[string]string{"access_type": "offline", "prompt": "consent"},
	}
}

type googleAPI struct {
	googleConnector
	creds   OAuthCredentials
	account string
	refresh func(context.Context) (json.RawMessage, error)
}

var errGoogleResponse = errors.New("invalid Google response")
var errDriveUnsupported = errors.New("unsupported or oversized Drive file")
var errDriveAccessLost = errors.New("Drive file access lost")

func (g googleConnector) client(raw json.RawMessage, cursor Cursor) (*googleAPI, error) {
	api := &googleAPI{googleConnector: g, account: strings.ToLower(cursor.account), refresh: cursor.refresh}
	if json.Unmarshal(raw, &api.creds) != nil || api.creds.AccessToken == "" {
		return nil, ErrAuth
	}
	if api.account == "" {
		api.account = api.creds.AccessToken
	}
	return api, nil
}

func (api *googleAPI) get(ctx context.Context, path string, query url.Values) (io.ReadCloser, error) {
	if err := api.limiter.WaitN(ctx, api.account, api.cost(path)); err != nil {
		return nil, err
	}
	if api.refresh != nil && needsRefresh(api.creds) {
		raw, err := api.refresh(ctx)
		if err != nil {
			return nil, err
		}
		api.creds = OAuthCredentials{}
		if json.Unmarshal(raw, &api.creds) != nil || api.creds.AccessToken == "" {
			return nil, ErrAuth
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, api.baseURL+path+"?"+query.Encode(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+api.creds.AccessToken)
	response, err := vendorHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	if response.StatusCode == http.StatusOK {
		return response.Body, nil
	}
	defer response.Body.Close()
	status := response.StatusCode
	if status == http.StatusUnauthorized {
		return nil, ErrAuth
	}
	var failure struct {
		Error struct {
			Message string
			Errors  []struct{ Reason string }
		}
	}
	_ = json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(&failure)
	reason := failure.Error.Message
	if len(failure.Error.Errors) > 0 {
		reason = failure.Error.Errors[0].Reason + ": " + reason
	}
	if len(reason) > 200 {
		reason = reason[:200]
	}
	if status == http.StatusForbidden {
		for _, detail := range failure.Error.Errors {
			switch detail.Reason {
			case "rateLimitExceeded", "userRateLimitExceeded", "sharingRateLimitExceeded", "dailyLimitExceeded", "quotaExceeded":
				status = http.StatusTooManyRequests
			case "exportSizeLimitExceeded":
				return nil, errDriveUnsupported
			case "insufficientFilePermissions", "appNotAuthorizedToFile", "teamDriveMembershipRequired":
				return nil, errDriveAccessLost
			case "authError", "insufficientPermissions":
				return nil, ErrAuth
			}
		}
	}
	retry := response.Header.Get("Retry-After")
	seconds, err := strconv.Atoi(retry)
	delay := time.Duration(seconds) * time.Second
	if err != nil {
		if at, err := http.ParseTime(retry); err == nil {
			delay = time.Until(at)
		}
	}
	if status == http.StatusTooManyRequests {
		// Google's per-user quotas are per minute and its 429s rarely carry Retry-After: wait the window out.
		if delay <= 0 {
			delay = time.Minute
		}
		if err := api.limiter.Pause(ctx, api.account, delay); err != nil {
			return nil, err
		}
	}
	return nil, &VendorError{Status: status, RetryAfter: delay, Reason: reason}
}

// Gmail meters quota units per method (developers.google.com/gmail/api/reference/quota); Drive meters requests.
func (api *googleAPI) cost(path string) int {
	if api.Kind() != "gmail" {
		return 1
	}
	switch {
	case path == "profile":
		return 1
	case path == "history":
		return 2
	default:
		return 10
	}
}

func (api *googleAPI) read(ctx context.Context, path string, query url.Values, result any) error {
	body, err := api.get(ctx, path, query)
	if err != nil {
		return err
	}
	defer body.Close()
	if err := json.NewDecoder(body).Decode(result); err != nil {
		return errGoogleResponse
	}
	return nil
}

type googlePosition struct {
	Token string `json:"token,omitempty"`
	Page  string `json:"page,omitempty"`
}

func (g googleConnector) Validate(ctx context.Context, raw json.RawMessage) (AccountInfo, error) {
	api, err := g.client(raw, Cursor{})
	if err != nil {
		return AccountInfo{}, err
	}
	var email, token string
	if g.Kind() == "gmail" {
		var profile struct{ EmailAddress, HistoryID string }
		if err := api.read(ctx, "profile", nil, &profile); err != nil {
			return AccountInfo{}, err
		}
		email, token = profile.EmailAddress, profile.HistoryID
	} else {
		var about struct{ User struct{ EmailAddress string } }
		if err := api.read(ctx, "about", url.Values{"fields": {"user(emailAddress)"}}, &about); err != nil {
			return AccountInfo{}, err
		}
		email = about.User.EmailAddress
		api.account = strings.ToLower(email)
		var start struct{ StartPageToken string }
		if err := api.read(ctx, "changes/startPageToken", url.Values{"supportsAllDrives": {"true"}}, &start); err != nil {
			return AccountInfo{}, err
		}
		token = start.StartPageToken
	}
	if email == "" || token == "" {
		return AccountInfo{}, errGoogleResponse
	}
	position, _ := json.Marshal(googlePosition{Token: token})
	return AccountInfo{Label: email, IncrementalPosition: position}, nil
}

func (g googleConnector) Sync(ctx context.Context, raw json.RawMessage, cursor Cursor, emit Emitter) (Cursor, error) {
	api, err := g.client(raw, cursor)
	if err != nil {
		return cursor, err
	}
	var position googlePosition
	if len(cursor.Position) > 0 && json.Unmarshal(cursor.Position, &position) != nil {
		return cursor, errGoogleResponse
	}
	if cursor.Lane == incremental && position.Token == "" {
		return cursor, errGoogleResponse
	}
	cursor.google = &googlePage{}
	if g.Kind() == "gmail" {
		err = api.gmail(ctx, &cursor, &position, emit)
	} else {
		err = api.drive(ctx, &cursor, &position, emit)
	}
	if err != nil {
		return cursor, err
	}
	cursor.Position, err = json.Marshal(position)
	cursor.Done = cursor.Lane == backfill && position.Page == ""
	cursor.More = cursor.Lane == incremental && position.Page != ""
	return cursor, err
}

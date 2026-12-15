package syncd

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// 2026-12-01 makes search return only the title property.
const notionVersion = "2025-09-03"

type notionConnector struct {
	baseURL string
	limiter limiter
}

func (notionConnector) Kind() string   { return "notion" }
func (notionConnector) Auth() AuthSpec { return Token }
func (notionConnector) TokenFields() []Field {
	return []Field{{Name: "token", Label: "internal integration secret", Secret: true,
		Help: "From the integration's configuration page. Share pages with it first, see docs/notion.md."}}
}

type notionAPI struct {
	notionConnector
	token string
}

var errNotionResponse = errors.New("invalid Notion response")

func (n notionConnector) client(raw json.RawMessage) (*notionAPI, error) {
	var credentials struct{ Token string }
	if json.Unmarshal(raw, &credentials) != nil || strings.TrimSpace(credentials.Token) == "" {
		return nil, ErrAuth
	}
	return &notionAPI{n, strings.TrimSpace(credentials.Token)}, nil
}

func (n notionConnector) Validate(ctx context.Context, raw json.RawMessage) (AccountInfo, error) {
	api, err := n.client(raw)
	if err != nil {
		return AccountInfo{}, err
	}
	var bot struct {
		Name string
		Bot  *struct {
			WorkspaceName string `json:"workspace_name"`
		}
	}
	if err := api.request(ctx, http.MethodGet, "/v1/users/me", nil, &bot); err != nil {
		return AccountInfo{}, err
	}
	if bot.Bot == nil {
		return AccountInfo{}, errNotionResponse
	}
	label := bot.Bot.WorkspaceName
	if label == "" {
		label = bot.Name
	}
	if label == "" {
		return AccountInfo{}, errNotionResponse
	}
	// History belongs to the backfill lane.
	position, err := json.Marshal(notionPosition{Since: time.Now().UTC()})
	return AccountInfo{Label: label, IncrementalPosition: position}, err
}

func (api *notionAPI) request(ctx context.Context, method, path string, body any, result any) error {
	var payload io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return err
		}
		payload = bytes.NewReader(encoded)
	}
	if err := api.limiter.Wait(ctx, api.token); err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, method, api.baseURL+path, payload)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+api.token)
	req.Header.Set("Notion-Version", notionVersion)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	response, err := vendorHTTP.Do(req)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	status := response.StatusCode
	if status == http.StatusUnauthorized {
		return ErrAuth
	}
	if status == http.StatusOK {
		if json.NewDecoder(io.LimitReader(response.Body, 64<<20)).Decode(result) != nil {
			return errNotionResponse
		}
		return nil
	}
	var failure struct{ Code string }
	_ = json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(&failure)
	seconds, _ := strconv.Atoi(response.Header.Get("Retry-After"))
	delay := time.Duration(seconds) * time.Second
	// 529 is Notion's overload signal and carries Retry-After like a 429.
	if status == http.StatusTooManyRequests || status == 529 {
		status = http.StatusTooManyRequests
		if delay <= 0 {
			delay = time.Minute
		}
		if err := api.limiter.Pause(ctx, api.token, delay); err != nil {
			return err
		}
	}
	return &VendorError{Status: status, RetryAfter: delay, Reason: failure.Code}
}

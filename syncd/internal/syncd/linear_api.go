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

type linearConnector struct {
	baseURL string
	limiter limiter
}

func (linearConnector) Kind() string   { return "linear" }
func (linearConnector) Auth() AuthSpec { return Token }
func (linearConnector) TokenFields() []Field {
	return []Field{{Name: "api_key", Label: "personal API key", Secret: true,
		Help: "Settings > Security & access > Personal API keys. See docs/linear.md."}}
}

type linearAPI struct {
	linearConnector
	key string
}

var errLinearResponse = errors.New("invalid Linear response")
var errLinearNotFound = errors.New("Linear entity not found")

func (l linearConnector) client(raw json.RawMessage) (*linearAPI, error) {
	var credentials struct {
		Key string `json:"api_key"`
	}
	if json.Unmarshal(raw, &credentials) != nil || strings.TrimSpace(credentials.Key) == "" {
		return nil, ErrAuth
	}
	return &linearAPI{l, strings.TrimSpace(credentials.Key)}, nil
}

func (l linearConnector) Validate(ctx context.Context, raw json.RawMessage) (AccountInfo, error) {
	api, err := l.client(raw)
	if err != nil {
		return AccountInfo{}, err
	}
	var result struct {
		Viewer       struct{ Name string }
		Organization struct{ Name, URLKey string }
	}
	if err := api.query(ctx, `query { viewer { name } organization { name urlKey } }`, nil, &result); err != nil {
		return AccountInfo{}, err
	}
	if result.Organization.Name == "" {
		return AccountInfo{}, errLinearResponse
	}
	// History belongs to the backfill lane.
	now := time.Now().UTC()
	since := make(map[string]time.Time, len(linearEntities))
	for _, entity := range linearEntities {
		since[entity.name] = now
	}
	position, err := json.Marshal(linearPosition{Since: since})
	return AccountInfo{Label: result.Organization.Name, IncrementalPosition: position}, err
}

// Linear's windows are hourly. Reset headers are epoch milliseconds, and are only binding once a budget is spent.
func linearReset(headers http.Header) time.Duration {
	var delay time.Duration
	for _, budget := range []string{"Requests", "Complexity", "Endpoint-Requests"} {
		if headers.Get("X-RateLimit-"+budget+"-Remaining") != "0" {
			continue
		}
		if ms, err := strconv.ParseInt(headers.Get("X-RateLimit-"+budget+"-Reset"), 10, 64); err == nil {
			delay = max(delay, time.Until(time.UnixMilli(ms)))
		}
	}
	return delay
}

func (api *linearAPI) query(ctx context.Context, query string, variables map[string]any, result any) error {
	payload, err := json.Marshal(map[string]any{"query": query, "variables": variables})
	if err != nil {
		return err
	}
	if err := api.limiter.Wait(ctx, api.key); err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, api.baseURL, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	// Personal API keys go in the header as is, without Bearer.
	req.Header.Set("Authorization", api.key)
	req.Header.Set("Content-Type", "application/json")
	response, err := vendorHTTP.Do(req)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	status := response.StatusCode
	if status == http.StatusUnauthorized {
		return ErrAuth
	}
	delay := linearReset(response.Header)
	var body struct {
		Data   json.RawMessage
		Errors []struct {
			Message    string
			Extensions struct{ Code string }
		}
	}
	decoded := json.NewDecoder(io.LimitReader(response.Body, 64<<20)).Decode(&body) == nil
	code, notFound := "", false
	for _, failure := range body.Errors {
		notFound = notFound || strings.HasPrefix(failure.Message, "Entity not found")
		switch failure.Extensions.Code {
		case "AUTHENTICATION_ERROR":
			return ErrAuth
		case "RATELIMITED":
			status = http.StatusTooManyRequests
		}
		if code == "" {
			code = failure.Extensions.Code
		}
	}
	if status == http.StatusTooManyRequests {
		if seconds, err := strconv.Atoi(response.Header.Get("Retry-After")); err == nil && seconds > 0 {
			delay = max(delay, time.Duration(seconds)*time.Second)
		}
		if delay <= 0 {
			delay = time.Minute
		}
	}
	// Every lane on this key waits out a spent budget, not just the request that saw it.
	if delay > 0 {
		if err := api.limiter.Pause(ctx, api.key, delay); err != nil {
			return err
		}
	}
	if notFound && status != http.StatusTooManyRequests && status < 500 {
		return errLinearNotFound
	}
	if status != http.StatusOK || len(body.Errors) > 0 {
		if status == http.StatusOK {
			status = http.StatusBadRequest
		}
		return &VendorError{Status: status, RetryAfter: delay, Reason: code}
	}
	if !decoded || json.Unmarshal(body.Data, result) != nil {
		return errLinearResponse
	}
	return nil
}

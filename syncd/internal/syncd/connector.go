package syncd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"time"
)

const (
	incremental = "incremental"
	backfill    = "backfill"
)

type AuthSpec string

const (
	OAuthWeb      AuthSpec = "oauth_web"
	OAuthLoopback AuthSpec = "oauth_loopback"
	DeviceCode    AuthSpec = "device_code"
	Token         AuthSpec = "token"
)

type AccountInfo struct {
	Label               string
	IncrementalPosition json.RawMessage
	// Non-secret settings shared by both lanes, refreshed on reconnect. Nil keeps what is stored.
	Config json.RawMessage
}

type OAuthConnector interface {
	OAuthConfig(publicURL string) OAuthSpec
}

type OAuthSpec struct {
	AuthURL, TokenURL string
	// Empty values use SYNCD_<KIND>_CLIENT_ID and _CLIENT_SECRET.
	ClientID, ClientSecret string
	Scopes                 []string
	ExtraParams            map[string]string
}

type DeviceConnector interface {
	DeviceConfig() DeviceSpec
}

type DeviceSpec struct {
	DeviceURL, TokenURL, ClientID string
	Scopes                        []string
}

type TokenConnector interface {
	TokenFields() []Field
}

type Field struct {
	Name   string `json:"name"`
	Label  string `json:"label"`
	Secret bool   `json:"secret"`
	Help   string `json:"help"`
}

// Connectors are workspace-only unless they explicitly support personal data.
type ScopedConnector interface {
	ConnectionScopes() []string
}

// Sync fetches one page. Position belongs to the connector. Done idles a backfill.
type Cursor struct {
	ConnectionID string
	Lane         string
	Position     json.RawMessage
	Config       json.RawMessage
	Done         bool
	More         bool // Continue a multi-page poll before waiting for the next interval.
	slack        *slackPage
	account      string
	personal     bool
	google       *googlePage
	github       *githubPage
	sweep        *sweepPage
	refresh      func(context.Context) (json.RawMessage, error)
	stored       func(context.Context, []string) (map[string]time.Time, error)
	missing      func(context.Context, time.Time, []string) ([]string, error)
}

type Connector interface {
	Kind() string
	Auth() AuthSpec
	Validate(context.Context, json.RawMessage) (AccountInfo, error)
	Sync(context.Context, json.RawMessage, Cursor, Emitter) (Cursor, error)
}

type RawDoc struct {
	ExternalID, Title, Body, URL, Author string
	UpdatedAt                            time.Time
	Visibility                           string
	Principals                           []string
	Meta                                 map[string]any
	// Set when one connection feeds several sources. Empty means the connection kind.
	Source string
	// A permanent per-item error advances the page without losing the failed ID.
	Err error
}

// syncNote is a doc error whose text is safe to store in sync_errors.
type syncNote string

func (n syncNote) Error() string { return string(n) }

type Emitter interface {
	Upsert(RawDoc) error
	Delete(externalID string) error
}

type change struct {
	doc     RawDoc
	deleted bool
}

type page []change

func (p *page) Upsert(doc RawDoc) error {
	*p = append(*p, change{doc: doc})
	return nil
}

func (p *page) Delete(externalID string) error {
	*p = append(*p, change{doc: RawDoc{ExternalID: externalID}, deleted: true})
	return nil
}

var ErrAuth = errors.New("credentials revoked or expired")

type VendorError struct {
	Status     int
	RetryAfter time.Duration
	Reason     string
}

func (e *VendorError) Error() string {
	if e.Reason != "" {
		return fmt.Sprintf("vendor request failed: status %d (%s)", e.Status, e.Reason)
	}
	return fmt.Sprintf("vendor request failed: status %d", e.Status)
}

func backoff(attempt int) time.Duration {
	ceiling := min(time.Second<<min(attempt, 10), 10*time.Minute)
	return rand.N(ceiling)
}

func retryDelay(err error, attempt int) time.Duration {
	var vendor *VendorError
	if errors.As(err, &vendor) && vendor.Status == 429 && vendor.RetryAfter > 0 {
		return vendor.RetryAfter
	}
	return backoff(attempt)
}

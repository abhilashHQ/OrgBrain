package syncd

import (
	"context"
	"encoding/json"
	"errors"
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
	Label string
}

// Sync fetches one page. Position belongs to the connector. Done idles a backfill.
type Cursor struct {
	ConnectionID string
	Lane         string
	Position     json.RawMessage
	Done         bool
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
	// A permanent per-item error advances the page without losing the failed ID.
	Err error
}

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
}

func (e *VendorError) Error() string { return "vendor request failed" }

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

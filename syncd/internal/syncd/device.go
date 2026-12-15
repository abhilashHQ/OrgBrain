package syncd

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

const devicePrefix = "orgbrain:syncd:device:"

type deviceGrant struct {
	DeviceCode      string `json:"device_code"`
	UserCode        string `json:"user_code"`
	VerificationURI string `json:"verification_uri"`
	ExpiresIn       int    `json:"expires_in"`
	Interval        int    `json:"interval"`
}

type deviceFlow struct {
	connectIntent
	Status     string      `json:"status"`
	Connection *connection `json:"connection,omitempty"`
	Error      string      `json:"error,omitempty"`
	Deadline   time.Time   `json:"deadline"`
}

func (e *engine) startDevice(w http.ResponseWriter, r *http.Request, intent connectIntent, spec DeviceSpec) {
	ctx := r.Context()
	params := url.Values{"client_id": {spec.ClientID}, "scope": {strings.Join(spec.Scopes, " ")}}
	var grant deviceGrant
	status, err := postForm(ctx, spec.DeviceURL, params, &grant)
	uri, parseErr := url.Parse(grant.VerificationURI)
	if err != nil || status != http.StatusOK || grant.DeviceCode == "" || grant.UserCode == "" ||
		grant.ExpiresIn <= 0 || grant.Interval < 0 || parseErr != nil || uri.Host == "" || (uri.Scheme != "https" && uri.Scheme != "http") {
		http.Error(w, "device authorization failed", http.StatusBadGateway)
		return
	}
	if grant.Interval == 0 {
		grant.Interval = 5
	}
	id := rand.Text()
	lifetime := time.Duration(grant.ExpiresIn) * time.Second
	flow := deviceFlow{connectIntent: intent, Status: "pending", Deadline: time.Now().Add(lifetime)}
	data, _ := json.Marshal(flow)
	// Keep the result available after expiry even if the polling process dies.
	if err := e.redis.Set(ctx, devicePrefix+id, data, lifetime+10*time.Minute).Err(); err != nil {
		http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
		return
	}
	e.pollers.Go(func() { e.pollDevice(id, flow, grant, spec) })
	respond(w, http.StatusOK, map[string]any{
		"type": "device", "flow_id": id, "user_code": grant.UserCode, "verification_uri": grant.VerificationURI,
		"expires_in": grant.ExpiresIn, "interval": grant.Interval,
	})
}

func (e *engine) pollDevice(id string, flow deviceFlow, grant deviceGrant, spec DeviceSpec) {
	ctx, cancel := context.WithDeadline(context.Background(), flow.Deadline)
	defer cancel()
	params := url.Values{
		"grant_type": {"urn:ietf:params:oauth:grant-type:device_code"},
		"client_id":  {spec.ClientID}, "device_code": {grant.DeviceCode},
	}
	interval := time.Duration(grant.Interval) * time.Second
	for flow.Status == "pending" {
		select {
		case <-e.shutdown:
			return
		case <-ctx.Done():
			flow.Status = "expired"
			continue
		case <-time.After(interval):
		}
		creds, failure := exchange(ctx, spec.TokenURL, params)
		switch {
		case ctx.Err() != nil || failure == "expired_token":
			flow.Status = "expired"
		case failure == "authorization_pending":
		case failure == "slow_down":
			interval += 5 * time.Second
		case failure == "access_denied":
			flow.Status, flow.Error = "failed", "access_denied"
		case failure != "":
			flow.Status, flow.Error = "failed", "token_failed"
		default:
			encoded, _ := json.Marshal(creds)
			result, err := e.finish(ctx, flow.connectIntent, encoded)
			if err != nil {
				flow.Status, flow.Error = "failed", "connect_failed"
			} else {
				flow.Status, flow.Connection = "connected", &result
			}
		}
	}
	data, _ := json.Marshal(flow)
	if err := e.redis.Set(context.Background(), devicePrefix+id, data, 10*time.Minute).Err(); err != nil {
		slog.Error("could not save device authorization result", "kind", flow.Kind, "status", flow.Status)
	}
}

func (e *engine) flow(w http.ResponseWriter, r *http.Request) {
	data, err := e.redis.Get(r.Context(), devicePrefix+r.PathValue("flow_id")).Bytes()
	var flow deviceFlow
	if errors.Is(err, redis.Nil) {
		http.Error(w, "flow not found", http.StatusNotFound)
		return
	}
	if err != nil || json.Unmarshal(data, &flow) != nil {
		http.Error(w, "flow unavailable", http.StatusServiceUnavailable)
		return
	}
	if flow.Status == "pending" && time.Now().After(flow.Deadline) {
		flow.Status = "expired"
	}
	respond(w, http.StatusOK, flow)
}

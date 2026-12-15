package syncd

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

const oauthPrefix = "orgbrain:syncd:oauth:"

type oauthState struct {
	connectIntent
	Verifier string
}

type OAuthCredentials struct {
	AccessToken  string    `json:"access_token"`
	RefreshToken string    `json:"refresh_token,omitempty"`
	Expiry       time.Time `json:"expiry,omitzero"`
}

func challenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func (e *engine) callbackURL(kind string) string {
	return e.publicURL + "/api/oauth/callback/" + kind
}

func (e *engine) startOAuth(w http.ResponseWriter, r *http.Request, intent connectIntent, spec OAuthSpec) {
	endpoint, err := url.Parse(spec.AuthURL)
	if err != nil || endpoint.Host == "" {
		http.Error(w, "invalid authorization endpoint", http.StatusConflict)
		return
	}
	state := rand.Text()
	verifier := rand.Text() + rand.Text()
	data, _ := json.Marshal(oauthState{intent, verifier})
	if err := e.redis.Set(r.Context(), oauthPrefix+state, data, 10*time.Minute).Err(); err != nil {
		http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
		return
	}
	query := endpoint.Query()
	for name, value := range spec.ExtraParams {
		query.Set(name, value)
	}
	query.Set("response_type", "code")
	query.Set("client_id", spec.ClientID)
	query.Set("scope", strings.Join(spec.Scopes, " "))
	query.Set("redirect_uri", e.callbackURL(intent.Kind))
	query.Set("state", state)
	query.Set("code_challenge_method", "S256")
	query.Set("code_challenge", challenge(verifier))
	endpoint.RawQuery = query.Encode()
	respond(w, http.StatusOK, map[string]string{"type": "redirect", "url": endpoint.String()})
}

var vendorHTTP = http.Client{
	Timeout:       10 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func postForm(ctx context.Context, endpoint string, params url.Values, result any) (int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(params.Encode()))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	resp, err := vendorHTTP.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	return resp.StatusCode, json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(result)
}

func exchange(ctx context.Context, endpoint string, params url.Values) (OAuthCredentials, string) {
	var response struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int    `json:"expires_in"`
		Error        string `json:"error"`
	}
	status, err := postForm(ctx, endpoint, params, &response)
	if err == nil && response.Error != "" {
		return OAuthCredentials{}, response.Error
	}
	if err != nil || status != http.StatusOK || response.AccessToken == "" || response.ExpiresIn < 0 {
		return OAuthCredentials{}, "token_failed"
	}
	creds := OAuthCredentials{AccessToken: response.AccessToken, RefreshToken: response.RefreshToken}
	if response.ExpiresIn > 0 {
		creds.Expiry = time.Now().UTC().Add(time.Duration(response.ExpiresIn) * time.Second)
	}
	return creds, ""
}

func (spec OAuthSpec) params(grant string) url.Values {
	params := url.Values{"client_id": {spec.ClientID}, "grant_type": {grant}}
	if spec.ClientSecret != "" {
		params.Set("client_secret", spec.ClientSecret)
	}
	return params
}

func (e *engine) callback(w http.ResponseWriter, r *http.Request) {
	ctx, query := r.Context(), r.URL.Query()
	redirect := func(result string) {
		http.Redirect(w, r, e.publicURL+"/connectors?"+result, http.StatusFound)
	}
	var state oauthState
	data, err := e.redis.GetDel(ctx, oauthPrefix+query.Get("state")).Bytes()
	if err != nil || json.Unmarshal(data, &state) != nil || state.Kind != r.PathValue("kind") {
		redirect("error=invalid_state")
		return
	}
	connector := e.connectors[state.Kind]
	if query.Get("error") != "" || query.Get("code") == "" {
		redirect("error=access_denied")
		return
	}
	if connector == nil || (connector.Auth() != OAuthWeb && connector.Auth() != OAuthLoopback) || !e.describe(connector).Configured {
		redirect("error=not_configured")
		return
	}
	spec := e.oauthSpec(connector)
	params := spec.params("authorization_code")
	params.Set("code", query.Get("code"))
	params.Set("redirect_uri", e.callbackURL(state.Kind))
	params.Set("code_verifier", state.Verifier)
	creds, failure := exchange(ctx, spec.TokenURL, params)
	if failure != "" {
		redirect("error=token_failed")
		return
	}
	encoded, _ := json.Marshal(creds)
	result, err := e.finish(ctx, state.connectIntent, encoded)
	if err != nil {
		redirect("error=connect_failed")
		return
	}
	redirect("connected=" + url.QueryEscape(result.ID))
}

func needsRefresh(creds OAuthCredentials) bool {
	return !creds.Expiry.IsZero() && !creds.Expiry.After(time.Now().Add(2*time.Minute))
}

func (spec OAuthSpec) refresh(ctx context.Context, previous OAuthCredentials) (OAuthCredentials, error) {
	if previous.RefreshToken == "" {
		return OAuthCredentials{}, ErrAuth
	}
	params := spec.params("refresh_token")
	params.Set("refresh_token", previous.RefreshToken)
	fresh, failure := exchange(ctx, spec.TokenURL, params)
	if failure == "invalid_grant" {
		return OAuthCredentials{}, ErrAuth
	}
	if failure != "" {
		return OAuthCredentials{}, errors.New("refresh failed")
	}
	if fresh.RefreshToken == "" {
		fresh.RefreshToken = previous.RefreshToken
	}
	return fresh, nil
}

func (e *engine) pageCredentials(ctx context.Context, job lease, connector Connector) (json.RawMessage, error) {
	raw, err := e.cipher.Open(nil, nil, job.ciphertext, []byte(job.id))
	if err != nil {
		return nil, ErrAuth
	}
	if connector.Auth() == Token {
		return raw, nil
	}
	var creds OAuthCredentials
	if json.Unmarshal(raw, &creds) != nil || creds.AccessToken == "" {
		return nil, ErrAuth
	}
	if !needsRefresh(creds) {
		return raw, nil
	}
	if !e.describe(connector).Configured {
		return nil, errors.New("connector not configured")
	}
	// Both lanes can claim the same expiring token. Serialize refresh and read
	// the current row again since the vendor may rotate the refresh token.
	err = pgx.BeginFunc(ctx, e.db, func(tx pgx.Tx) error {
		if err := job.lock(ctx, tx); err != nil {
			return err
		}
		var ciphertext []byte
		if err := tx.QueryRow(ctx, "SELECT creds_ciphertext FROM connections WHERE id=$1", job.id).Scan(&ciphertext); err != nil {
			return err
		}
		raw, err = e.cipher.Open(nil, nil, ciphertext, []byte(job.id))
		creds = OAuthCredentials{}
		if err != nil || json.Unmarshal(raw, &creds) != nil {
			return ErrAuth
		}
		if !needsRefresh(creds) {
			return nil
		}
		var spec OAuthSpec
		if connector.Auth() == DeviceCode {
			device := deviceSpec(connector)
			spec = OAuthSpec{TokenURL: device.TokenURL, ClientID: device.ClientID}
		} else {
			spec = e.oauthSpec(connector)
		}
		fresh, err := spec.refresh(ctx, creds)
		if err != nil {
			return err
		}
		raw, _ = json.Marshal(fresh)
		ciphertext = e.cipher.Seal(nil, nil, raw, []byte(job.id))
		_, err = tx.Exec(ctx, "UPDATE connections SET creds_ciphertext=$2 WHERE id=$1", job.id, ciphertext)
		return err
	})
	return raw, err
}

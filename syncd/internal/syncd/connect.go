package syncd

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"os"
	"slices"
	"strings"
)

type kindInfo struct {
	Kind       string   `json:"kind"`
	Auth       AuthSpec `json:"auth"`
	Scopes     []string `json:"scopes"`
	Fields     []Field  `json:"fields"`
	Configured bool     `json:"configured"`
	Reason     string   `json:"reason,omitempty"`
}

func (e *engine) oauthSpec(connector Connector) OAuthSpec {
	spec := connector.(OAuthConnector).OAuthConfig(e.publicURL)
	prefix := "SYNCD_" + strings.ToUpper(connector.Kind())
	if isGoogle(connector.Kind()) {
		prefix = "SYNCD_GOOGLE"
	}
	if spec.ClientID == "" {
		spec.ClientID = os.Getenv(prefix + "_CLIENT_ID")
	}
	if spec.ClientSecret == "" {
		spec.ClientSecret = os.Getenv(prefix + "_CLIENT_SECRET")
	}
	return spec
}

func deviceSpec(connector Connector) DeviceSpec {
	spec := connector.(DeviceConnector).DeviceConfig()
	if spec.ClientID == "" {
		spec.ClientID = os.Getenv("SYNCD_" + strings.ToUpper(connector.Kind()) + "_CLIENT_ID")
	}
	return spec
}

func (e *engine) describe(connector Connector) kindInfo {
	info := kindInfo{Kind: connector.Kind(), Auth: connector.Auth(), Scopes: []string{"workspace"}, Fields: []Field{}}
	if scoped, ok := connector.(ScopedConnector); ok {
		info.Scopes = scoped.ConnectionScopes()
	}
	prefix := "set SYNCD_" + strings.ToUpper(info.Kind)
	info.Reason = "connector not configured"
	switch info.Auth {
	case OAuthWeb, OAuthLoopback:
		if _, ok := connector.(OAuthConnector); ok {
			spec := e.oauthSpec(connector)
			switch {
			case isGoogle(info.Kind) && (spec.ClientID == "" || spec.ClientSecret == ""):
				info.Reason = "set SYNCD_GOOGLE_CLIENT_ID and SYNCD_GOOGLE_CLIENT_SECRET, see docs/google.md"
			case spec.ClientID == "":
				info.Reason = prefix + "_CLIENT_ID"
			case spec.ClientSecret == "" && info.Auth == OAuthWeb:
				info.Reason = prefix + "_CLIENT_SECRET"
			case spec.TokenURL != "" && spec.AuthURL != "":
				info.Reason = ""
			}
		}
	case DeviceCode:
		if _, ok := connector.(DeviceConnector); ok {
			spec := deviceSpec(connector)
			if spec.ClientID == "" {
				info.Reason = prefix + "_CLIENT_ID"
			} else if spec.DeviceURL != "" && spec.TokenURL != "" {
				info.Reason = ""
			}
		}
	case Token:
		if token, ok := connector.(TokenConnector); ok {
			if fields := token.TokenFields(); len(fields) > 0 {
				info.Fields = fields
				info.Reason = ""
			}
		}
	}
	info.Configured = info.Reason == ""
	return info
}

func (e *engine) kinds(w http.ResponseWriter, r *http.Request) {
	kinds := make([]kindInfo, 0, len(e.connectors))
	for _, kind := range slices.Sorted(maps.Keys(e.connectors)) {
		kinds = append(kinds, e.describe(e.connectors[kind]))
	}
	respond(w, http.StatusOK, kinds)
}

type connectIntent struct {
	WorkspaceID  string `json:"workspace_id"`
	UserID       string `json:"user_id"`
	Kind         string `json:"kind"`
	Scope        string `json:"scope"`
	ConnectionID string `json:"connection_id,omitempty"`
}

var errValidation = errors.New("validation failed")

func (e *engine) finish(ctx context.Context, intent connectIntent, creds json.RawMessage) (connection, error) {
	account, err := e.connectors[intent.Kind].Validate(ctx, creds)
	if err != nil {
		return connection{}, errValidation
	}
	result := connection{ID: intent.ConnectionID, WorkspaceID: intent.WorkspaceID, Kind: intent.Kind,
		Scope: intent.Scope, AccountLabel: account.Label}
	if intent.Scope == "personal" {
		result.OwnerUserID = &intent.UserID
	}
	return e.saveConnection(ctx, result, &intent.UserID, creds, account.IncrementalPosition)
}

func (e *engine) connect(w http.ResponseWriter, r *http.Request) {
	var input struct {
		connectIntent
		Fields map[string]string `json:"fields"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil || decoder.Decode(new(any)) != io.EOF ||
		strings.TrimSpace(input.WorkspaceID) == "" || strings.TrimSpace(input.UserID) == "" {
		http.Error(w, "invalid connection", http.StatusBadRequest)
		return
	}
	ctx := r.Context()
	intent := input.connectIntent
	intent.ConnectionID = r.PathValue("id")
	if id := intent.ConnectionID; id != "" {
		err := e.db.QueryRow(ctx, `
			SELECT kind,scope FROM connections WHERE id=$1 AND workspace_id=$2
			AND (scope='workspace' OR owner_user_id=$3)`, id, intent.WorkspaceID, intent.UserID).
			Scan(&intent.Kind, &intent.Scope)
		if err != nil {
			databaseError(w, err)
			return
		}
	}
	connector := e.connectors[intent.Kind]
	if connector == nil {
		http.Error(w, "unknown connector", http.StatusBadRequest)
		return
	}
	info := e.describe(connector)
	if !info.Configured {
		http.Error(w, info.Reason, http.StatusConflict)
		return
	}
	if !slices.Contains(info.Scopes, intent.Scope) || len(input.Fields) != len(info.Fields) {
		http.Error(w, "invalid scope or fields", http.StatusBadRequest)
		return
	}
	switch info.Auth {
	case OAuthWeb, OAuthLoopback:
		e.startOAuth(w, r, intent, e.oauthSpec(connector))
	case DeviceCode:
		e.startDevice(w, r, intent, deviceSpec(connector))
	case Token:
		for _, field := range info.Fields {
			if strings.TrimSpace(input.Fields[field.Name]) == "" {
				http.Error(w, "missing token field", http.StatusBadRequest)
				return
			}
		}
		creds, _ := json.Marshal(input.Fields)
		result, err := e.finish(ctx, intent, creds)
		if errors.Is(err, errValidation) {
			http.Error(w, err.Error(), http.StatusBadRequest)
		} else if err != nil {
			databaseError(w, err)
		} else {
			respond(w, http.StatusOK, map[string]any{"type": "connected", "connection": result})
		}
	}
}

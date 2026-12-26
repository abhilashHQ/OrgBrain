package syncd

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

type connection struct {
	ID                 string                `json:"id"`
	WorkspaceID        string                `json:"workspace_id"`
	Kind               string                `json:"kind"`
	Scope              string                `json:"scope"`
	OwnerUserID        *string               `json:"owner_user_id"`
	AccountLabel       string                `json:"account_label"`
	Status             string                `json:"status"`
	LastError          *string               `json:"last_error"`
	DocsCount          int64                 `json:"docs_count"`
	SkippedUnsupported int64                 `json:"skipped_unsupported"`
	Note               string                `json:"note,omitempty"`
	Lanes              map[string]laneStatus `json:"lanes"`
	CreatedAt          time.Time             `json:"created_at"`
}

type laneStatus struct {
	LastOKAt  *time.Time `json:"last_ok_at"`
	NextRunAt *time.Time `json:"next_run_at"`
}

func (e *engine) handler(token string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /kinds", e.kinds)
	mux.HandleFunc("POST /connect", e.connect)
	mux.HandleFunc("GET /connect/{flow_id}", e.flow)
	mux.HandleFunc("GET /oauth/callback/{kind}", e.callback)
	mux.HandleFunc("POST /connections/{id}/reconnect", e.connect)
	if e.connectors["fake_oauth"] != nil {
		mux.HandleFunc("GET /fake/authorize", e.fakeAuthorize)
		mux.HandleFunc("GET /fake/verify", e.fakeVerify)
	}
	mux.HandleFunc("POST /connections", e.create)
	mux.HandleFunc("GET /connections", e.list)
	mux.HandleFunc("GET /connections/{id}/options", e.githubOptions)
	mux.HandleFunc("PUT /connections/{id}/config", e.githubConfig)
	mux.HandleFunc("POST /connections/{id}/sync", e.syncNow)
	mux.HandleFunc("POST /connections/{id}/pause", e.pause)
	mux.HandleFunc("POST /connections/{id}/resume", e.resume)
	mux.HandleFunc("DELETE /connections/{id}", e.disconnect)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		respond(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.Handle("GET /metrics", promhttp.Handler())
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if token == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Internal-Token")), []byte(token)) != 1 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func respond(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(value)
}

var errNeedsAuth = errors.New("reconnect required")

func databaseError(w http.ResponseWriter, err error) {
	var pgError *pgconn.PgError
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		http.Error(w, "connection not found", http.StatusNotFound)
	case errors.Is(err, errNeedsAuth):
		http.Error(w, errNeedsAuth.Error(), http.StatusConflict)
	case errors.As(err, &pgError) && pgError.Code == "23503":
		http.Error(w, "invalid workspace or user", http.StatusBadRequest)
	default:
		slog.Error("connection operation failed")
		http.Error(w, "database operation failed", http.StatusInternalServerError)
	}
}

func (e *engine) create(w http.ResponseWriter, r *http.Request) {
	var input struct {
		WorkspaceID  string          `json:"workspace_id"`
		Kind         string          `json:"kind"`
		Scope        string          `json:"scope"`
		OwnerUserID  *string         `json:"owner_user_id"`
		AccountLabel string          `json:"account_label"`
		Creds        json.RawMessage `json:"creds"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil || decoder.Decode(new(any)) != io.EOF ||
		strings.TrimSpace(input.WorkspaceID) == "" || len(input.Creds) == 0 || string(input.Creds) == "null" ||
		(input.Scope != "workspace" && input.Scope != "personal") ||
		(input.Scope == "personal") != (input.OwnerUserID != nil) ||
		(input.OwnerUserID != nil && strings.TrimSpace(*input.OwnerUserID) == "") {
		http.Error(w, "invalid connection", http.StatusBadRequest)
		return
	}
	connector := e.connectors[input.Kind]
	if connector == nil {
		http.Error(w, "unknown connector", http.StatusBadRequest)
		return
	}
	if (input.Kind == "slack" || isGoogle(input.Kind) || isGitHub(input.Kind)) && !slices.Contains(e.describe(connector).Scopes, input.Scope) {
		http.Error(w, "invalid scope", http.StatusBadRequest)
		return
	}
	ctx := r.Context()
	account, err := connector.Validate(ctx, input.Creds)
	if err != nil {
		http.Error(w, "validation failed", http.StatusBadRequest)
		return
	}
	if input.AccountLabel == "" || input.Kind == "slack" || isGoogle(input.Kind) || isGitHub(input.Kind) {
		input.AccountLabel = account.Label
	}
	result, err := e.saveConnection(ctx, connection{
		WorkspaceID: input.WorkspaceID, Kind: input.Kind, Scope: input.Scope,
		OwnerUserID: input.OwnerUserID, AccountLabel: input.AccountLabel,
	}, nil, input.Creds, account)
	if err != nil {
		databaseError(w, err)
		return
	}
	respond(w, http.StatusCreated, result)
}

const connectionQuery = `
        SELECT c.id,c.workspace_id,c.kind,c.scope,c.owner_user_id,c.account_label,c.status,c.last_error,
               (SELECT count(*) FROM documents WHERE connection_id=c.id AND deleted_at IS NULL),
               coalesce(sum((s.cursor->>'skipped_unsupported')::bigint),0)::bigint,
               coalesce(c.config->>'note',''),
               jsonb_object_agg(s.lane,jsonb_build_object('last_ok_at',s.last_ok_at,'next_run_at',s.next_run_at)),
               c.created_at
        FROM connections c JOIN sync_state s ON s.connection_id=c.id
        WHERE c.workspace_id=$1 AND ($2::text IS NULL OR c.id=$2)
        GROUP BY c.id ORDER BY c.created_at,c.id`

func (e *engine) saveConnection(ctx context.Context, result connection, creator *string, creds json.RawMessage, account AccountInfo) (connection, error) {
	reconnect := result.ID != ""
	if !reconnect {
		result.ID = rand.Text()
	}
	ciphertext := e.cipher.Seal(nil, nil, creds, []byte(result.ID))
	err := pgx.BeginFunc(ctx, e.db, func(tx pgx.Tx) error {
		// Access may have changed while the user was at the vendor.
		if creator != nil {
			var userID string
			if err := tx.QueryRow(ctx, `
                SELECT m.user_id FROM memberships m JOIN users u ON u.id=m.user_id
                WHERE m.workspace_id=$1 AND m.user_id=$2 AND u.disabled_at IS NULL
                  AND ($3='personal' OR m.role='admin') FOR SHARE`,
				result.WorkspaceID, *creator, result.Scope).Scan(&userID); err != nil {
				return err
			}
		}
		if reconnect {
			var productsChanged bool
			if err := tx.QueryRow(ctx, `
                WITH old AS (SELECT id,config FROM connections WHERE id=$1 FOR UPDATE)
                UPDATE connections c SET account_label=$6, creds_ciphertext=$7, status='active', last_error=NULL,
                    config=coalesce($8::jsonb,c.config)
                FROM old WHERE c.id=old.id AND workspace_id=$2 AND kind=$3 AND scope=$4 AND owner_user_id IS NOT DISTINCT FROM $5
                  AND (kind NOT IN ('gmail','google_drive','atlassian') OR lower(account_label)=lower($6))
                RETURNING created_at, c.config->'products' IS DISTINCT FROM old.config->'products'`, result.ID, result.WorkspaceID, result.Kind, result.Scope, result.OwnerUserID,
				result.AccountLabel, ciphertext, account.Config).Scan(&result.CreatedAt, &productsChanged); err != nil {
				return err
			}
			// Fence off pages fetched with the old credentials, preserving both cursors unless a product came or went:
			// its history is only read by a fresh backfill.
			if _, err := tx.Exec(ctx, `
                UPDATE sync_state SET lease_owner=NULL,lease_expires_at=NULL,
                    next_run_at=CASE WHEN lane='incremental' OR next_run_at IS NOT NULL OR $2 THEN now() END,
                    cursor=CASE WHEN lane='backfill' AND $2 THEN '{}' ELSE cursor END
                WHERE connection_id=$1`, result.ID, productsChanged); err != nil {
				return err
			}
			rows, err := tx.Query(ctx, connectionQuery, result.WorkspaceID, result.ID)
			if err != nil {
				return err
			}
			result, err = pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[connection])
			return err
		}
		if err := tx.QueryRow(ctx, `
            INSERT INTO connections(id,workspace_id,kind,scope,owner_user_id,account_label,creds_ciphertext,created_by,config)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,coalesce($9::jsonb,'{}')) RETURNING created_at, coalesce(config->>'note','')`,
			result.ID, result.WorkspaceID, result.Kind, result.Scope, result.OwnerUserID, result.AccountLabel, ciphertext, creator, account.Config).
			Scan(&result.CreatedAt, &result.Note); err != nil {
			return err
		}
		if result.Kind == "slack" {
			if _, err := tx.Exec(ctx, `
                WITH removed AS (
                    UPDATE documents SET deleted_at=now(), indexed_hash=NULL
                    WHERE workspace_id=$1 AND id LIKE 'slack-live:%' AND deleted_at IS NULL
                    RETURNING id
                )
                INSERT INTO outbox(kind,doc_id) SELECT 'delete',id FROM removed`, result.WorkspaceID); err != nil {
				return err
			}
		}
		result.Status = "active"
		result.Lanes = map[string]laneStatus{
			backfill: {NextRunAt: &result.CreatedAt}, incremental: {NextRunAt: &result.CreatedAt},
		}
		_, err := tx.Exec(ctx, `
            INSERT INTO sync_state(connection_id,lane,next_run_at,cursor)
            VALUES ($1,'backfill',now(),'{}'),($1,'incremental',now(),$2)`, result.ID, checkpoint{Position: account.IncrementalPosition})
		return err
	})
	return result, err
}

func (e *engine) list(w http.ResponseWriter, r *http.Request) {
	workspace := r.URL.Query().Get("workspace_id")
	if workspace == "" {
		http.Error(w, "workspace_id required", http.StatusBadRequest)
		return
	}
	rows, err := e.db.Query(r.Context(), connectionQuery, workspace, nil)
	if err != nil {
		databaseError(w, err)
		return
	}
	results, err := pgx.CollectRows(rows, pgx.RowToStructByPos[connection])
	if err != nil {
		databaseError(w, err)
		return
	}
	respond(w, http.StatusOK, results)
}

func (e *engine) syncNow(w http.ResponseWriter, r *http.Request) {
	result, err := e.db.Exec(r.Context(), `
        UPDATE sync_state SET next_run_at=now() WHERE connection_id=$1 AND lane='incremental'`, r.PathValue("id"))
	if err == nil && result.RowsAffected() == 0 {
		err = pgx.ErrNoRows
	}
	if err != nil {
		databaseError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (e *engine) pause(w http.ResponseWriter, r *http.Request)  { e.setStatus(w, r, "paused") }
func (e *engine) resume(w http.ResponseWriter, r *http.Request) { e.setStatus(w, r, "active") }

func (e *engine) setStatus(w http.ResponseWriter, r *http.Request, status string) {
	ctx, id := r.Context(), r.PathValue("id")
	err := pgx.BeginFunc(ctx, e.db, func(tx pgx.Tx) error {
		var current string
		if err := tx.QueryRow(ctx, `SELECT status FROM connections WHERE id=$1 FOR UPDATE`, id).Scan(&current); err != nil {
			return err
		}
		if current == "needs_auth" {
			return errNeedsAuth
		}
		if _, err := tx.Exec(ctx, `UPDATE connections SET status=$2 WHERE id=$1`, id, status); err != nil {
			return err
		}
		if status == "paused" {
			return clearLeases(ctx, tx, id)
		}
		return nil
	})
	if err != nil {
		databaseError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (e *engine) disconnect(w http.ResponseWriter, r *http.Request) {
	ctx, id := r.Context(), r.PathValue("id")
	var kind string
	var count int64
	err := pgx.BeginFunc(ctx, e.db, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT kind FROM connections WHERE id=$1 FOR UPDATE`, id).Scan(&kind); err != nil {
			return err
		}
		var err error
		count, err = tombstone(ctx, tx, id, nil)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM connections WHERE id=$1`, id)
		return err
	})
	if err != nil {
		databaseError(w, err)
		return
	}
	documents.WithLabelValues(kind, "deleted").Add(float64(count))
	w.WriteHeader(http.StatusNoContent)
}

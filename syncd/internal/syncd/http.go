package syncd

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

type connection struct {
	ID           string                `json:"id"`
	WorkspaceID  string                `json:"workspace_id"`
	Kind         string                `json:"kind"`
	Scope        string                `json:"scope"`
	OwnerUserID  *string               `json:"owner_user_id"`
	AccountLabel string                `json:"account_label"`
	Status       string                `json:"status"`
	LastError    *string               `json:"last_error"`
	DocsCount    int64                 `json:"docs_count"`
	Lanes        map[string]laneStatus `json:"lanes"`
	CreatedAt    time.Time             `json:"created_at"`
}

type laneStatus struct {
	LastOKAt  *time.Time `json:"last_ok_at"`
	NextRunAt *time.Time `json:"next_run_at"`
}

func (e *engine) handler(token string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /connections", e.create)
	mux.HandleFunc("GET /connections", e.list)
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
	ctx := r.Context()
	account, err := connector.Validate(ctx, input.Creds)
	if err != nil {
		http.Error(w, "validation failed", http.StatusBadRequest)
		return
	}
	if input.AccountLabel == "" {
		input.AccountLabel = account.Label
	}
	result := connection{
		ID: rand.Text(), WorkspaceID: input.WorkspaceID, Kind: input.Kind, Scope: input.Scope,
		OwnerUserID: input.OwnerUserID, AccountLabel: input.AccountLabel, Status: "active",
	}
	ciphertext := e.cipher.Seal(nil, nil, input.Creds, []byte(result.ID))
	err = pgx.BeginFunc(ctx, e.db, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `
            INSERT INTO connections(id,workspace_id,kind,scope,owner_user_id,account_label,creds_ciphertext)
            VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING created_at`,
			result.ID, input.WorkspaceID, input.Kind, input.Scope, input.OwnerUserID, input.AccountLabel, ciphertext).
			Scan(&result.CreatedAt); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `
            INSERT INTO sync_state(connection_id,lane,next_run_at)
            VALUES ($1,'backfill',now()),($1,'incremental',now())`, result.ID)
		return err
	})
	if err != nil {
		databaseError(w, err)
		return
	}
	result.Lanes = map[string]laneStatus{
		backfill: {NextRunAt: &result.CreatedAt}, incremental: {NextRunAt: &result.CreatedAt},
	}
	respond(w, http.StatusCreated, result)
}

func (e *engine) list(w http.ResponseWriter, r *http.Request) {
	workspace := r.URL.Query().Get("workspace_id")
	if workspace == "" {
		http.Error(w, "workspace_id required", http.StatusBadRequest)
		return
	}
	rows, err := e.db.Query(r.Context(), `
        SELECT c.id,c.workspace_id,c.kind,c.scope,c.owner_user_id,c.account_label,c.status,c.last_error,
               (SELECT count(*) FROM documents WHERE connection_id=c.id AND deleted_at IS NULL),
               jsonb_object_agg(s.lane,jsonb_build_object('last_ok_at',s.last_ok_at,'next_run_at',s.next_run_at)),
               c.created_at
        FROM connections c JOIN sync_state s ON s.connection_id=c.id
        WHERE c.workspace_id=$1 GROUP BY c.id ORDER BY c.created_at,c.id`, workspace)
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

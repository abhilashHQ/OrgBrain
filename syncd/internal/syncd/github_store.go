package syncd

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type githubConfig struct {
	Repos   []string `json:"repos"`
	Cleanup bool     `json:"cleanup,omitempty"`
}

var githubRepoName = regexp.MustCompile(`^[a-zA-Z0-9-]+/[a-zA-Z0-9_.-]+$`)

func validGitHubRepo(name string) bool {
	return githubRepoName.MatchString(name) && !strings.HasSuffix(name, "/.") && !strings.HasSuffix(name, "/..")
}

func (e *engine) githubOptions(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id := r.PathValue("id")
	var config githubConfig
	var kind string
	var ciphertext []byte
	err := e.db.QueryRow(ctx, `SELECT kind,config,creds_ciphertext FROM connections
  WHERE id=$1 AND scope='workspace' AND kind IN ('github','github_pat')`, id).Scan(&kind, &config, &ciphertext)
	if err != nil {
		databaseError(w, err)
		return
	}
	connector, ok := e.connectors[kind].(githubConnector)
	if !ok {
		http.Error(w, "connector unavailable", 503)
		return
	}
	raw, err := e.cipher.Open(nil, nil, ciphertext, []byte(id))
	if err != nil {
		databaseError(w, err)
		return
	}
	api, err := connector.client(raw)
	var repos []string
	if err == nil {
		repos, err = api.repos(ctx)
	}
	if errors.Is(err, ErrAuth) {
		_, err = e.db.Exec(ctx, `UPDATE connections SET status='needs_auth',last_error=$3 WHERE id=$1 AND creds_ciphertext=$2`, id, ciphertext, ErrAuth.Error())
		if err != nil {
			databaseError(w, err)
			return
		}
		http.Error(w, "reconnect", 409)
		return
	}
	if githubStatus(err, 429) {
		http.Error(w, "retry later", 429)
		return
	}
	if err != nil {
		http.Error(w, "GitHub unavailable", 502)
		return
	}
	if config.Repos == nil {
		config.Repos = []string{}
	}
	respond(w, 200, map[string]any{"repos": repos, "selected": config.Repos})
}

func (e *engine) githubConfig(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Repos []string `json:"repos"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil || decoder.Decode(new(any)) != io.EOF || input.Repos == nil {
		http.Error(w, "invalid selection", 400)
		return
	}
	for _, repo := range input.Repos {
		if !validGitHubRepo(repo) {
			http.Error(w, "invalid repository", 400)
			return
		}
	}
	slices.Sort(input.Repos)
	ctx := r.Context()
	id := r.PathValue("id")
	config := githubConfig{Repos: slices.Compact(input.Repos), Cleanup: true}
	err := pgx.BeginFunc(ctx, e.db, func(tx pgx.Tx) error {
		result, err := tx.Exec(ctx, `UPDATE connections SET config=$2 WHERE id=$1 AND scope='workspace'
   AND kind IN ('github','github_pat')`, id, config)
		if err != nil {
			return err
		}
		if result.RowsAffected() == 0 {
			return pgx.ErrNoRows
		}
		// Invalidate fetched pages before they can reintroduce deselected content.
		_, err = tx.Exec(ctx, `UPDATE sync_state SET lease_owner=NULL,lease_expires_at=NULL,next_run_at=now(),
    cursor=CASE WHEN lane='backfill' THEN '{}'::jsonb ELSE cursor END WHERE connection_id=$1`, id)
		return err
	})
	if err != nil {
		databaseError(w, err)
		return
	}
	respond(w, 200, map[string]bool{"ok": true})
}

type githubPage struct {
	config    githubConfig
	repos     map[string]*githubProgress
	snapshot  string
	missing   string
	reconcile string
	started   time.Time
	seen      []string
}

func (data *githubPage) prepare(ctx context.Context, tx pgx.Tx, job lease, changes *page) error {
	if job.lane == backfill && (data.snapshot != "" || data.missing != "") {
		if data.missing != "" {
			delete(data.repos, data.missing)
		}
		_, err := tx.Exec(ctx, `UPDATE sync_state SET cursor=jsonb_set(cursor,'{position}',
    COALESCE(cursor->'position','{}'::jsonb) || jsonb_build_object('repos',$2::jsonb))
    WHERE connection_id=$1 AND lane='incremental'`, job.id, data.repos)
		if err != nil {
			return err
		}
	}
	if data.missing != "" {
		data.config.Repos = slices.DeleteFunc(data.config.Repos, func(repo string) bool { return repo == data.missing })
		_, err := tx.Exec(ctx, `INSERT INTO sync_errors(connection_id,external_id,message)
   VALUES ($1,$2,'Repository returned 404 and was removed from the selection')
   ON CONFLICT(connection_id,external_id) DO UPDATE SET message=excluded.message,updated_at=now()`, job.id, data.missing)
		if err != nil {
			return err
		}
	}
	if data.config.Cleanup || data.missing != "" {
		data.config.Cleanup = false
		if _, err := tx.Exec(ctx, `UPDATE connections SET config=$2 WHERE id=$1`, job.id, data.config); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT external_id FROM documents WHERE connection_id=$1 AND deleted_at IS NULL
    AND NOT (split_part(split_part(external_id,':',1),'#',1)=ANY($2::text[]))`, job.id, data.config.Repos)
		if err != nil {
			return err
		}
		if err := deleteGitHubRows(rows, changes); err != nil {
			return err
		}
	}
	if data.reconcile != "" {
		// Exclude updates that arrived in the incremental lane while walking history.
		rows, err := tx.Query(ctx, `SELECT external_id FROM documents WHERE connection_id=$1 AND deleted_at IS NULL
   AND starts_with(external_id,$2) AND updated_at<$3 AND external_id<>ALL($4::text[])`,
			job.id, data.reconcile+"#", data.started, data.seen)
		if err != nil {
			return err
		}
		if err := deleteGitHubRows(rows, changes); err != nil {
			return err
		}
	}
	if job.lane == incremental && len(data.config.Repos) > 0 {
		_, err := tx.Exec(ctx, `UPDATE sync_state SET next_run_at=now(),cursor='{}' WHERE connection_id=$1
    AND lane='backfill' AND next_run_at IS NULL AND last_ok_at<now()-interval '7 days'`, job.id)
		return err
	}
	return nil
}

func deleteGitHubRows(rows pgx.Rows, changes *page) error {
	var id string
	_, err := pgx.ForEachRow(rows, []any{&id}, func() error { return changes.Delete(id) })
	return err
}

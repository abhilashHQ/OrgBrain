//go:build integration

package syncd

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/redis/go-redis/v9"
)

// Build isolated schemas from the real migrations, even before 0005 lands.
var schemaSQL = sync.OnceValues(func() ([]byte, error) {
	cmd := exec.Command("uv", "run", "--extra", "app", "--extra", "mcp", "python", "-c", `
from importlib import import_module
from alembic.migration import MigrationContext
from alembic.operations import Operations
with Operations.context(MigrationContext.configure(dialect_name="postgresql", opts={"as_sql":True})):
    import_module("migrations.versions.0002_ingest_memory_people").upgrade()
    print("CREATE TABLE workspaces(id varchar(64) PRIMARY KEY);")
    print("CREATE TABLE users(id varchar(64) PRIMARY KEY);")
    print("INSERT INTO workspaces VALUES ('redwood');")
    import_module("migrations.versions.0006_sync").upgrade()
`)
	cmd.Dir = "../../.."
	cmd.Stderr = os.Stderr
	return cmd.Output()
})

type fixture struct {
	*engine
	id  string
	api http.Handler
}

func setup(t *testing.T, creds string) fixture {
	t.Helper()
	url := os.Getenv("ORGBRAIN_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set ORGBRAIN_TEST_DATABASE_URL to run Postgres tests")
	}
	ddl, err := schemaSQL()
	if err != nil {
		t.Fatal(err)
	}
	config, err := pgxpool.ParseConfig(databaseURL(url))
	if err != nil {
		t.Fatal("invalid test database configuration")
	}
	schema := "syncd_test_" + strings.ToLower(rand.Text())
	config.ConnConfig.RuntimeParams["search_path"] = schema
	config.MaxConns = 4
	db, err := pgxpool.NewWithConfig(t.Context(), config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if _, err = db.Exec(t.Context(), "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := db.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE"); err != nil {
			t.Error(err)
		}
	})
	if _, err = db.Exec(t.Context(), string(ddl)); err != nil {
		t.Fatal(err)
	}

	client, _ := redisForTest(t)
	fake := fakeConnector{limiter{redis: client, kind: "fake"}}
	e := &engine{db: db, cipher: testCipher(t), redis: client, connectors: map[string]Connector{"fake": fake}, maxLag: 1}
	f := fixture{engine: e, api: e.handler("token")}
	body := `{"workspace_id":"redwood","kind":"fake","scope":"workspace","creds":` + creds + `}`
	response := request(f.api, "POST", "/connections", body, "token")
	if response.Code != 201 || strings.Contains(response.Body.String(), "creds") {
		t.Fatalf("create: %d", response.Code)
	}
	var created connection
	if err = json.Unmarshal(response.Body.Bytes(), &created); err != nil || len(created.Lanes) != 2 || created.ID == "" {
		t.Fatalf("invalid create response: %v", err)
	}
	f.id = created.ID
	return f
}

func (f fixture) execute(t *testing.T, query string) {
	t.Helper()
	if _, err := f.db.Exec(t.Context(), query); err != nil {
		t.Fatal(err)
	}
}

func (f fixture) check(t *testing.T, query string) {
	t.Helper()
	var ok bool
	if err := f.db.QueryRow(t.Context(), query).Scan(&ok); err != nil || !ok {
		t.Fatalf("assertion failed: %s (%v)", query, err)
	}
}

func (f fixture) claimLane(t *testing.T, lane string) lease {
	t.Helper()
	job, err := f.claim(t.Context())
	if err != nil || job.lane != lane {
		t.Fatalf("want %s, claimed %s: %v", lane, job.lane, err)
	}
	return job
}

func (f fixture) idle(t *testing.T) {
	t.Helper()
	if job, err := f.claim(t.Context()); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("unexpected claim %s: %v", job.lane, err)
	}
}

func (f fixture) runLane(t *testing.T, lane string) {
	t.Helper()
	if err := f.runPage(t.Context(), f.claimLane(t, lane)); err != nil {
		t.Fatal(err)
	}
}

func (f fixture) action(t *testing.T, method, suffix string, want int) {
	t.Helper()
	response := request(f.api, method, "/connections/"+f.id+suffix, "", "token")
	if response.Code != want {
		t.Fatalf("%s %s: %d", method, suffix, response.Code)
	}
}

func TestConcurrentWorkersClaimOnce(t *testing.T) {
	f := setup(t, `{"docs":1}`)
	f.execute(t, `UPDATE sync_state SET next_run_at=NULL WHERE lane='incremental'`)
	start := make(chan struct{})
	results := make(chan error, 2)
	for range 2 {
		go func() {
			<-start
			job, err := f.claim(t.Context())
			if err == nil {
				err = f.runPage(t.Context(), job)
			}
			results <- err
		}()
	}
	close(start)
	var ran, empty int
	for range 2 {
		err := <-results
		switch {
		case err == nil:
			ran++
		case errors.Is(err, pgx.ErrNoRows):
			empty++
		default:
			t.Fatal(err)
		}
	}
	if ran != 1 || empty != 1 {
		t.Fatalf("ran %d, idle %d", ran, empty)
	}
	f.check(t, `SELECT count(*)=1 FROM outbox`)
}

func TestLeaseRenewalAndTakeover(t *testing.T) {
	f := setup(t, `{"docs":1}`)
	initial := f.claimLane(t, incremental)
	f.execute(t, `UPDATE sync_state SET lease_expires_at=now()+interval '10 seconds' WHERE lane='incremental'`)
	if err := f.renew(t.Context(), initial); err != nil {
		t.Fatal(err)
	}
	f.check(t, `SELECT lease_expires_at>now()+interval '1 minute' FROM sync_state WHERE lane='incremental'`)
	// Simulate a dead process by aging its last heartbeat.
	f.execute(t, `UPDATE sync_state SET lease_expires_at=now()-interval '1 second' WHERE lane='incremental'`)
	replacement := f.claimLane(t, incremental)
	if initial.owner == replacement.owner {
		t.Fatal("lease identity reused")
	}
	if err := f.renew(t.Context(), initial); !errors.Is(err, errLeaseLost) {
		t.Fatal(err)
	}
	if err := f.commitPage(t.Context(), initial, page{{doc: RawDoc{ExternalID: "stale"}}}, Cursor{}); !errors.Is(err, errLeaseLost) {
		t.Fatal(err)
	}
	if err := f.runPage(t.Context(), replacement); err != nil {
		t.Fatal(err)
	}
	f.check(t, `SELECT count(*)=0 FROM documents`)
}

func TestAtomicPage(t *testing.T) {
	f := setup(t, `{"docs":3}`)
	f.runLane(t, incremental)
	f.execute(t, `ALTER TABLE outbox ADD CONSTRAINT fail_second CHECK (doc_id NOT LIKE '%:2')`)
	job := f.claimLane(t, backfill)
	if err := f.runPage(t.Context(), job); err == nil {
		t.Fatal("injection did not fail")
	}
	f.check(t, `SELECT count(*)=0 FROM documents`)
	f.check(t, `SELECT count(*)=0 FROM outbox`)
	f.check(t, `SELECT cursor='{}'::jsonb AND docs_seen=0 AND last_ok_at IS NULL FROM sync_state WHERE lane='backfill'`)
	f.execute(t, `ALTER TABLE outbox DROP CONSTRAINT fail_second`)
	if err := f.runPage(t.Context(), job); err != nil {
		t.Fatal(err)
	}
	f.check(t, `SELECT count(*)=3 FROM outbox`)
}

func TestSkipDeleteAndRestore(t *testing.T) {
	f := setup(t, `{"docs":1}`)
	f.runLane(t, incremental)
	f.runLane(t, backfill)
	f.execute(t, `UPDATE documents SET indexed_hash=content_hash`)
	f.execute(t, `UPDATE sync_state SET next_run_at=now(),cursor='{}' WHERE lane='backfill'`)
	f.runLane(t, backfill)
	f.check(t, `SELECT count(*)=1 FROM outbox`)
	f.check(t, `SELECT content_hash=indexed_hash FROM documents`)
	f.check(t, `SELECT o.kind='upsert' AND o.payload::jsonb=jsonb_build_object('source',d.source,'title',d.title,'content',d.body,
        'workspace_id',d.workspace_id,'principals',d.principals)
        AND d.id='fake:'||d.connection_id||':1' AND d.principals=ARRAY['ws:redwood'] FROM outbox o JOIN documents d ON d.id=o.doc_id`)
	f.action(t, "POST", "/sync", 204)
	var changes page
	changes.Delete("1")
	changes.Delete("1")
	if err := f.commitPage(t.Context(), f.claimLane(t, incremental), changes, Cursor{}); err != nil {
		t.Fatal(err)
	}
	f.check(t, `SELECT count(*)=1 FROM documents d JOIN outbox o ON d.id=o.doc_id WHERE o.kind='delete' AND d.deleted_at IS NOT NULL`)
	f.execute(t, `UPDATE sync_state SET next_run_at=now(),cursor='{}' WHERE lane='backfill'`)
	f.runLane(t, backfill)
	f.check(t, `SELECT deleted_at IS NULL AND indexed_hash IS NULL FROM documents`)
	f.check(t, `SELECT count(*)=3 FROM outbox`)
}

func TestLanePriorityAndConnectionLifecycle(t *testing.T) {
	f := setup(t, `{"docs":3,"page":2,"deletes":[1],"fail_docs":[2],"account":"do-not-echo"}`)
	lag := lagCollector{db: f.db}
	prometheus.MustRegister(lag)
	t.Cleanup(func() { prometheus.Unregister(lag) })
	f.execute(t, `UPDATE sync_state SET next_run_at=now()-interval '1 hour' WHERE lane='backfill'`)
	f.runLane(t, incremental)
	f.check(t, `SELECT next_run_at-last_ok_at BETWEEN interval '299 seconds' AND interval '301 seconds'
        FROM sync_state WHERE lane='incremental'`)
	f.runLane(t, backfill)
	f.runLane(t, backfill)
	f.idle(t)
	f.check(t, `SELECT external_id='2' FROM sync_errors`)
	f.check(t, `SELECT next_run_at IS NULL AND docs_seen=3 FROM sync_state WHERE lane='backfill'`)
	f.action(t, "POST", "/sync", 204)
	paused := f.claimLane(t, incremental)
	f.action(t, "POST", "/pause", 204)
	f.idle(t)
	f.action(t, "POST", "/resume", 204)
	if err := f.runPage(t.Context(), paused); !errors.Is(err, errLeaseLost) {
		t.Fatal(err)
	}
	f.runLane(t, incremental)
	f.check(t, `SELECT count(*)=1 FROM documents WHERE external_id='4'`)
	response := request(f.api, "GET", "/connections?workspace_id=redwood", "", "token")
	for _, forbidden := range []string{"do-not-echo", "creds", "cursor", "ciphertext"} {
		if strings.Contains(response.Body.String(), forbidden) {
			t.Fatal("leaked private data")
		}
	}
	var list []connection
	if err := json.Unmarshal(response.Body.Bytes(), &list); err != nil || len(list) != 1 || list[0].DocsCount != 2 ||
		list[0].Lanes[backfill].LastOKAt == nil || list[0].Lanes[incremental].NextRunAt == nil {
		t.Fatalf("list failed: %v", err)
	}
	metrics := request(f.api, "GET", "/metrics", "", "token").Body.String()
	if !strings.Contains(metrics, `syncd_connection_lag_seconds{connection_id="`+f.id+`"`) || strings.Contains(metrics, "do-not-echo") {
		t.Fatal("missing connection lag or unsafe labels")
	}
	f.action(t, "DELETE", "", 204)
	f.check(t, `SELECT count(*)=0 FROM connections`)
	f.check(t, `SELECT count(*)=0 FROM sync_state`)
	f.check(t, `SELECT count(*)=3 FROM documents WHERE deleted_at IS NOT NULL AND connection_id IS NULL`)
	f.check(t, `SELECT count(*)=3 FROM outbox WHERE kind='delete'`)
	f.action(t, "DELETE", "", 404)
}

func TestBackpressure(t *testing.T) {
	f := setup(t, `{"docs":4}`)
	ctx := t.Context()
	if err := f.redis.XGroupCreateMkStream(ctx, stream, group, "0").Err(); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := f.redis.XAdd(ctx, &redis.XAddArgs{Stream: stream, Values: map[string]string{"kind": "upsert"}}).Err(); err != nil {
			t.Fatal(err)
		}
	}
	entries, err := f.redis.XReadGroup(ctx, &redis.XReadGroupArgs{Group: group, Consumer: "worker", Streams: []string{stream, ">"}, Count: 1}).Result()
	if err != nil {
		t.Fatal(err)
	}
	f.runLane(t, incremental)
	f.idle(t)
	if err = f.redis.XAck(ctx, stream, group, entries[0].Messages[0].ID).Err(); err != nil {
		t.Fatal(err)
	}
	f.runLane(t, backfill)
}

func TestRetryAndRevocation(t *testing.T) {
	f := setup(t, `{"errors":{"1":429,"2":500,"3":401},"retry_after":90}`)
	for attempt := range 3 {
		if err := f.runPage(t.Context(), f.claimLane(t, incremental)); err == nil {
			t.Fatal("injected error ignored")
		}
		if attempt == 0 {
			f.check(t, `SELECT next_run_at>now()+interval '80 seconds' AND lease_owner IS NULL FROM sync_state WHERE lane='incremental'`)
		}
		if attempt == 1 {
			f.check(t, `SELECT cursor->>'attempt'='2' AND NOT (cursor ? 'position') FROM sync_state WHERE lane='incremental'`)
		}
		if attempt < 2 {
			f.action(t, "POST", "/sync", 204)
		}
	}
	f.check(t, `SELECT status='needs_auth' AND last_error IS NOT NULL FROM connections`)
	f.action(t, "POST", "/resume", 409)
	f.idle(t)
}

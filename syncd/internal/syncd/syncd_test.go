package syncd

import (
	"bytes"
	"context"
	"crypto/cipher"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
)

func testCipher(t *testing.T) cipher.AEAD {
	t.Helper()
	secret, err := credentialCipher(base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	return secret
}

func TestCredentialCipher(t *testing.T) {
	for _, key := range []string{"", "not base64", base64.StdEncoding.EncodeToString(make([]byte, 16))} {
		if _, err := credentialCipher(key); err == nil {
			t.Fatal("accepted invalid key")
		}
	}
	secret := testCipher(t)
	creds, id := []byte(`{"password":"secret"}`), []byte("a")
	sealed := secret.Seal(nil, nil, creds, id)
	if len(sealed) != len(creds)+12+16 || bytes.Equal(sealed, secret.Seal(nil, nil, creds, id)) {
		t.Fatal("nonce missing or reused")
	}
	decoded, err := secret.Open(nil, nil, sealed, id)
	if err != nil || !bytes.Equal(decoded, creds) {
		t.Fatal("round trip failed")
	}
	if _, err = secret.Open(nil, nil, sealed, []byte("b")); err == nil {
		t.Fatal("accepted a different connection")
	}
	for _, i := range []int{0, 12, len(sealed) - 1} {
		sealed[i] ^= 1
		if _, err = secret.Open(nil, nil, sealed, id); err == nil {
			t.Fatal("accepted tampered credentials")
		}
		sealed[i] ^= 1
	}
}

func TestRetryDelay(t *testing.T) {
	throttle := &VendorError{Status: 429, RetryAfter: 11 * time.Minute}
	if retryDelay(throttle, 20) != throttle.RetryAfter {
		t.Fatal("ignored Retry-After")
	}
	for _, cause := range []error{context.DeadlineExceeded, &VendorError{Status: 503}, &VendorError{Status: 429}} {
		for attempt, limit := range map[int]time.Duration{0: time.Second, 4: 16 * time.Second, 9: 512 * time.Second, 10: 600 * time.Second, 100: 600 * time.Second} {
			var low, high bool
			for range 100 {
				delay := retryDelay(cause, attempt)
				if delay < 0 || delay >= limit {
					t.Fatalf("attempt %d: delay %s", attempt, delay)
				}
				low = low || delay < limit/2
				high = high || delay >= limit/2
			}
			if !low || !high {
				t.Fatal("expected jitter over the entire interval")
			}
		}
	}
}

func TestUnchangedSkipsWrite(t *testing.T) {
	job := lease{workspace: "redwood", kind: "fake", id: "c"}
	doc := RawDoc{ExternalID: "42", Title: "title", Body: "body"}
	prepared := doc
	job.prepare(&prepared)
	hash := contentHash(prepared)
	operation, err := job.apply(t.Context(), nil, change{doc: doc}, map[string]string{"42": hash})
	if err != nil || operation != "skipped_unchanged" {
		t.Fatalf("got %s, %v", operation, err)
	}
	doc.Body += "!"
	if contentHash(doc) == hash {
		t.Fatal("change ignored")
	}
	private := prepared
	private.Visibility, private.Principals = "acl", []string{"user:alice"}
	if contentHash(private) == hash {
		t.Fatal("access change ignored")
	}
	if payload := upsertPayload(); payload == nil || len(payload) != 0 {
		t.Fatalf("wrong outbox payload %v", payload)
	}
}

func TestDocumentScope(t *testing.T) {
	user := "alice"
	job := lease{workspace: "w", user: &user}
	var doc RawDoc
	if !job.prepare(&doc) || doc.Visibility != "owner" || doc.Principals[0] != "user:alice" {
		t.Fatal(doc)
	}
	job.user = nil
	doc = RawDoc{}
	if !job.prepare(&doc) || doc.Visibility != "workspace" || doc.Principals[0] != "ws:w" {
		t.Fatal(doc)
	}
	for _, invalid := range []RawDoc{{Visibility: "owner"}, {Visibility: "acl"}, {Title: "bad\x00title"}, {Err: errors.New("broken")}} {
		if job.prepare(&invalid) {
			t.Fatal("invalid document accepted")
		}
	}
}

func redisForTest(t *testing.T) (*redis.Client, *miniredis.Miniredis) {
	t.Helper()
	server := miniredis.RunT(t)
	client := redis.NewClient(&redis.Options{Addr: server.Addr()})
	t.Cleanup(func() { client.Close() })
	return client, server
}

func TestTokenBucket(t *testing.T) {
	client, server := redisForTest(t)
	now := time.Unix(1700000000, 0)
	server.SetTime(now)
	take := func(key string) int64 {
		t.Helper()
		delay, err := bucket.Run(t.Context(), client, []string{key}, 2, 2, 1).Int64()
		if err != nil {
			t.Error(err)
			return -1
		}
		return delay
	}
	var group sync.WaitGroup
	results := make(chan int64, 12)
	for range 12 {
		group.Go(func() { results <- take("shared") })
	}
	group.Wait()
	close(results)
	var granted, blocked int
	for delay := range results {
		switch delay {
		case 0:
			granted++
		case 500:
			blocked++
		}
	}
	if granted != 2 || blocked != 10 || take("other") != 0 {
		t.Fatalf("granted %d, blocked %d", granted, blocked)
	}
	server.SetTime(now.Add(125 * time.Millisecond))
	if got := take("shared"); got != 375 {
		t.Fatalf("remaining wait %d", got)
	}
	server.SetTime(now.Add(500 * time.Millisecond))
	if take("shared") != 0 || take("shared") != 500 {
		t.Fatal("fractional refill was lost")
	}
	server.SetTime(now.Add(time.Minute))
	if take("shared") != 0 || take("shared") != 0 || take("shared") != 500 {
		t.Fatal("refilled beyond burst")
	}
}

func TestLimiterCancellation(t *testing.T) {
	client, server := redisForTest(t)
	server.SetTime(time.Now())
	l := limiter{redis: client, kind: "fake"}
	for range policies["fake"].burst {
		if err := l.Wait(t.Context(), "one"); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Millisecond)
	defer cancel()
	if err := l.Wait(ctx, "one"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal(err)
	}
	if err := l.Wait(t.Context(), "two"); err != nil {
		t.Fatal(err)
	}
}

func TestLimiterChargesCost(t *testing.T) {
	client, server := redisForTest(t)
	server.SetTime(time.Now())
	l := limiter{redis: client, kind: "gmail"}
	for range policies["gmail"].burst / 10 {
		if err := l.WaitN(t.Context(), "one", 10); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Millisecond)
	defer cancel()
	if err := l.WaitN(ctx, "one", 10); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("a full bucket spent in 10-unit calls must make the next 10-unit call wait", err)
	}
}

func TestGmailCost(t *testing.T) {
	gmail := &googleAPI{googleConnector: googleConnector{limiter: limiter{kind: "gmail"}}}
	drive := &googleAPI{googleConnector: googleConnector{limiter: limiter{kind: "google_drive"}}}
	for path, want := range map[string]int{"threads/abc": 10, "threads": 10, "history": 2, "profile": 1} {
		if got := gmail.cost(path); got != want {
			t.Errorf("gmail %s: got %d want %d", path, got, want)
		}
	}
	if got := drive.cost("files"); got != 1 {
		t.Errorf("drive files: got %d", got)
	}
	if gmail := policies["gmail"]; gmail.rate*60+float64(gmail.burst) > 6000 || gmail.burst < 10 {
		t.Fatal("gmail bucket must stay under 6,000 units per user per minute and fit one 10-unit call")
	}
}

func TestIngestLag(t *testing.T) {
	client, _ := redisForTest(t)
	ctx := t.Context()
	check := func(want int64) {
		t.Helper()
		if got, err := ingestLag(ctx, client); err != nil || got != want {
			t.Fatalf("lag=%d, want %d: %v", got, want, err)
		}
	}
	check(0)
	for range 4 {
		if err := client.XAdd(ctx, &redis.XAddArgs{Stream: stream, Values: map[string]string{"kind": "delete"}}).Err(); err != nil {
			t.Fatal(err)
		}
	}
	check(4)
	if err := client.XGroupCreate(ctx, stream, group, "0").Err(); err != nil {
		t.Fatal(err)
	}
	check(4)
	deliveries, err := client.XReadGroup(ctx, &redis.XReadGroupArgs{Group: group, Consumer: "worker", Streams: []string{stream, ">"}, Count: 2}).Result()
	if err != nil {
		t.Fatal(err)
	}
	check(4)
	if err = client.XAck(ctx, stream, group, deliveries[0].Messages[0].ID).Err(); err != nil {
		t.Fatal(err)
	}
	check(3)
}

func TestFakePages(t *testing.T) {
	client, _ := redisForTest(t)
	f := fakeConnector{limiter{redis: client, kind: "fake"}}
	creds := json.RawMessage(`{"docs":3,"page":2,"seed":7,"deletes":[1],"fail_docs":[2]}`)
	if _, err := f.Validate(t.Context(), json.RawMessage(`{"page":0}`)); err == nil {
		t.Fatal("invalid page size accepted")
	}
	fetch := func(cursor Cursor) (page, Cursor) {
		t.Helper()
		var changes page
		next, err := f.Sync(t.Context(), creds, cursor, &changes)
		if err != nil {
			t.Fatal(err)
		}
		return changes, next
	}
	first, cursor := fetch(Cursor{Lane: backfill})
	replay, _ := fetch(Cursor{Lane: backfill})
	if len(first) != 2 || cursor.Done || first[1].doc.Err == nil || first[0].doc.Body != replay[0].doc.Body {
		t.Fatal(first)
	}
	last, cursor := fetch(cursor)
	if !cursor.Done || len(last) != 1 || last[0].doc.ExternalID != "3" {
		t.Fatal(last)
	}
	initial, cursor := fetch(Cursor{Lane: incremental})
	added, _ := fetch(cursor)
	if len(initial) != 0 || len(added) != 2 || !added[0].deleted || added[0].doc.ExternalID != "1" || added[1].doc.ExternalID != "4" {
		t.Fatal(added)
	}
}

func TestEmptyCorpus(t *testing.T) {
	client, _ := redisForTest(t)
	f := fakeConnector{limiter{redis: client, kind: "fake"}}
	var changes page
	creds := json.RawMessage(`{"docs":0}`)
	last, err := f.Sync(t.Context(), creds, Cursor{Lane: backfill}, &changes)
	if err != nil || !last.Done || len(changes) != 0 {
		t.Fatalf("empty backfill did not finish: %v", err)
	}
	first, err := f.Sync(t.Context(), creds, Cursor{Lane: incremental}, &changes)
	if err != nil || len(changes) != 0 {
		t.Fatalf("initial incremental poll failed: %v", err)
	}
	_, err = f.Sync(t.Context(), creds, first, &changes)
	if err != nil || len(changes) != 1 || changes[0].doc.ExternalID != "1" {
		t.Fatalf("missing first new document: %v", err)
	}
}

func TestFakeFailures(t *testing.T) {
	client, _ := redisForTest(t)
	f := fakeConnector{limiter{redis: client, kind: "fake"}}
	creds := json.RawMessage(`{"errors":{"1":429,"2":500,"3":401},"retry_after":8}`)
	var changes page
	for _, status := range []int{429, 500, 401, 0} {
		_, err := f.Sync(t.Context(), creds, Cursor{Lane: backfill, ConnectionID: "a"}, &changes)
		var vendor *VendorError
		switch status {
		case 0:
			if err != nil {
				t.Fatal(err)
			}
		case 401:
			if !errors.Is(err, ErrAuth) {
				t.Fatal(err)
			}
		default:
			if !errors.As(err, &vendor) || vendor.Status != status {
				t.Fatal(err)
			}
			if status == 429 && retryDelay(err, 0) != 8*time.Second {
				t.Fatal("Retry-After")
			}
		}
	}
}

func request(handler http.Handler, method, path, body, token string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("X-Internal-Token", token)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, req)
	return response
}

func TestInternalAPI(t *testing.T) {
	e := engine{}
	handler := e.handler("token")
	for _, route := range []string{"GET /metrics", "GET /healthz", "POST /connections", "GET /connections", "POST /connections/a/sync", "POST /connections/a/pause", "POST /connections/a/resume", "DELETE /connections/a"} {
		method, path, _ := strings.Cut(route, " ")
		if got := request(handler, method, path, "", "wrong"); got.Code != 401 {
			t.Fatal(route, got.Code)
		}
	}
	for _, path := range []string{"/healthz", "/metrics"} {
		if got := request(handler, "GET", path, "", "token"); got.Code != 200 {
			t.Fatal(got.Code)
		}
	}
	for _, body := range []string{`{"creds":"secret"}`, `{"workspace_id":"w","kind":"fake","scope":"workspace","creds":{"account":"secret"}}`, `{}{}`} {
		got := request(handler, "POST", "/connections", body, "token")
		if got.Code != 400 || strings.Contains(got.Body.String(), "secret") {
			t.Fatal(got.Code)
		}
	}
}

func TestStartupRequiresSecrets(t *testing.T) {
	t.Setenv("ORGBRAIN_SECRET_KEY", "")
	if err := Run(t.Context()); err == nil || !strings.Contains(err.Error(), "ORGBRAIN_SECRET_KEY") {
		t.Fatal(err)
	}
	t.Setenv("ORGBRAIN_SECRET_KEY", base64.StdEncoding.EncodeToString(make([]byte, 32)))
	t.Setenv("SYNCD_INTERNAL_TOKEN", "")
	if err := Run(t.Context()); err == nil || !strings.Contains(err.Error(), "SYNCD_INTERNAL_TOKEN") {
		t.Fatal(err)
	}
}

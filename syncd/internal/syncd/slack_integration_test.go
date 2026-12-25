//go:build integration

package syncd

import (
	"encoding/json"
	"net/http"
	"sync/atomic"
	"testing"
)

func TestSlackConnectAndIdentities(t *testing.T) {
	f := connectFixture(t)
	f.execute(t, `
        ALTER TABLE users ADD COLUMN email varchar(320) UNIQUE;
        UPDATE users SET email='jia@example.org' WHERE id='alice';
        CREATE TABLE identities (
            provider varchar(64), external_id varchar(256), email varchar(320),
            user_id varchar(64) REFERENCES users(id), PRIMARY KEY(provider,external_id)
        );
        INSERT INTO workspaces VALUES ('other');
        INSERT INTO documents(id,workspace_id,source,external_id,title,body,content_hash,visibility,principals)
        VALUES ('slack-live:C1:1','redwood','slack','one','','','x','workspace','{ws:redwood}'),
               ('slack-live:other:C1:1','other','slack','two','','','x','workspace','{ws:other}'),
               ('slack:seed','redwood','slack','three','','','x','workspace','{ws:redwood}')`)
	var mapped atomic.Bool
	mapped.Store(true)
	f.connectors["slack"] = testSlack(t, func(method string, r *http.Request) string {
		switch method {
		case "users.list":
			return `{"members":[{"id":"U1","profile":{"email":"JIA@example.org"}},{"id":"U2","profile":{"email":"unknown@example.org"}}]}`
		case "conversations.list":
			return `{"channels":[{"id":"P1","name":"secret","is_member":true,"is_private":true}]}`
		case "conversations.members":
			if mapped.Load() {
				return `{"members":["U1","U2"]}`
			}
			return `{"members":["U2"]}`
		case "conversations.history":
			return `{"messages":[{"ts":"1700000000.123456","user":"U1","text":"private"}]}`
		}
		return ""
	})
	create := func(scope string) int {
		response := request(f.api, "POST", "/connect", `{"workspace_id":"redwood","user_id":"alice","kind":"slack","scope":"`+scope+`","fields":{"bot_token":"xoxb-test"}}`, "token")
		if response.Code == 200 {
			var result struct{ Connection connection }
			if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			f.id = result.Connection.ID
		}
		return response.Code
	}
	if create("personal") != 400 {
		t.Fatal("Slack allowed a personal connection")
	}
	f.check(t, `SELECT count(*)=3 FROM documents WHERE deleted_at IS NULL`)
	if code := create("workspace"); code != 200 {
		t.Fatalf("Slack connect: %d", code)
	}
	f.check(t, `SELECT count(*)=2 FROM documents WHERE deleted_at IS NULL AND id<>'slack-live:C1:1'`)
	f.check(t, `SELECT deleted_at IS NOT NULL FROM documents WHERE id='slack-live:C1:1'`)
	f.check(t, `SELECT count(*)=1 AND bool_and(doc_id='slack-live:C1:1') FROM outbox WHERE kind='delete'`)
	f.runLane(t, incremental)
	f.check(t, `SELECT user_id='alice' AND email='jia@example.org' FROM identities WHERE provider='slack' AND external_id='U1'`)
	f.check(t, `SELECT user_id IS NULL AND email='unknown@example.org' FROM identities WHERE provider='slack' AND external_id='U2'`)
	f.check(t, `SELECT visibility='acl' AND principals=ARRAY['user:alice','slack:P1'] FROM documents WHERE external_id='P1:1700000000.123456'`)
	mapped.Store(false)
	f.runLane(t, backfill)
	f.check(t, `SELECT message='no mapped members' FROM sync_errors WHERE external_id='P1'`)
	f.check(t, `SELECT deleted_at IS NOT NULL FROM documents WHERE external_id='P1:1700000000.123456'`)
	f.execute(t, `UPDATE users SET email='unknown@example.org' WHERE id='bob';
        UPDATE sync_state SET next_run_at=now() WHERE lane='incremental'`)
	f.runLane(t, incremental)
	f.check(t, `SELECT user_id='bob' FROM identities WHERE provider='slack' AND external_id='U2'`)
	f.check(t, `SELECT deleted_at IS NULL AND principals=ARRAY['user:bob','slack:P1'] FROM documents WHERE external_id='P1:1700000000.123456'`)
	f.check(t, `SELECT count(*)=0 FROM sync_errors WHERE external_id='P1'`)
}

package syncd

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
)

func encodedMail(text string) string { return base64.RawURLEncoding.EncodeToString([]byte(text)) }

func TestGmailBackfill(t *testing.T) {
	connector := testGoogle(t, "gmail", func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/threads/") && r.FormValue("format") != "full" {
			t.Error("expected full thread")
		}
		switch r.URL.Path {
		case "/threads":
			if r.FormValue("q") != "newer_than:30d" {
				t.Error(r.URL)
			}
			if r.FormValue("pageToken") == "more" {
				fmt.Fprint(w, `{}`)
				return
			}
			fmt.Fprint(w, `{"threads":[{"id":"a"},{"id":"junk"},{"id":"promo"},{"id":"social"}],"nextPageToken":"more"}`)
		case "/threads/a":
			fmt.Fprintf(w, `{"messages":[
    {"payload":{"headers":[{"name":"subject","value":"Launch"},{"name":"From","value":"Alice <a@example.org>"},{"name":"Date","value":"Mon"}],
    "mimeType":"multipart/mixed","parts":[{"mimeType":"multipart/alternative","parts":[
     {"mimeType":"text/html","body":{"data":"%s"}},{"mimeType":"text/plain","body":{"data":"%s"}}]},
     {"mimeType":"text/plain","filename":"private.txt","body":{"data":"%s"}}]}},
    {"payload":{"headers":[{"name":"From","value":"Bob"}],"mimeType":"text/html","body":{"data":"%s"}}},
    {"internalDate":"1700000000000","payload":{"mimeType":"text/plain","body":{"data":"%s"}}}
   ]}`, encodedMail("wrong"), encodedMail("Original message"), encodedMail("attachment"),
				encodedMail("<style>bad</style><p>Thanks &amp;    bye</p><script>bad</script>"),
				encodedMail("Reply\r\nOn Monday Alice wrote:\r\n> Original message"))
		case "/threads/junk":
			fmt.Fprint(w, `{"messages":[{"labelIds":["SPAM"]},{"labelIds":["TRASH"]}]}`)
		case "/threads/promo":
			fmt.Fprint(w, `{"messages":[{"labelIds":["CATEGORY_PROMOTIONS"]}]}`)
		case "/threads/social":
			fmt.Fprint(w, `{"messages":[{"labelIds":["CATEGORY_SOCIAL"]}]}`)
		default:
			t.Error(r.URL)
		}
	})
	connector.days = 30
	changes, next := googleFetch(t, connector, Cursor{Lane: backfill, personal: true})
	if len(changes) != 1 || next.Done || !strings.Contains(string(next.Position), "more") {
		t.Fatal(changes, next)
	}
	doc := changes[0].doc
	if doc.Title != "Launch" || doc.URL != "https://mail.google.com/mail/#all/a" || doc.Author != "Alice <a@example.org>" || doc.UpdatedAt.Unix() != 1700000000 ||
		doc.Body != "From: Alice <a@example.org>\nDate: Mon\nOriginal message\n\nFrom: Bob\nDate: \nThanks & bye\n\nFrom: \nDate: \nReply" {
		t.Fatal(doc)
	}
	owner := "alice"
	if !(lease{user: &owner}).prepare(&doc) || doc.Visibility != "owner" || !slices.Equal(doc.Principals, []string{"user:alice"}) || slices.Contains(doc.Principals, "user:bob") {
		t.Fatal(doc)
	}
	changes, next = googleFetch(t, connector, next)
	if !next.Done || len(changes) != 0 {
		t.Fatal(next)
	}
}

func TestGmailPreservesUnmatchedQuote(t *testing.T) {
	part := gmailPart{MimeType: "text/plain"}
	text := "Copied\nOn Friday Alice wrote:\n> new material"
	part.Body.Data = encodedMail(text)
	got, err := part.text(map[string]bool{"earlier": true})
	if err != nil || got != text {
		t.Fatal(got, err)
	}
}

func TestGmailHistory(t *testing.T) {
	connector := testGoogle(t, "gmail", func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/history":
			if r.FormValue("startHistoryId") != "1" || !slices.Equal(r.URL.Query()["historyTypes"], []string{"messageAdded", "messageDeleted", "labelAdded", "labelRemoved"}) {
				t.Error(r.URL)
			}
			if r.FormValue("pageToken") == "p2" {
				fmt.Fprint(w, `{"historyId":"3"}`)
				return
			}
			fmt.Fprint(w, `{"historyId":"2","nextPageToken":"p2","history":[{
    "messagesAdded":[{"message":{"threadId":"a"}}],"messagesDeleted":[{"message":{"threadId":"gone"}}],
    "labelsAdded":[{"message":{"threadId":"trash"}}],"labelsRemoved":[{"message":{"threadId":"back"}}],
    "messages":[{"threadId":"a"}]}]}`)
		case "/threads/gone":
			w.WriteHeader(404)
		case "/threads/trash":
			fmt.Fprint(w, `{"messages":[{"labelIds":["TRASH"]}]}`)
		case "/threads/a", "/threads/back":
			fmt.Fprint(w, `{"messages":[{"labelIds":["INBOX"]}]}`)
		default:
			t.Error(r.URL)
		}
	})
	changes, next := googleFetch(t, connector, Cursor{Lane: incremental, Position: json.RawMessage(`{"token":"1"}`)})
	if !next.More || len(changes) != 4 || changes[0].deleted || !changes[1].deleted || !changes[2].deleted || changes[3].deleted {
		t.Fatal(changes, next)
	}
	_, next = googleFetch(t, connector, next)
	if next.More || string(next.Position) != `{"token":"3"}` {
		t.Fatal(next)
	}
}

func TestGmailHistoryExpired(t *testing.T) {
	connector := testGoogle(t, "gmail", func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/history":
			w.WriteHeader(404)
		case "/profile":
			fmt.Fprint(w, `{"historyId":"current"}`)
		default:
			t.Error(r.URL)
		}
	})
	changes, next := googleFetch(t, connector, Cursor{Lane: incremental, Position: json.RawMessage(`{"token":"old","page":"expired"}`)})
	if len(changes) != 0 || next.More || !next.google.restart || string(next.Position) != `{"token":"current"}` {
		t.Fatal(next)
	}
}

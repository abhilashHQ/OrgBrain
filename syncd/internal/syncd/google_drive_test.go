package syncd

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"unicode/utf8"
)

func TestDriveExportsAndSkips(t *testing.T) {
	connector := testGoogle(t, "google_drive", func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/files":
			if r.FormValue("corpora") != "allDrives" || r.FormValue("includeItemsFromAllDrives") != "true" || r.FormValue("q") != "trashed=false" {
				t.Error(r.URL)
			}
			if r.FormValue("pageToken") == "end" {
				fmt.Fprint(w, `{"files":[]}`)
				return
			}
			fmt.Fprint(w, `{"nextPageToken":"end","files":[
    {"id":"doc","name":"Plan","driveId":"team","mimeType":"application/vnd.google-apps.document","owners":[{"displayName":"Ada"}],"webViewLink":"https://example.org/plan"},
    {"id":"sheet","mimeType":"application/vnd.google-apps.spreadsheet"},
    {"id":"slides","mimeType":"application/vnd.google-apps.presentation","lastModifyingUser":{"displayName":"Bob"}},
    {"id":"pdf","mimeType":"application/pdf"},
    {"id":"large","mimeType":"text/plain","size":"2097153"},
    {"id":"huge","mimeType":"application/vnd.google-apps.document"},
    {"id":"hidden","mimeType":"application/json"}
   ]}`)
		case "/files/doc/export", "/files/slides/export":
			if r.FormValue("mimeType") != "text/plain" {
				t.Error(r.URL)
			}
			fmt.Fprint(w, "body")
		case "/files/sheet/export":
			if r.FormValue("mimeType") != "text/csv" {
				t.Error(r.URL)
			}
			fmt.Fprint(w, strings.Repeat("a", (200<<10)-1)+"界")
		case "/files/huge/export":
			w.WriteHeader(403)
			fmt.Fprint(w, `{"error":{"errors":[{"reason":"exportSizeLimitExceeded"}]}}`)
		case "/files/sheet/permissions":
			fmt.Fprint(w, `{"permissions":[{"type":"domain"}]}`)
		case "/files/slides/permissions":
			fmt.Fprint(w, `{"permissions":[{"type":"anyone"}]}`)
		case "/files/hidden":
			fmt.Fprint(w, `{}`)
		case "/files/hidden/permissions":
			fmt.Fprint(w, `{"permissions":[{"type":"group","emailAddress":"unknown@example.org"}]}`)
		default:
			t.Error(r.URL)
		}
	})
	changes, next := googleFetch(t, connector, Cursor{Lane: backfill})
	if next.Done || next.google.skipped != 3 || len(changes) != 4 {
		t.Fatal(next.google.skipped, len(changes))
	}
	next.google.resolve(changes, nil, nil)
	doc, sheet, slides := changes[0].doc, changes[1].doc, changes[2].doc
	if doc.Visibility != "workspace" || doc.Title != "Plan" || doc.Author != "Ada" || doc.Body != "body" || doc.URL != "https://example.org/plan" ||
		sheet.Visibility != "workspace" || !utf8.ValidString(sheet.Body) || len(sheet.Body) != (200<<10)-1 ||
		slides.Author != "Bob" || slides.Visibility != "workspace" || !changes[3].deleted {
		t.Fatal(doc, len(sheet.Body), slides)
	}
	_, next = googleFetch(t, connector, next)
	if !next.Done || next.google.skipped != 0 {
		t.Fatal(next)
	}
}

func TestDrivePersonalPermissions(t *testing.T) {
	connector := testGoogle(t, "google_drive", func(w http.ResponseWriter, r *http.Request) {
		if r.FormValue("supportsAllDrives") != "true" {
			t.Error(r.URL)
		}
		switch r.URL.Path {
		case "/files":
			if r.FormValue("corpora") != "user" {
				t.Error(r.URL)
			}
			fmt.Fprint(w, `{"files":[{"id":"mine","mimeType":"text/plain"},{"id":"shared","driveId":"team","mimeType":"text/markdown"}]}`)
		case "/files/mine", "/files/shared":
			if r.FormValue("alt") != "media" {
				t.Error(r.URL)
			}
			fmt.Fprint(w, "text")
		case "/files/mine/permissions":
			fmt.Fprint(w, `{"permissions":[]}`)
		case "/files/shared/permissions":
			if r.FormValue("pageToken") == "second" {
				fmt.Fprint(w, `{"permissions":[{"type":"group","emailAddress":"Team@example.org"},{"type":"group","emailAddress":"unknown@example.org"}]}`)
			} else {
				fmt.Fprint(w, `{"nextPageToken":"second","permissions":[{"type":"user","emailAddress":"BOB@example.org"},{"type":"user","emailAddress":"alice@example.org"},{"type":"anyone","deleted":true}]}`)
			}
		default:
			t.Error(r.URL)
		}
	})
	changes, next := googleFetch(t, connector, Cursor{Lane: backfill, personal: true})
	owner := "alice"
	next.google.resolve(changes, map[string]string{"alice@example.org": "alice", "bob@example.org": "bob", "team@example.org": "group-user"}, &owner)
	if len(changes) != 2 || changes[0].doc.Visibility != "owner" || !slices.Equal(changes[0].doc.Principals, []string{"user:alice"}) ||
		changes[1].doc.Visibility != "acl" || !slices.Equal(changes[1].doc.Principals, []string{"user:alice", "user:bob", "user:group-user"}) {
		t.Fatal(changes)
	}
}

func TestDriveChanges(t *testing.T) {
	var changed atomic.Bool
	connector := testGoogle(t, "google_drive", func(w http.ResponseWriter, r *http.Request) {
		if r.FormValue("supportsAllDrives") != "true" {
			t.Error(r.URL)
		}
		switch r.URL.Path {
		case "/changes":
			if r.FormValue("includeRemoved") != "true" || r.FormValue("includeItemsFromAllDrives") != "true" {
				t.Error(r.URL)
			}
			switch r.FormValue("pageToken") {
			case "start":
				fmt.Fprint(w, `{"nextPageToken":"more","changes":[{"fileId":"kept"},{"fileId":"removed","removed":true},{"fileId":"trash"},{"fileId":"gone"},{"fileId":"lost"}]}`)
			case "more":
				fmt.Fprint(w, `{"newStartPageToken":"end","changes":[{"fileId":"kept"}]}`)
			default:
				t.Error(r.URL)
			}
		case "/files/trash":
			fmt.Fprint(w, `{"id":"trash","trashed":true}`)
		case "/files/gone":
			w.WriteHeader(404)
		case "/files/lost":
			w.WriteHeader(403)
			fmt.Fprint(w, `{"error":{"errors":[{"reason":"insufficientFilePermissions"}]}}`)
		case "/files/kept":
			if r.FormValue("alt") == "media" {
				fmt.Fprint(w, "unchanged")
			} else {
				fmt.Fprint(w, `{"id":"kept","mimeType":"text/plain"}`)
			}
		case "/files/kept/permissions":
			email := "alice@example.org"
			if changed.Load() {
				email = "bob@example.org"
			}
			fmt.Fprintf(w, `{"permissions":[{"type":"user","emailAddress":"%s"}]}`, email)
		default:
			t.Error(r.URL)
		}
	})
	changes, next := googleFetch(t, connector, Cursor{Lane: incremental, Position: json.RawMessage(`{"token":"start"}`)})
	if !next.More || len(changes) != 5 || changes[0].deleted {
		t.Fatal(next, changes)
	}
	for i, id := range []string{"removed", "trash", "gone", "lost"} {
		if !changes[i+1].deleted || changes[i+1].doc.ExternalID != id {
			t.Fatal(changes)
		}
	}
	users := map[string]string{"alice@example.org": "alice", "bob@example.org": "bob"}
	next.google.resolve(changes, users, nil)
	original := changes[0].doc
	changed.Store(true)
	changes, next = googleFetch(t, connector, next)
	next.google.resolve(changes, users, nil)
	if next.More || string(next.Position) != `{"token":"end"}` || len(changes) != 1 || contentHash(original) == contentHash(changes[0].doc) || original.Body != changes[0].doc.Body {
		t.Fatal(next, changes)
	}
}

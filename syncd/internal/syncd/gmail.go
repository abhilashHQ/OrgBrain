package syncd

import (
	"context"
	"encoding/base64"
	"errors"
	"html"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type gmailPart struct {
	MimeType, Filename string
	Headers            []struct{ Name, Value string }
	Body               struct{ Data, AttachmentID string }
	Parts              []gmailPart
}

func (part gmailPart) header(name string) string {
	for _, header := range part.Headers {
		if strings.EqualFold(name, header.Name) {
			return header.Value
		}
	}
	return ""
}

var (
	gmailHidden = regexp.MustCompile(`(?is)<!--.*?-->|<script\b[^>]*>.*?</script\s*>|<style\b[^>]*>.*?</style\s*>`)
	gmailBreak  = regexp.MustCompile(`(?i)</?(?:p|br|div|blockquote|li|tr)\b[^>]*>`)
	gmailTag    = regexp.MustCompile(`<[^>]*>`)
	gmailReply  = regexp.MustCompile(`(?m)^\s*On [^\n]+ wrote:[ \t]*$`)
)

func (part gmailPart) collect(plain, formatted *[]string) error {
	if part.Filename != "" || part.Body.AttachmentID != "" || strings.HasPrefix(strings.ToLower(part.header("Content-Disposition")), "attachment") {
		return nil
	}
	for _, child := range part.Parts {
		if err := child.collect(plain, formatted); err != nil {
			return err
		}
	}
	if part.Body.Data == "" || (part.MimeType != "text/plain" && part.MimeType != "text/html") {
		return nil
	}
	data, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(part.Body.Data, "="))
	if err != nil {
		return errGoogleResponse
	}
	text := strings.TrimSpace(strings.ReplaceAll(string(data), "\r\n", "\n"))
	if text == "" {
		return nil
	}
	if part.MimeType == "text/plain" {
		*plain = append(*plain, text)
	} else {
		text = gmailHidden.ReplaceAllString(text, " ")
		text = gmailBreak.ReplaceAllString(text, "\n")
		text = html.UnescapeString(gmailTag.ReplaceAllString(text, ""))
		*formatted = append(*formatted, text)
	}
	return nil
}

func (part gmailPart) text(earlier map[string]bool) (string, error) {
	var plain, formatted []string
	if err := part.collect(&plain, &formatted); err != nil {
		return "", err
	}
	text := strings.Join(plain, "\n")
	if len(plain) == 0 {
		text = strings.Join(formatted, "\n")
	}
	for _, match := range gmailReply.FindAllStringIndex(text, -1) {
		lines := strings.Split(text[match[1]:], "\n")
		for i, line := range lines {
			lines[i] = strings.TrimLeft(line, " \t>")
		}
		quote := strings.Join(strings.Fields(strings.Join(lines, " ")), " ")
		if quote != "" && earlier[quote] {
			text = text[:match[0]]
			break
		}
	}
	if len(plain) == 0 {
		text = strings.Join(strings.Fields(text), " ")
	}
	return strings.TrimSpace(text), nil
}

type gmailMessage struct {
	LabelIDs     []string
	InternalDate string
	Payload      gmailPart
}

func (message gmailMessage) ignored() bool {
	for _, label := range message.LabelIDs {
		switch label {
		case "SPAM", "TRASH", "CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL":
			return true
		}
	}
	return false
}

func (api *googleAPI) gmailThread(ctx context.Context, id string, lane string, emit Emitter) error {
	var thread struct{ Messages []gmailMessage }
	err := api.read(ctx, "threads/"+url.PathEscape(id), url.Values{"format": {"full"}}, &thread)
	var vendor *VendorError
	if errors.As(err, &vendor) && vendor.Status == 404 {
		return emit.Delete(id)
	}
	if err != nil {
		return err
	}
	if len(thread.Messages) == 0 {
		return errGoogleResponse
	}
	first := thread.Messages[0].Payload
	doc := RawDoc{ExternalID: id, Title: first.header("Subject"), Author: first.header("From"),
		URL: "https://mail.google.com/mail/#all/" + id, Visibility: "owner"}
	earlier := make(map[string]bool)
	var messages []string
	included := false
	for _, message := range thread.Messages {
		if !message.ignored() {
			included = true
		}
		part := message.Payload
		text, err := part.text(earlier)
		if err != nil {
			return emit.Upsert(RawDoc{ExternalID: id, Err: err})
		}
		earlier[strings.Join(strings.Fields(text), " ")] = true
		messages = append(messages, "From: "+part.header("From")+"\nDate: "+part.header("Date")+"\n"+text)
		if millis, err := strconv.ParseInt(message.InternalDate, 10, 64); err == nil {
			doc.UpdatedAt = time.UnixMilli(millis).UTC()
		}
	}
	if !included {
		if lane == incremental {
			return emit.Delete(id)
		}
		return nil
	}
	doc.Body = strings.Join(messages, "\n\n")
	return emit.Upsert(doc)
}

type gmailEvent struct{ Message struct{ ThreadID string } }
type gmailHistory struct {
	MessagesAdded, MessagesDeleted, LabelsAdded, LabelsRemoved []gmailEvent
	Messages                                                   []struct{ ThreadID string }
}

func (api *googleAPI) gmail(ctx context.Context, cursor *Cursor, position *googlePosition, emit Emitter) error {
	// Small pages bound the work a quota rejection throws away: a failed page is fetched again from its start.
	query := url.Values{"maxResults": {"10"}}
	if position.Page != "" {
		query.Set("pageToken", position.Page)
	}
	var ids []string
	if cursor.Lane == backfill {
		query.Set("q", "newer_than:"+strconv.Itoa(api.days)+"d")
		var result struct {
			Threads       []struct{ ID string }
			NextPageToken string
		}
		if err := api.read(ctx, "threads", query, &result); err != nil {
			return err
		}
		position.Page = result.NextPageToken
		for _, thread := range result.Threads {
			ids = append(ids, thread.ID)
		}
	} else {
		query.Set("startHistoryId", position.Token)
		query["historyTypes"] = []string{"messageAdded", "messageDeleted", "labelAdded", "labelRemoved"}
		var result struct {
			History                  []gmailHistory
			NextPageToken, HistoryID string
		}
		err := api.read(ctx, "history", query, &result)
		var vendor *VendorError
		if errors.As(err, &vendor) && vendor.Status == 404 {
			var profile struct{ HistoryID string }
			if err := api.read(ctx, "profile", nil, &profile); err != nil {
				return err
			}
			if profile.HistoryID == "" {
				return errGoogleResponse
			}
			*position = googlePosition{Token: profile.HistoryID}
			cursor.google.restart = true
			return nil
		}
		if err != nil {
			return err
		}
		position.Page = result.NextPageToken
		// A history page token is relative to the original startHistoryId.
		if position.Page == "" {
			if result.HistoryID == "" {
				return errGoogleResponse
			}
			position.Token = result.HistoryID
		}
		for _, record := range result.History {
			for _, events := range [][]gmailEvent{record.MessagesAdded, record.MessagesDeleted, record.LabelsAdded, record.LabelsRemoved} {
				for _, event := range events {
					ids = append(ids, event.Message.ThreadID)
				}
			}
			for _, message := range record.Messages {
				ids = append(ids, message.ThreadID)
			}
		}
	}
	seen := make(map[string]bool)
	for _, id := range ids {
		if id == "" {
			return errGoogleResponse
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		if err := api.gmailThread(ctx, id, cursor.Lane, emit); err != nil {
			return err
		}
	}
	return nil
}

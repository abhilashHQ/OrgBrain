package syncd

import (
	"context"
	"errors"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

type slackMessage struct {
	TS, User, Text, Subtype string
	BotID                   string `json:"bot_id"`
	ThreadTS                string `json:"thread_ts"`
	DeletedTS               string `json:"deleted_ts"`
	Deleted                 bool
	ReplyCount              int    `json:"reply_count"`
	LatestReply             string `json:"latest_reply"`
	Edited                  struct{ TS string }
}

func (m slackMessage) gone() bool {
	return m.Deleted || m.Subtype == "tombstone" || m.Subtype == "message_deleted" || m.Subtype == "deleted"
}

func (m slackMessage) human() bool {
	return m.BotID == "" && m.User != "" && !m.gone() &&
		(m.Subtype == "" || m.Subtype == "thread_broadcast" || m.Subtype == "file_share")
}

func slackMicros(ts string) int64 {
	seconds, fraction, _ := strings.Cut(ts, ".")
	value, err := strconv.ParseInt(seconds+(fraction + "000000")[:6], 10, 64)
	if err != nil {
		return 0
	}
	return value
}

var slackMention = regexp.MustCompile(`<@([A-Za-z0-9]+)(?:\|[^>]*)?>`)

type slackNames map[string]string

func (names slackNames) name(id string) string {
	if names[id] != "" {
		return names[id]
	}
	return id
}

func (names slackNames) resolve(text string) string {
	return slackMention.ReplaceAllStringFunc(text, func(mention string) string {
		id, _, _ := strings.Cut(mention[2:len(mention)-1], "|")
		return "@" + names.name(id)
	})
}

func (api *slackAPI) thread(ctx context.Context, channel slackChannel, parent slackMessage, state *slackState, emit Emitter) error {
	id := channel.ID + ":" + parent.TS
	if parent.gone() {
		return emit.Delete(id)
	}
	if !parent.human() {
		return nil
	}
	messages := []slackMessage{parent}
	if parent.ReplyCount > 0 {
		fields := url.Values{"channel": {channel.ID}, "ts": {parent.TS}}
		err := api.list(ctx, "conversations.replies", fields, func(result slackResponse) error {
			if result.Messages == nil {
				return errSlackResponse
			}
			for _, reply := range result.Messages {
				if reply.TS == parent.TS {
					if reply.gone() {
						return errSlackThreadGone
					}
					continue
				}
				if reply.human() && (reply.ThreadTS == "" || reply.ThreadTS == parent.TS) {
					messages = append(messages, reply)
				}
			}
			return nil
		})
		if errors.Is(err, errSlackThreadGone) {
			return emit.Delete(id)
		}
		if err != nil {
			return err
		}
	}
	slices.SortFunc(messages, func(a, b slackMessage) int { return strings.Compare(a.TS, b.TS) })
	var lines []string
	updated := slackMicros(parent.LatestReply)
	for _, message := range messages {
		updated = max(updated, slackMicros(message.TS), slackMicros(message.Edited.TS))
		text := strings.ReplaceAll(strings.ReplaceAll(message.Text, "\r\n", "\n"), "\n", " ")
		lines = append(lines, state.Names.name(message.User)+": "+state.Names.resolve(text))
	}
	first, _, _ := strings.Cut(parent.Text, "\n")
	title := []rune(state.Names.resolve(strings.TrimSpace(first)))
	doc := RawDoc{
		ExternalID: id, Title: "#" + channel.Name + " · " + string(title[:min(80, len(title))]),
		Body: strings.Join(lines, "\n"), Author: state.Names.name(parent.User),
		URL:       state.Origin + "/archives/" + channel.ID + "/p" + strings.ReplaceAll(parent.TS, ".", ""),
		UpdatedAt: time.UnixMicro(updated).UTC(), Visibility: "workspace",
	}
	if channel.Private {
		doc.Visibility = "acl"
	}
	return emit.Upsert(doc)
}

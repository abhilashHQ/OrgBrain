package syncd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"
)

type slackState struct {
	Latest         string `json:",omitempty"`
	TeamID, Origin string
	Newest         map[string]int64
	LastReconcile  int64

	// These fields live only for one sweep. Emails never enter the cursor.
	Names                   slackNames     `json:",omitempty"`
	Remaining               []slackChannel `json:",omitempty"`
	Next                    string         `json:",omitempty"`
	Started, Oldest, Before int64
	Reconcile               bool
}

const slackDay = int64(24 * time.Hour / time.Microsecond)

func (api *slackAPI) start(ctx context.Context, state *slackState, page *slackPage, lane string) error {
	auth, err := api.call(ctx, "auth.test", nil)
	if err != nil {
		return err
	}
	teamURL, err := url.Parse(auth.URL)
	if err != nil || auth.TeamID == "" || !strings.HasSuffix(teamURL.Hostname(), ".slack.com") {
		return errSlackResponse
	}
	if state.TeamID != "" && auth.TeamID != state.TeamID {
		return ErrAuth
	}
	state.TeamID, api.teamID = auth.TeamID, auth.TeamID
	state.Origin = "https://" + teamURL.Hostname()
	state.Started = time.Now().UnixMicro()
	state.Names = slackNames{}
	page.emails = make(map[string]string)
	if err := api.directory(ctx, state.Names, page.emails); err != nil {
		return err
	}
	fields := url.Values{"types": {"public_channel,private_channel"}, "exclude_archived": {"true"}}
	err = api.list(ctx, "conversations.list", fields, func(result slackResponse) error {
		if result.Channels == nil {
			return errSlackResponse
		}
		for _, channel := range result.Channels {
			if channel.Member && !channel.Archived {
				if channel.ID == "" {
					return errSlackResponse
				}
				state.Remaining = append(state.Remaining, channel)
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	if lane == incremental {
		// The initial backfill already covers all history.
		if state.LastReconcile == 0 {
			state.LastReconcile = state.Started
		}
		state.Reconcile = state.Started-state.LastReconcile >= 7*slackDay
		newest := make(map[string]int64)
		page.active = make([]string, 0, len(state.Remaining))
		for _, channel := range state.Remaining {
			page.active = append(page.active, channel.ID)
			newest[channel.ID] = state.Newest[channel.ID]
		}
		state.Newest = newest
	}
	return nil
}

func (s slackConnector) Sync(ctx context.Context, creds json.RawMessage, cursor Cursor, emit Emitter) (Cursor, error) {
	api, err := s.client(creds)
	if err != nil {
		return cursor, err
	}
	var state slackState
	if len(cursor.Position) > 0 {
		if err := json.Unmarshal(cursor.Position, &state); err != nil {
			return cursor, err
		}
	}
	data := &slackPage{}
	api.teamID = state.TeamID
	if len(state.Remaining) == 0 {
		if err := api.start(ctx, &state, data, cursor.Lane); err != nil {
			return cursor, err
		}
	}
	if len(state.Remaining) > 0 {
		data.channel = state.Remaining[0]
		// A long-running backfill can outlive the channel's original visibility.
		if time.Now().UnixMicro()-state.Started > syncInterval("slack").Microseconds() {
			var result slackResponse
			result, err = api.call(ctx, "conversations.info", url.Values{"channel": {data.channel.ID}})
			if err == nil {
				if result.Channel.ID != data.channel.ID {
					return cursor, errSlackResponse
				}
				data.channel = result.Channel
				if !data.channel.Member || data.channel.Archived {
					err = errSlackChannelGone
				}
			}
		}
		if err == nil && data.channel.Private {
			data.members, err = api.members(ctx, data.channel.ID)
		}
		if err == nil {
			err = api.history(ctx, &state, data, cursor.Lane, emit)
		}
		if errors.Is(err, errSlackChannelGone) {
			data.lost = true
			state.Next = ""
		} else if err != nil {
			return cursor, err
		}
		if state.Next == "" {
			state.Remaining = state.Remaining[1:]
			state.Before, state.Oldest = 0, 0
			state.Latest = ""
		}
	}
	finished := len(state.Remaining) == 0
	if finished {
		if state.Reconcile {
			state.LastReconcile = state.Started
		}
		state.Names, state.Started, state.Reconcile = nil, 0, false
	}
	cursor.Position, err = json.Marshal(state)
	cursor.Done = finished && cursor.Lane == backfill
	cursor.More = !finished && cursor.Lane == incremental
	cursor.slack = data
	return cursor, err
}

func slackTimestamp(micros int64) string {
	return fmt.Sprintf("%d.%06d", micros/1_000_000, micros%1_000_000)
}

func (api *slackAPI) history(ctx context.Context, state *slackState, data *slackPage, lane string, emit Emitter) error {
	channel := data.channel
	fields := url.Values{"channel": {channel.ID}, "limit": {"200"}}
	if state.Next != "" {
		fields.Set("cursor", state.Next)
	}
	if state.Latest != "" {
		fields.Set("latest", state.Latest)
	}
	if lane == incremental {
		if state.Oldest == 0 {
			newest := state.Newest[channel.ID]
			if newest == 0 {
				newest = state.Started
			}
			state.Oldest = newest - slackDay
		}
		oldest := state.Oldest
		if state.Reconcile {
			oldest = min(oldest, state.Started-90*slackDay)
		}
		fields.Set("oldest", slackTimestamp(oldest))
	}
	result, err := api.call(ctx, "conversations.history", fields)
	if errors.Is(err, errSlackCursor) && state.Before != 0 {
		// Slack cursors can expire while a backfill is paused. Resume just
		// before the oldest timestamp in the last committed history page.
		state.Latest = slackTimestamp(state.Before)
		fields.Del("cursor")
		fields.Set("latest", state.Latest)
		state.Next = ""
		result, err = api.call(ctx, "conversations.history", fields)
	}
	if err != nil {
		return err
	}
	if result.Messages == nil || (result.Metadata.Next != "" && result.Metadata.Next == state.Next) {
		return errSlackResponse
	}
	// Slack history is descending. Limit reconciliation to the fully enumerated
	// interval, so a failed or interrupted next page cannot remove unseen threads.
	before := state.Before
	if before == 0 {
		before = state.Started
	}
	lower := before
	for _, parent := range result.Messages {
		if parent.DeletedTS != "" {
			parent.TS = parent.DeletedTS
		}
		ts := slackMicros(parent.TS)
		if ts <= 0 {
			return errSlackResponse
		}
		lower = min(lower, ts)
		if lane == incremental {
			state.Newest[channel.ID] = max(state.Newest[channel.ID], ts)
		}
		if parent.ThreadTS != "" && parent.ThreadTS != parent.TS {
			continue
		}
		if state.Reconcile {
			data.seen = append(data.seen, channel.ID+":"+parent.TS)
		}
		// Older pages are ID-only during the weekly sweep. In the overlap,
		// reply edits can leave latest_reply unchanged, so reread the thread.
		if !state.Reconcile || ts > state.Oldest || parent.gone() {
			if err := api.thread(ctx, channel, parent, state, emit); err != nil {
				return err
			}
		}
	}
	state.Next = result.Metadata.Next
	if state.Next == "" {
		lower = state.Started - 90*slackDay
	}
	if state.Reconcile {
		data.lower, data.before = max(lower, state.Started-90*slackDay), before
	}
	state.Before = lower
	return nil
}

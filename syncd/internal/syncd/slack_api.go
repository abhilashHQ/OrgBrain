package syncd

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type slackConnector struct {
	baseURL string
	limiter limiter
}

func (slackConnector) Kind() string   { return "slack" }
func (slackConnector) Auth() AuthSpec { return Token }
func (slackConnector) TokenFields() []Field {
	return []Field{{Name: "bot_token", Label: "Bot User OAuth Token", Secret: true, Help: "Paste the xoxb- token from Install App."}}
}

type slackAPI struct {
	slackConnector
	token, teamID string
}

func (s slackConnector) client(creds json.RawMessage) (*slackAPI, error) {
	var fields struct {
		Token string `json:"bot_token"`
	}
	if json.Unmarshal(creds, &fields) != nil || !strings.HasPrefix(fields.Token, "xoxb-") || len(fields.Token) == 5 {
		return nil, ErrAuth
	}
	return &slackAPI{slackConnector: s, token: fields.Token}, nil
}

type slackResponse struct {
	OK       bool
	Error    string
	Team     string
	TeamID   string `json:"team_id"`
	User     string
	URL      string
	Channels []slackChannel
	Channel  slackChannel
	Members  json.RawMessage
	Messages []slackMessage
	HasMore  bool `json:"has_more"`
	Metadata struct {
		Next string `json:"next_cursor"`
	} `json:"response_metadata"`
}

type slackChannel struct {
	ID, Name string
	Member   bool `json:"is_member"`
	Archived bool `json:"is_archived"`
	Private  bool `json:"is_private"`
}

type slackUser struct {
	ID, Name string
	RealName string `json:"real_name"`
	Profile  struct {
		DisplayName string `json:"display_name"`
		RealName    string `json:"real_name"`
		Email       string
	}
}

var errSlackThreadGone = errors.New("Slack thread unavailable")
var errSlackChannelGone = errors.New("Slack channel unavailable")
var errSlackResponse = errors.New("invalid Slack response")
var errSlackCursor = errors.New("expired Slack cursor")

func (api *slackAPI) call(ctx context.Context, method string, fields url.Values) (slackResponse, error) {
	var result slackResponse
	// Only the first auth.test lacks a team ID. Wait hashes the key before sending it to Redis.
	key := api.teamID
	if key == "" {
		key = api.token
	}
	if err := api.limiter.Wait(ctx, key); err != nil {
		return result, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, api.baseURL+method, strings.NewReader(fields.Encode()))
	if err != nil {
		return result, err
	}
	req.Header.Set("Authorization", "Bearer "+api.token)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	client := http.Client{Timeout: 30 * time.Second}
	response, err := client.Do(req)
	if err != nil {
		return result, err
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusUnauthorized {
		return result, ErrAuth
	}
	if response.StatusCode != http.StatusOK {
		seconds, _ := strconv.Atoi(response.Header.Get("Retry-After"))
		return result, &VendorError{Status: response.StatusCode, RetryAfter: time.Duration(seconds) * time.Second}
	}
	if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
		return result, errSlackResponse
	}
	if result.OK {
		if result.HasMore && result.Metadata.Next == "" {
			return result, errSlackResponse
		}
		return result, nil
	}
	switch result.Error {
	case "invalid_auth", "account_inactive", "token_revoked", "token_expired", "not_authed":
		return result, ErrAuth
	case "thread_not_found":
		return result, errSlackThreadGone
	case "invalid_cursor":
		return result, errSlackCursor
	case "channel_not_found", "not_in_channel", "is_archived":
		return result, errSlackChannelGone
	default:
		return result, errors.New("Slack request failed")
	}
}

func (s slackConnector) Validate(ctx context.Context, creds json.RawMessage) (AccountInfo, error) {
	api, err := s.client(creds)
	if err != nil {
		return AccountInfo{}, err
	}
	auth, err := api.call(ctx, "auth.test", nil)
	if err != nil {
		return AccountInfo{}, err
	}
	if auth.Team == "" || auth.User == "" {
		return AccountInfo{}, errSlackResponse
	}
	return AccountInfo{Label: auth.Team + " · " + auth.User}, nil
}

// Directory, membership and reply lists must be complete before publishing a page.
func (api *slackAPI) list(ctx context.Context, method string, fields url.Values, consume func(slackResponse) error) error {
	fields.Set("limit", "200")
	for {
		result, err := api.call(ctx, method, fields)
		if err != nil {
			return err
		}
		if err := consume(result); err != nil {
			return err
		}
		if result.Metadata.Next == "" {
			return nil
		}
		if result.Metadata.Next == fields.Get("cursor") {
			return errSlackResponse
		}
		fields.Set("cursor", result.Metadata.Next)
	}
}

func (api *slackAPI) directory(ctx context.Context, names, emails map[string]string) error {
	return api.list(ctx, "users.list", url.Values{}, func(result slackResponse) error {
		var users []slackUser
		if json.Unmarshal(result.Members, &users) != nil || users == nil {
			return errSlackResponse
		}
		for _, user := range users {
			for _, name := range []string{user.Profile.DisplayName, user.RealName, user.Profile.RealName, user.Name, user.ID} {
				if name != "" {
					names[user.ID] = name
					break
				}
			}
			if user.ID != "" && user.Profile.Email != "" {
				emails[user.ID] = user.Profile.Email
			}
		}
		return nil
	})
}

func (api *slackAPI) members(ctx context.Context, channel string) ([]string, error) {
	var members []string
	err := api.list(ctx, "conversations.members", url.Values{"channel": {channel}}, func(result slackResponse) error {
		var ids []string
		if json.Unmarshal(result.Members, &ids) != nil || ids == nil {
			return errSlackResponse
		}
		members = append(members, ids...)
		return nil
	})
	return members, err
}

package syncd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"slices"
	"strconv"
	"time"
)

type fakeConnector struct {
	limiter limiter
}

type fakeConfig struct {
	Docs       int         `json:"docs"`
	Page       int         `json:"page"`
	Seed       int64       `json:"seed"`
	Account    string      `json:"account"`
	Deletes    []int       `json:"deletes"`
	FailDocs   []int       `json:"fail_docs"`
	Errors     map[int]int `json:"errors"`
	RetryAfter int         `json:"retry_after"`
}

func (fakeConnector) Kind() string   { return "fake" }
func (fakeConnector) Auth() AuthSpec { return Token }

func parseFake(creds json.RawMessage) (fakeConfig, error) {
	cfg := fakeConfig{Page: 50, RetryAfter: 1}
	if json.Unmarshal(creds, &cfg) != nil || cfg.Docs < 0 || cfg.Page < 1 || cfg.Page > 1000 ||
		cfg.RetryAfter < 0 || int64(cfg.RetryAfter) > int64((1<<63-1)/time.Second) {
		return cfg, errors.New("invalid fake configuration")
	}
	if cfg.Account == "" {
		cfg.Account = strconv.FormatInt(cfg.Seed, 10)
	}
	return cfg, nil
}

func (f fakeConnector) Validate(ctx context.Context, creds json.RawMessage) (AccountInfo, error) {
	cfg, err := parseFake(creds)
	if err != nil {
		return AccountInfo{}, err
	}
	return AccountInfo{Label: "Fake account"}, f.limiter.Wait(ctx, cfg.Account)
}

func (f fakeConnector) Sync(ctx context.Context, creds json.RawMessage, cursor Cursor, emit Emitter) (Cursor, error) {
	cfg, err := parseFake(creds)
	if err != nil {
		return cursor, err
	}
	if err = f.limiter.Wait(ctx, cfg.Account); err != nil {
		return cursor, err
	}
	if len(cfg.Errors) > 0 {
		// Failed calls don't advance the cursor. Count them across workers and both lanes.
		key := "orgbrain:syncd:fake:calls:" + cursor.ConnectionID
		call, err := f.limiter.redis.Incr(ctx, key).Result()
		if err != nil {
			return cursor, err
		}
		f.limiter.redis.Expire(ctx, key, 7*24*time.Hour)
		switch status := cfg.Errors[int(call)]; status {
		case 401:
			return cursor, ErrAuth
		case 429, 500:
			return cursor, &VendorError{Status: status, RetryAfter: time.Duration(cfg.RetryAfter) * time.Second}
		}
	}
	var position struct {
		Offset int `json:"offset"`
	}
	if len(cursor.Position) > 0 {
		if err := json.Unmarshal(cursor.Position, &position); err != nil {
			return cursor, err
		}
	}
	start := position.Offset
	end := start + min(cfg.Page, cfg.Docs-start)
	if cursor.Lane == incremental {
		// The first poll establishes a watermark while backfill owns IDs 1..docs.
		if len(cursor.Position) == 0 {
			start, end = cfg.Docs, cfg.Docs
		} else {
			end = start + 1
			for _, id := range cfg.Deletes {
				if err := emit.Delete(strconv.Itoa(id)); err != nil {
					return cursor, err
				}
			}
		}
	}
	for index := start; index < end; index++ {
		id := index + 1
		sample := rand.NewPCG(uint64(cfg.Seed), uint64(id)).Uint64()
		doc := RawDoc{
			ExternalID: strconv.Itoa(id),
			Title:      fmt.Sprintf("Document %d", id),
			Body:       fmt.Sprintf("Fake document %d, sample %x", id, sample),
			UpdatedAt:  time.Unix(1700000000+int64(id), 0).UTC(),
		}
		if slices.Contains(cfg.FailDocs, id) {
			doc.Err = errors.New("fake document failed")
		}
		if err := emit.Upsert(doc); err != nil {
			return cursor, err
		}
	}
	position.Offset = end
	cursor.Position, err = json.Marshal(position)
	cursor.Done = cursor.Lane == backfill && end >= cfg.Docs
	return cursor, err
}

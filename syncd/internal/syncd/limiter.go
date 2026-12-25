package syncd

import (
	"context"
	"crypto/sha256"
	"fmt"
	"time"

	"github.com/redis/go-redis/v9"
)

type policy struct {
	rate     float64
	burst    int
	interval time.Duration
}

// Rates are in vendor quota units per second. Most vendors charge one unit per request; Gmail charges per method
// (see googleAPI.cost) against a default of 6,000 units per user per minute, so any 60 s window here stays under it
// (90*60 + 100 burst = 5,500).
var policies = map[string]policy{
	"atlassian":    {rate: 5, burst: 10},
	"github":       {rate: 1, burst: 10},
	"gmail":        {rate: 90, burst: 100},
	"google_drive": {rate: 10, burst: 10},
	"linear":       {rate: 0.6, burst: 10},
	"notion":       {rate: 3, burst: 6},
	"slack":        {rate: 50.0 / 60, burst: 5, interval: 5 * time.Minute},
	"fake":         {rate: 10, burst: 5, interval: 5 * time.Minute},
}

func syncInterval(kind string) time.Duration {
	if interval := policies[kind].interval; interval > 0 {
		return interval
	}
	return 5 * time.Minute
}

// Use the Redis clock so all workers agree on the refill window.
var bucket = redis.NewScript(`
local clock = redis.call('TIME')
local now = clock[1] * 1000 + math.floor(clock[2] / 1000)
local rate, burst, cost = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
local state = redis.call('HMGET', KEYS[1], 'tokens', 'at')
local tokens = tonumber(state[1]) or burst
local at = tonumber(state[2]) or now
tokens = math.min(burst, tokens + math.max(0, now - at) * rate / 1000)
local wait = 0
if tokens >= cost then
    tokens = tokens - cost
else
    wait = math.ceil((cost - tokens) * 1000 / rate)
end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'at', math.max(now, at))
redis.call('PEXPIRE', KEYS[1], math.ceil(burst * 1000 / rate))
return wait
`)

// Drain the bucket so every caller for this account waits out the vendor's penalty, not just the one that got it.
var pause = redis.NewScript(`
local clock = redis.call('TIME')
local now = clock[1] * 1000 + math.floor(clock[2] / 1000)
local rate, burst, ms = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
redis.call('HSET', KEYS[1], 'tokens', -rate * ms / 1000, 'at', now)
redis.call('PEXPIRE', KEYS[1], ms + math.ceil(burst * 1000 / rate))
return 0
`)

type limiter struct {
	redis *redis.Client
	kind  string
}

func (l limiter) key(account string) string {
	return fmt.Sprintf("orgbrain:syncd:bucket:%s:%x", l.kind, sha256.Sum256([]byte(account)))
}

// Pause makes every request for the account wait at least d.
func (l limiter) Pause(ctx context.Context, account string, d time.Duration) error {
	limits := policies[l.kind]
	return pause.Run(ctx, l.redis, []string{l.key(account)}, limits.rate, limits.burst, d.Milliseconds()).Err()
}

func (l limiter) Wait(ctx context.Context, account string) error {
	return l.WaitN(ctx, account, 1)
}

// WaitN blocks until cost quota units are available. cost must not exceed the policy burst.
func (l limiter) WaitN(ctx context.Context, account string, cost int) error {
	limits := policies[l.kind]
	key := l.key(account)
	for {
		wait, err := bucket.Run(ctx, l.redis, []string{key}, limits.rate, limits.burst, cost).Int64()
		if err != nil || wait == 0 {
			return err
		}
		started := time.Now()
		select {
		case <-ctx.Done():
		case <-time.After(time.Duration(wait) * time.Millisecond):
		}
		waitSeconds.WithLabelValues(l.kind).Add(time.Since(started).Seconds())
		if ctx.Err() != nil {
			return ctx.Err()
		}
	}
}

const stream = "orgbrain:ingest"
const group = "workers"

func ingestLag(ctx context.Context, client *redis.Client) (int64, error) {
	pending, err := client.XPending(ctx, stream, group).Result()
	if redis.HasErrorPrefix(err, "NOGROUP") {
		// The worker creates the group at 0, so all existing entries are unread.
		return client.XLen(ctx, stream).Result()
	}
	if err != nil {
		return 0, err
	}
	groups, err := client.XInfoGroups(ctx, stream).Result()
	if err != nil {
		return 0, err
	}
	for _, g := range groups {
		if g.Name != group {
			continue
		}
		if g.Lag >= 0 && (g.EntriesRead > 0 || g.LastDeliveredID == "0-0") {
			return pending.Count + g.Lag, nil
		}
		// Some streams lack a logical read count. Count strictly after the
		// delivery watermark in bounded batches, excluding acknowledged history.
		total := pending.Count
		start := g.LastDeliveredID
		for {
			entries, err := client.XRangeN(ctx, stream, "("+start, "+", 32).Result()
			if err != nil {
				return 0, err
			}
			total += int64(len(entries))
			if len(entries) < 32 {
				return total, nil
			}
			start = entries[len(entries)-1].ID
		}
	}
	return client.XLen(ctx, stream).Result()
}

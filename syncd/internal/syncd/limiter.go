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

var policies = map[string]policy{
	"gmail":        {rate: 20, burst: 20},
	"google_drive": {rate: 10, burst: 10},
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
local rate, burst = tonumber(ARGV[1]), tonumber(ARGV[2])
local state = redis.call('HMGET', KEYS[1], 'tokens', 'at')
local tokens = tonumber(state[1]) or burst
local at = tonumber(state[2]) or now
tokens = math.min(burst, tokens + math.max(0, now - at) * rate / 1000)
local wait = 0
if tokens >= 1 then
    tokens = tokens - 1
else
    wait = math.ceil((1 - tokens) * 1000 / rate)
end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'at', math.max(now, at))
redis.call('PEXPIRE', KEYS[1], math.ceil(burst * 1000 / rate))
return wait
`)

type limiter struct {
	redis *redis.Client
	kind  string
}

func (l limiter) Wait(ctx context.Context, account string) error {
	limits := policies[l.kind]
	key := fmt.Sprintf("orgbrain:syncd:bucket:%s:%x", l.kind, sha256.Sum256([]byte(account)))
	for {
		wait, err := bucket.Run(ctx, l.redis, []string{key}, limits.rate, limits.burst).Int64()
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

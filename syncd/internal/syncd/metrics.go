package syncd

import (
	"context"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
	"go.opentelemetry.io/otel"
)

var (
	tracer    = otel.Tracer("orgbrain/syncd")
	documents = promauto.NewCounterVec(prometheus.CounterOpts{
		Name: "syncd_documents_total", Help: "Committed document operations or unchanged skips.",
	}, []string{"kind", "operation"})
	runs = promauto.NewCounterVec(prometheus.CounterOpts{
		Name: "syncd_lane_runs_total", Help: "Pages attempted.",
	}, []string{"kind", "lane"})
	failures = promauto.NewCounterVec(prometheus.CounterOpts{
		Name: "syncd_lane_failures_total", Help: "Pages that failed to commit.",
	}, []string{"kind", "lane"})
	throttled = promauto.NewCounterVec(prometheus.CounterOpts{
		Name: "syncd_429_total", Help: "Vendor rate limit responses.",
	}, []string{"kind"})
	waitSeconds = promauto.NewCounterVec(prometheus.CounterOpts{
		Name: "syncd_rate_limit_wait_seconds_total", Help: "Time waiting for request tokens.",
	}, []string{"kind"})
	takeovers = promauto.NewCounter(prometheus.CounterOpts{
		Name: "syncd_lease_takeovers_total", Help: "Expired leases reclaimed.",
	})
	lagGauge = promauto.NewGauge(prometheus.GaugeOpts{
		Name: "syncd_ingest_lag", Help: "Pending and unread ingest entries.",
	})
	connectionLag = prometheus.NewDesc("syncd_connection_lag_seconds",
		"Seconds since the last successful incremental poll or initial connection.",
		[]string{"kind", "connection_id"}, nil)
)

// Read on scrape so lag keeps increasing through outages and disconnected
// accounts disappear without having to maintain a second registry of IDs.
type lagCollector struct{ db *pgxpool.Pool }

func (lagCollector) Describe(out chan<- *prometheus.Desc) { out <- connectionLag }

func (c lagCollector) Collect(out chan<- prometheus.Metric) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	rows, err := c.db.Query(ctx, `
        SELECT c.kind, c.id, extract(epoch FROM now()-coalesce(s.last_ok_at, c.created_at))::float8
        FROM connections c JOIN sync_state s ON s.connection_id=c.id WHERE s.lane='incremental'`)
	if err != nil {
		slog.Warn("connection lag unavailable")
		return
	}
	defer rows.Close()
	for rows.Next() {
		var kind, id string
		var seconds float64
		if err := rows.Scan(&kind, &id, &seconds); err != nil {
			slog.Warn("could not read connection lag")
			return
		}
		out <- prometheus.MustNewConstMetric(connectionLag, prometheus.GaugeValue, seconds, kind, id)
	}
	if rows.Err() != nil {
		slog.Warn("incomplete connection lag metrics")
	}
}

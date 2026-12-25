package syncd

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/redis/go-redis/v9"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	"go.opentelemetry.io/otel/sdk/resource"
	"go.opentelemetry.io/otel/sdk/trace"
)

func envInt(name string, fallback, minimum int) (int, error) {
	value := os.Getenv(name)
	if value == "" {
		return fallback, nil
	}
	n, err := strconv.Atoi(value)
	if err != nil || n < minimum {
		return 0, fmt.Errorf("invalid %s", name)
	}
	return n, nil
}

func databaseURL(url string) string {
	return strings.Replace(url, "postgresql+asyncpg://", "postgresql://", 1)
}

func Run(ctx context.Context) error {
	secret, err := credentialCipher(os.Getenv("ORGBRAIN_SECRET_KEY"))
	if err != nil {
		return err
	}
	token := os.Getenv("SYNCD_INTERNAL_TOKEN")
	if strings.TrimSpace(token) == "" {
		return errors.New("SYNCD_INTERNAL_TOKEN is required")
	}
	workers, err := envInt("SYNCD_WORKERS", 4, 1)
	if err != nil {
		return err
	}
	maxLag, err := envInt("SYNCD_MAX_INGEST_LAG", 5000, 0)
	if err != nil {
		return err
	}

	db, err := pgxpool.New(ctx, databaseURL(os.Getenv("ORGBRAIN_DATABASE_URL")))
	if err != nil {
		return errors.New("invalid ORGBRAIN_DATABASE_URL")
	}
	defer db.Close()
	lag := lagCollector{db: db}
	if err := prometheus.Register(lag); err != nil {
		return err
	}
	defer prometheus.Unregister(lag)
	options, err := redis.ParseURL(os.Getenv("ORGBRAIN_REDIS_URL"))
	if err != nil {
		return errors.New("invalid ORGBRAIN_REDIS_URL")
	}
	client := redis.NewClient(options)
	defer client.Close()

	if os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT") != "" {
		exporter, err := otlptracehttp.New(ctx)
		if err != nil {
			return errors.New("could not configure OTLP tracing")
		}
		provider := trace.NewTracerProvider(trace.WithBatcher(exporter),
			trace.WithResource(resource.NewSchemaless(attribute.String("service.name", "syncd"))))
		otel.SetTracerProvider(provider)
		defer func() {
			timeout, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			provider.Shutdown(timeout)
		}()
	}

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	publicURL := strings.TrimRight(os.Getenv("ORGBRAIN_PUBLIC_URL"), "/")
	if publicURL == "" {
		publicURL = "http://localhost:3000"
	}
	e := engine{db: db, redis: client, cipher: secret, connectors: make(map[string]Connector),
		maxLag: int64(maxLag), publicURL: publicURL, shutdown: ctx.Done()}
	e.connectors["slack"] = slackConnector{baseURL: "https://slack.com/api/", limiter: limiter{redis: client, kind: "slack"}}
	github := githubConnector{baseURL: "https://api.github.com", loginURL: "https://github.com/login",
		limiter: limiter{redis: client, kind: "github"}}
	e.connectors["github"] = github
	github.pat = true
	e.connectors["github_pat"] = github
	e.connectors["atlassian"] = atlassianConnector{limiter: limiter{redis: client, kind: "atlassian"}}
	e.connectors["linear"] = linearConnector{baseURL: "https://api.linear.app/graphql", limiter: limiter{redis: client, kind: "linear"}}
	e.connectors["notion"] = notionConnector{baseURL: "https://api.notion.com", limiter: limiter{redis: client, kind: "notion"}}
	days, err := envInt("SYNCD_GMAIL_BACKFILL_DAYS", 365, 1)
	if err != nil {
		return err
	}
	e.connectors["gmail"] = googleConnector{baseURL: "https://gmail.googleapis.com/gmail/v1/users/me/",
		limiter: limiter{redis: client, kind: "gmail"}, days: days}
	e.connectors["google_drive"] = googleConnector{baseURL: "https://www.googleapis.com/drive/v3/",
		limiter: limiter{redis: client, kind: "google_drive"}}
	if os.Getenv("SYNCD_ENABLE_FAKE") == "1" {
		vendor := e.registerFakes()
		defer vendor.Close()
	}
	server := http.Server{Addr: ":8770", Handler: e.handler(token), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second}
	var group sync.WaitGroup
	for range workers {
		group.Go(func() { e.worker(ctx) })
	}
	stopped := make(chan error, 1)
	go func() { stopped <- server.ListenAndServe() }()
	slog.Info("syncd starting", "address", server.Addr, "workers", workers)
	select {
	case err = <-stopped:
		cancel()
	case <-ctx.Done():
		timeout, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		err = server.Shutdown(timeout)
	}
	group.Wait()
	e.pollers.Wait()
	return err
}

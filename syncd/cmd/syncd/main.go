package main

import (
	"context"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/abhilash2429/orgbrain/syncd/internal/syncd"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := syncd.Run(ctx); err != nil {
		slog.Error("syncd stopped", "error", err)
		os.Exit(1)
	}
}

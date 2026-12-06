// Package db holds the Postgres pool shared by Collie's Go route handlers.
package db

import (
	"context"
	"os"
	"sync"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const defaultDatabaseURL = "postgres://postgres:postgres@localhost:5432/collie"

var (
	once    sync.Once
	pool    *pgxpool.Pool
	poolErr error
)

// Pool returns the process-wide pool, created on first use so a missing or
// bad DATABASE_URL fails requests instead of Go server startup.
func Pool() (*pgxpool.Pool, error) {
	once.Do(func() {
		url := os.Getenv("DATABASE_URL")
		if url == "" {
			url = defaultDatabaseURL
		}
		config, err := pgxpool.ParseConfig(url)
		if err != nil {
			poolErr = err
			return
		}
		// Unnamed statements, matching postgres.js `prepare: false`, so
		// transaction-mode poolers such as PgBouncer keep working.
		config.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeExec
		pool, poolErr = pgxpool.NewWithConfig(context.Background(), config)
	})
	return pool, poolErr
}

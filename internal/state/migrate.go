package state

import (
	"context"
	"database/sql"
	"fmt"
)

// Forward-only. Never edit an applied migration; append a new one.
var migrations = []string{
	`CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);`,
	`CREATE TABLE IF NOT EXISTS note_identity (
		path       TEXT PRIMARY KEY,
		uid        TEXT NOT NULL,
		first_seen INTEGER NOT NULL,
		last_seen  INTEGER NOT NULL
	);
	CREATE UNIQUE INDEX IF NOT EXISTS note_identity_uid ON note_identity(uid);`,
	`CREATE TABLE IF NOT EXISTS resources (
		blob_sha    TEXT PRIMARY KEY,
		blob_key    TEXT NOT NULL,
		size        INTEGER NOT NULL,
		mime        TEXT NOT NULL,
		verified_at INTEGER NOT NULL
	);`,
	`CREATE TABLE IF NOT EXISTS locks (
		path        TEXT PRIMARY KEY,
		holder      TEXT NOT NULL,
		acquired_at INTEGER NOT NULL,
		expires_at  INTEGER NOT NULL
	);`,
	`CREATE TABLE IF NOT EXISTS upload_journal (
		id          TEXT PRIMARY KEY,
		filename    TEXT NOT NULL,
		size        INTEGER NOT NULL,
		mime        TEXT NOT NULL,
		sha         TEXT,
		state       TEXT NOT NULL,
		created_at  INTEGER NOT NULL,
		updated_at  INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS upload_journal_state ON upload_journal(state);`,
	// Content locks are advisory access control (a UI gate), not secrecy:
	// the file stays plaintext on disk, in git and in backups. A row here
	// marks a path ("" = whole notebook, "dir/" = folder, "a/b.md" = note)
	// as locked; the lock protects the path and every descendant. Sessions
	// record that a password for a path was entered in this browser.
	`CREATE TABLE IF NOT EXISTS locks_config (
		path       TEXT PRIMARY KEY,
		kind       TEXT NOT NULL,
		hash       TEXT NOT NULL,
		salt       TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);`,
	`CREATE TABLE IF NOT EXISTS lock_sessions (
		token      TEXT PRIMARY KEY,
		path       TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS lock_sessions_path ON lock_sessions(path);`,
	// One row once the full identity backfill ran against this database.
	// It lives here, not in index.db, so a recreated state.db loses it
	// together with the identity map it describes (an empty map alone
	// cannot tell "recreated" from "no note has an id").
	`CREATE TABLE IF NOT EXISTS identity_pass (
		id      INTEGER PRIMARY KEY CHECK (id = 1),
		done_at INTEGER NOT NULL
	);`,
	// First results of requests that carried an Idempotency-Key (#159,
	// ADR 0009): a replayed key returns the stored answer instead of
	// applying the request twice. Bounded by a retention (pruned on write).
	`CREATE TABLE IF NOT EXISTS idempotency (
		key          TEXT PRIMARY KEY,
		fingerprint  TEXT NOT NULL,
		status       INTEGER NOT NULL,
		content_type TEXT NOT NULL,
		etag         TEXT NOT NULL,
		body         BLOB NOT NULL,
		created_at   INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS idempotency_created ON idempotency(created_at);`,
}

func Migrate(ctx context.Context, db *sql.DB) error {
	if _, err := db.ExecContext(ctx, migrations[0]); err != nil {
		return fmt.Errorf("bootstrap: %w", err)
	}
	var current int
	if err := db.QueryRowContext(ctx,
		`SELECT COALESCE(MAX(version), 0) FROM schema_version`).Scan(&current); err != nil {
		return fmt.Errorf("read version: %w", err)
	}
	for i := current; i < len(migrations); i++ {
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, migrations[i]); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("migration %d: %w", i+1, err)
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO schema_version(version) VALUES (?)`, i+1); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("record %d: %w", i+1, err)
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

package state

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// IdemResult is the first answer given to a request that carried an
// Idempotency-Key (#159). It holds the response, never the request: no
// note path or content is stored here, only a fingerprint of the request
// so a key reused for a different request is detected.
type IdemResult struct {
	Fingerprint string
	Status      int
	ContentType string
	ETag        string
	Body        []byte
}

// IdemGet returns the stored result for key when it is younger than
// retention. An older row counts as absent: after expiry a replay is a
// normal request.
func (db *DB) IdemGet(ctx context.Context, key string, retention time.Duration) (IdemResult, bool, error) {
	var r IdemResult
	err := db.QueryRowContext(ctx,
		`SELECT fingerprint, status, content_type, etag, body FROM idempotency
		 WHERE key = ? AND created_at >= ?`,
		key, time.Now().Add(-retention).Unix()).
		Scan(&r.Fingerprint, &r.Status, &r.ContentType, &r.ETag, &r.Body)
	if errors.Is(err, sql.ErrNoRows) {
		return IdemResult{}, false, nil
	}
	if err != nil {
		return IdemResult{}, false, fmt.Errorf("idempotency get: %w", err)
	}
	return r, true, nil
}

// IdemPut records the first result for key. A key that is already stored
// keeps its first result: a later write never replaces it.
func (db *DB) IdemPut(ctx context.Context, key string, r IdemResult) error {
	if r.Body == nil {
		r.Body = []byte{} // the column is NOT NULL
	}
	_, err := db.ExecContext(ctx,
		`INSERT INTO idempotency(key, fingerprint, status, content_type, etag, body, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING`,
		key, r.Fingerprint, r.Status, r.ContentType, r.ETag, r.Body, time.Now().Unix())
	if err != nil {
		return fmt.Errorf("idempotency put: %w", err)
	}
	return nil
}

// IdemPrune removes rows older than retention and returns how many.
func (db *DB) IdemPrune(ctx context.Context, retention time.Duration) (int64, error) {
	res, err := db.ExecContext(ctx, `DELETE FROM idempotency WHERE created_at < ?`,
		time.Now().Add(-retention).Unix())
	if err != nil {
		return 0, fmt.Errorf("idempotency prune: %w", err)
	}
	return res.RowsAffected()
}

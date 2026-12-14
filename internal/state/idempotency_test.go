package state

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

func openIdem(t *testing.T) *DB {
	t.Helper()
	db, _, err := Open(context.Background(), filepath.Join(t.TempDir(), "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func TestIdempotency_storeAndReplay(t *testing.T) {
	ctx := context.Background()
	db := openIdem(t)
	if _, ok, err := db.IdemGet(ctx, "k1", time.Hour); ok || err != nil {
		t.Fatalf("empty: ok=%v err=%v", ok, err)
	}
	want := IdemResult{Fingerprint: "fp", Status: 201, ContentType: "application/json", ETag: `"e"`, Body: []byte(`{"sha":"x"}`)}
	if err := db.IdemPut(ctx, "k1", want); err != nil {
		t.Fatal(err)
	}
	got, ok, err := db.IdemGet(ctx, "k1", time.Hour)
	if err != nil || !ok || got.Fingerprint != "fp" || got.Status != 201 || got.ETag != `"e"` || string(got.Body) != `{"sha":"x"}` || got.ContentType != "application/json" {
		t.Fatalf("got %+v ok=%v err=%v", got, ok, err)
	}
}

func TestIdempotency_firstResultWins(t *testing.T) {
	ctx := context.Background()
	db := openIdem(t)
	_ = db.IdemPut(ctx, "k", IdemResult{Fingerprint: "a", Status: 200, Body: []byte("first")})
	_ = db.IdemPut(ctx, "k", IdemResult{Fingerprint: "a", Status: 500, Body: []byte("second")})
	got, _, _ := db.IdemGet(ctx, "k", time.Hour)
	if got.Status != 200 || string(got.Body) != "first" {
		t.Fatalf("a repeat overwrote the stored result: %+v", got)
	}
}

func TestIdempotency_expiredRowsAreAbsentAndPruned(t *testing.T) {
	ctx := context.Background()
	db := openIdem(t)
	_ = db.IdemPut(ctx, "old", IdemResult{Fingerprint: "a", Status: 200})
	if _, err := db.ExecContext(ctx, `UPDATE idempotency SET created_at = created_at - 100000 WHERE key = 'old'`); err != nil {
		t.Fatal(err)
	}
	_ = db.IdemPut(ctx, "new", IdemResult{Fingerprint: "a", Status: 200})
	if _, ok, _ := db.IdemGet(ctx, "old", time.Hour); ok {
		t.Fatal("an expired key was replayed")
	}
	n, err := db.IdemPrune(ctx, time.Hour)
	if err != nil || n != 1 {
		t.Fatalf("pruned %d, %v", n, err)
	}
	if _, ok, _ := db.IdemGet(ctx, "new", time.Hour); !ok {
		t.Fatal("a fresh key was pruned")
	}
	// After expiry the same key can be stored again as a normal request.
	if err := db.IdemPut(ctx, "old", IdemResult{Fingerprint: "b", Status: 204}); err != nil {
		t.Fatal(err)
	}
	if got, ok, _ := db.IdemGet(ctx, "old", time.Hour); !ok || got.Status != 204 {
		t.Fatalf("%+v %v", got, ok)
	}
}

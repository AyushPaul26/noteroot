package httpapi

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"testing"

	"noteroot/internal/config"
	"noteroot/internal/crypt"
	"noteroot/internal/notebooks"
	"noteroot/internal/state"
	"noteroot/internal/vault"
)

func TestIdempotency_encryptedNotebookKeepsNothing(t *testing.T) {
	reg := notesFixture(t, map[string]string{"index.md": "# Test"})
	np, err := crypt.NewParams()
	if err != nil {
		t.Fatal(err)
	}
	key, params, err := crypt.Setup([]byte("correct horse battery"), np)
	if err != nil {
		t.Fatal(err)
	}
	key.Zero()
	nb, err := reg.SetEncryption("work", notebooks.NewEncryption(params))
	if err != nil || !nb.Manifest.Encrypted() {
		t.Fatalf("encrypt: %v", err)
	}
	if err := reg.Unlock("work", []byte("correct horse battery")); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, root := range nb.Layout.CryptRoots() {
			crypt.Keys.Disable(root)
		}
	})
	srv := newTestServer(t, config.AuthNone, reg)
	rr := idemReq(t, srv, http.MethodPut, "/n/work/note?path=secret-name.md", "# x", map[string]string{"Idempotency-Key": "enc-1"})
	if rr.Header().Get("Idempotent-Replayed") != "" {
		t.Fatalf("replayed: %d", rr.Code)
	}
	if rr.Code >= 300 {
		t.Fatalf("write: %d %s", rr.Code, rr.Body)
	}
	db, _, err := state.OpenFor(context.Background(), nb.Layout.StateDB(), nb.Layout.Vault())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM idempotency`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("rows = %d, err %v", n, err)
	}
}

func TestIdempotency_oversizeBodyIs413(t *testing.T) {
	srv := idemServer(t)
	rr := idemReq(t, srv, http.MethodPut, "/n/work/note?path=big.md", strings.Repeat("x", vault.MaxReadBytes+10),
		map[string]string{"Idempotency-Key": "big-1"})
	if rr.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status %d", rr.Code)
	}
}

func TestIdempotency_expiredKeyCanBeReusedAndStoresItsNewResult(t *testing.T) {
	srv := idemServer(t)
	nb, _ := srv.reg.Get("work")
	h := map[string]string{"Idempotency-Key": "reuse-1", "If-None-Match": "*"}
	if rr := idemReq(t, srv, http.MethodPut, "/n/work/note?path=r.md", "# one", h); rr.Code != http.StatusCreated {
		t.Fatalf("first: %d", rr.Code)
	}
	db, _, _ := state.Open(context.Background(), nb.Layout.StateDB())
	if _, err := db.Exec(`UPDATE idempotency SET created_at = created_at - ?`, int64(idemRetention.Seconds())+10); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()
	// Expired: a normal request again (the note exists, so 412).
	if rr := idemReq(t, srv, http.MethodPut, "/n/work/note?path=r.md", "# one", h); rr.Code != http.StatusPreconditionFailed {
		t.Fatalf("after expiry: %d", rr.Code)
	}
	h2 := map[string]string{"Idempotency-Key": "reuse-1"}
	if rr := idemReq(t, srv, http.MethodPut, "/n/work/note?path=r2.md", "# two", h2); rr.Code >= 300 {
		t.Fatalf("reuse: %d %s", rr.Code, rr.Body)
	}
	if rr := idemReq(t, srv, http.MethodPut, "/n/work/note?path=r2.md", "# two", h2); rr.Header().Get("Idempotent-Replayed") != "true" {
		t.Fatalf("the reused key's result was not stored: %d", rr.Code)
	}
}

func TestIdempotency_simultaneousSameKeyAppliesOnce(t *testing.T) {
	srv := idemServer(t)
	var wg sync.WaitGroup
	var mu sync.Mutex
	codes := map[int]int{}
	replays := 0
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rr := idemReq(t, srv, http.MethodPut, "/n/work/note?path=c.md", "# c", map[string]string{"Idempotency-Key": "conc-1", "If-None-Match": "*"})
			mu.Lock()
			codes[rr.Code]++
			if rr.Header().Get("Idempotent-Replayed") == "true" {
				replays++
			}
			mu.Unlock()
		}()
	}
	wg.Wait()
	if codes[http.StatusCreated] != 8 || replays != 7 {
		t.Fatalf("codes %v replays %d", codes, replays)
	}
}

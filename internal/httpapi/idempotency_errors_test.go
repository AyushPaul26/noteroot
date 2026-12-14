package httpapi

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"noteroot/internal/config"
)

// A state.db that cannot be opened must refuse a keyed write (503) rather
// than apply something that could not be de-duplicated.
func TestIdempotency_unopenableStoreRefusesTheWrite(t *testing.T) {
	srv := newTestServer(t, config.AuthNone, notesFixture(t, map[string]string{"index.md": "# Test"}))
	nb, _ := srv.reg.Get("work")
	if os.Geteuid() == 0 {
		t.Skip("directory permissions do not bind root")
	}
	// Open quarantines and rebuilds a corrupt file, so make creating it fail.
	dir := filepath.Dir(nb.Layout.StateDB())
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o755) })
	rr := idemReq(t, srv, http.MethodPut, "/n/work/note?path=a.md", "# x", map[string]string{"Idempotency-Key": "down-1"})
	if rr.Code != http.StatusServiceUnavailable {
		t.Fatalf("status %d %s", rr.Code, rr.Body)
	}
	if _, err := os.Stat(nb.Layout.Vault() + "/a.md"); err == nil {
		t.Fatal("the write was applied without a way to de-duplicate it")
	}
}

func TestIdempotency_recorderKeepsSmallAnswersAndFlagsLargeOnes(t *testing.T) {
	rec := &idemRecorder{ResponseWriter: httptest.NewRecorder()}
	_, _ = rec.Write([]byte("ok"))
	if rec.status != http.StatusOK || rec.buf.String() != "ok" || rec.over {
		t.Fatalf("small: status %d buf %q over %v", rec.status, rec.buf.String(), rec.over)
	}
	big := &idemRecorder{ResponseWriter: httptest.NewRecorder()}
	big.WriteHeader(http.StatusCreated)
	_, _ = big.Write([]byte(strings.Repeat("x", idemMaxStoreBody+1)))
	if big.status != http.StatusCreated || !big.over || big.buf.Len() != 0 {
		t.Fatalf("large: status %d over %v len %d", big.status, big.over, big.buf.Len())
	}
}

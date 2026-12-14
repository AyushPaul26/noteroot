package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"noteroot/internal/config"
)

func idemReq(t *testing.T, srv *Server, method, target, body string, hdr map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	return httpDo(t, srv, method, target, body, hdr)
}

func idemServer(t *testing.T) *Server {
	t.Helper()
	return newTestServer(t, config.AuthNone, notesFixture(t, map[string]string{"index.md": "# Test"}))
}

func TestIdempotency_replayedPutIsAppliedOnce(t *testing.T) {
	srv := idemServer(t)
	h := map[string]string{"Idempotency-Key": "op-1"}
	first := idemReq(t, srv, http.MethodPut, "/n/work/note?path=a.md", "# one", h)
	if first.Code != http.StatusCreated {
		t.Fatalf("first: %d %s", first.Code, first.Body)
	}
	// A replay of a create would be 412 if it were applied again.
	again := idemReq(t, srv, http.MethodPut, "/n/work/note?path=a.md", "# one", h)
	if again.Code != http.StatusCreated || again.Body.String() != first.Body.String() {
		t.Fatalf("replay: %d %s (want %d %s)", again.Code, again.Body, first.Code, first.Body)
	}
	if again.Header().Get("Idempotent-Replayed") != "true" || first.Header().Get("Idempotent-Replayed") != "" {
		t.Fatalf("replay header: first=%q again=%q", first.Header().Get("Idempotent-Replayed"), again.Header().Get("Idempotent-Replayed"))
	}
}

func TestIdempotency_sameKeyOtherRequestIsRefused(t *testing.T) {
	srv := idemServer(t)
	h := map[string]string{"Idempotency-Key": "op-2"}
	idemReq(t, srv, http.MethodPut, "/n/work/note?path=a.md", "# one", h)
	rr := idemReq(t, srv, http.MethodPut, "/n/work/note?path=b.md", "# two", h)
	if rr.Code != http.StatusUnprocessableEntity {
		t.Fatalf("reused key: %d %s", rr.Code, rr.Body)
	}
	if rr2 := idemReq(t, srv, http.MethodGet, "/n/work/note?path=b.md", "", nil); rr2.Code != http.StatusNotFound {
		t.Fatalf("b.md must not exist: %d", rr2.Code)
	}
}

func TestIdempotency_otherKeyOnExistingCreateIs412(t *testing.T) {
	srv := idemServer(t)
	create := func(key string) int {
		return idemReq(t, srv, http.MethodPut, "/n/work/note?path=a.md", "# one",
			map[string]string{"Idempotency-Key": key, "If-None-Match": "*"}).Code
	}
	if c := create("k-a"); c != http.StatusCreated {
		t.Fatalf("first create: %d", c)
	}
	if c := create("k-b"); c != http.StatusPreconditionFailed {
		t.Fatalf("second create with a new key: %d, want 412", c)
	}
}

func TestIdempotency_replayedDeleteReturnsTheFirstAnswer(t *testing.T) {
	srv := idemServer(t)
	get := idemReq(t, srv, http.MethodGet, "/n/work/note?path=index.md", "", nil)
	etag := get.Header().Get("ETag")
	if etag == "" {
		t.Fatalf("no etag: %d", get.Code)
	}
	h := map[string]string{"Idempotency-Key": "del-1", "If-Match": etag}
	first := idemReq(t, srv, http.MethodDelete, "/n/work/note?path=index.md", "", h)
	if first.Code >= 300 {
		t.Fatalf("delete: %d %s", first.Code, first.Body)
	}
	again := idemReq(t, srv, http.MethodDelete, "/n/work/note?path=index.md", "", h)
	if again.Code != first.Code || again.Body.String() != first.Body.String() {
		t.Fatalf("replay: %d %s, want %d %s", again.Code, again.Body, first.Code, first.Body)
	}
}

func TestIdempotency_noHeaderIsUnchanged(t *testing.T) {
	srv := idemServer(t)
	for i, want := range []int{http.StatusCreated, http.StatusOK} {
		rr := idemReq(t, srv, http.MethodPut, "/n/work/note?path=a.md", "# one", nil)
		if rr.Code != want {
			t.Fatalf("put %d: %d, want %d", i, rr.Code, want)
		}
	}
}

func TestIdempotency_failuresAreNotStored(t *testing.T) {
	srv := idemServer(t)
	h := map[string]string{"Idempotency-Key": "op-fail"}
	// Missing path: 400, must not be pinned to the key.
	if rr := idemReq(t, srv, http.MethodPut, "/n/work/note", "# x", h); rr.Code != http.StatusBadRequest {
		t.Fatalf("bad: %d", rr.Code)
	}
	if rr := idemReq(t, srv, http.MethodPut, "/n/work/note", "# x", h); rr.Code != http.StatusBadRequest || rr.Header().Get("Idempotent-Replayed") != "" {
		t.Fatalf("second bad: %d replayed=%q", rr.Code, rr.Header().Get("Idempotent-Replayed"))
	}
}

func TestIdempotency_badKeyIs400(t *testing.T) {
	srv := idemServer(t)
	for _, k := range []string{strings.Repeat("a", 129), "has space", "a/b"} {
		rr := idemReq(t, srv, http.MethodPut, "/n/work/note?path=a.md", "# x", map[string]string{"Idempotency-Key": k})
		if rr.Code != http.StatusBadRequest {
			t.Errorf("key %q: %d", k, rr.Code)
		}
	}
}

func TestIdempotency_csrfStillRunsFirst(t *testing.T) {
	srv := idemServer(t)
	rr := idemReq(t, srv, http.MethodPut, "/n/work/note?path=a.md", "# x",
		map[string]string{"Idempotency-Key": "op-csrf", "Origin": "https://evil.example.org"})
	if rr.Code != http.StatusForbidden {
		t.Fatalf("cross origin with a key: %d, want 403", rr.Code)
	}
}

func TestIdempotency_folderCreateReplay(t *testing.T) {
	srv := idemServer(t)
	h := map[string]string{"Idempotency-Key": "mk-1", "Content-Type": "application/json"}
	first := idemReq(t, srv, http.MethodPost, "/n/work/folder", `{"path":"dir"}`, h)
	again := idemReq(t, srv, http.MethodPost, "/n/work/folder", `{"path":"dir"}`, h)
	if first.Code != http.StatusCreated || again.Code != http.StatusCreated {
		t.Fatalf("%d then %d (a re-applied create is 409)", first.Code, again.Code)
	}
}

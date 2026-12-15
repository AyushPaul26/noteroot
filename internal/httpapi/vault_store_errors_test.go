package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"noteroot/internal/config"
	"noteroot/internal/objstore"
)

func TestVaultError_objectStoreFailuresAreTypedAndQuiet(t *testing.T) {
	for _, tc := range []struct {
		name   string
		err    error
		status int
		text   string
	}{
		{"unavailable", objstore.ErrUnavailable, http.StatusServiceUnavailable, "storage unavailable"},
		{"timeout", objstore.ErrTimeout, http.StatusGatewayTimeout, "storage timed out"},
		{"denied", objstore.ErrAccessDenied, http.StatusBadGateway, "storage access denied"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := newTestServer(t, config.AuthNone, nil)
			buf := captureServerLog(srv)
			wrapped := fmt.Errorf("vault: durable put of %q: %w", "private/note.md", tc.err)

			rec := httptest.NewRecorder()
			h := RequestID(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				srv.vaultError(w, r, wrapped)
			}))
			h.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/n/work/note?path=private/note.md", nil))

			if rec.Code != tc.status {
				t.Fatalf("status = %d, want %d", rec.Code, tc.status)
			}
			if got := strings.TrimSpace(rec.Body.String()); got != fmt.Sprintf(`{"error":%q}`, tc.text) {
				t.Errorf("body = %s", got)
			}
			assertNoLeak(t, "response", rec.Body.String(), "private/note.md", "vault:", "http", "amz")
			line := lastLine(buf)
			// a write the store did not take is an ERROR (#231); a read stays WARN
			if line["level"] != "ERROR" || line["msg"] != "vault operation failed" {
				t.Errorf("log line = %v", line)
			}
			if line["request_id"] != rec.Header().Get("X-Request-Id") || line["request_id"] == "" {
				t.Errorf("request_id = %v, header = %q", line["request_id"], rec.Header().Get("X-Request-Id"))
			}
		})
	}
}

func TestVaultError_storeIdentityRefusalsAre423WithStableCodes(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		code string
	}{
		{"mismatch", objstore.ErrStoreMismatch, "store_mismatch"},
		{"missing", objstore.ErrMarkerMissing, "marker_missing"},
		{"corrupt", objstore.ErrMarkerCorrupt, "marker_corrupt"},
		{"unsupported", objstore.ErrMarkerUnsupported, "marker_unsupported"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := newTestServer(t, config.AuthNone, nil)
			buf := captureServerLog(srv)
			wrapped := fmt.Errorf("bucket %q endpoint %q: %w", "private-bucket", "https://s3.internal", tc.err)
			rec := httptest.NewRecorder()
			RequestID(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				srv.vaultError(w, r, wrapped)
			})).ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/n/work/note?path=a.md", nil))

			if rec.Code != http.StatusLocked {
				t.Fatalf("status = %d, want 423", rec.Code)
			}
			var body map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body["change"] != "/api/v1/storage/change" || len(body["options"].([]any)) != 3 {
				t.Errorf("no choices in the refusal: %v", body)
			}
			if body["code"] != tc.code || body["error"] == "" {
				t.Errorf("body = %v", body)
			}
			assertNoLeak(t, "response", rec.Body.String(), "private-bucket", "s3.internal", "objstore:")
			line := lastLine(buf)
			if line["level"] != "WARN" || line["msg"] != "storage refused" || line["code"] != tc.code ||
				line["request_id"] != rec.Header().Get("X-Request-Id") || line["request_id"] == "" {
				t.Errorf("log line = %v", line)
			}
			assertNoLeak(t, "log", string(lockedBytes(buf)), "private-bucket", "s3.internal")
		})
	}
}

func TestStatusFor_objectStoreErrorsSurviveWrapping(t *testing.T) {
	err := fmt.Errorf("a: %w", fmt.Errorf("b: %w", objstore.ErrTimeout))
	if got := statusFor(err); got != http.StatusGatewayTimeout {
		t.Fatalf("status = %d", got)
	}
	if got := statusFor(errors.New("other")); got != http.StatusBadRequest {
		t.Fatalf("unrelated errors keep 400, got %d", got)
	}
}

func TestVaultError_aFailedStoreReadStaysAWarning(t *testing.T) {
	srv := newTestServer(t, config.AuthNone, nil)
	buf := captureServerLog(srv)
	rec := httptest.NewRecorder()
	srv.vaultError(rec, httptest.NewRequest(http.MethodGet, "/n/work/note?path=a.md", nil), objstore.ErrUnavailable)
	if line := lastLine(buf); line["level"] != "WARN" {
		t.Errorf("log line = %v", line)
	}
}

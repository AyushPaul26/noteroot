package httpapi

import (
	"net/http"
	"os"
	"strings"
	"testing"
)

// The candidate is dialled with the server's S3 credentials, so an endpoint
// nobody configured must be refused before any request leaves.
func TestStorageChange_anEndpointNobodyConfiguredIsRefused(t *testing.T) {
	e := newChangeEnv(t)
	e.srv.cfg.S3ChangeEndpoints = nil
	for _, path := range []string{"/api/v1/storage/change", "/api/v1/storage/change/confirm"} {
		code, resp := e.post(t, path, `{"endpoint":"http://169.254.169.254","bucket":"b","region":"r","choice":"start_fresh"}`)
		if code != http.StatusForbidden || resp["code"] != "endpoint_not_allowed" {
			t.Fatalf("%s: %d %v", path, code, resp)
		}
	}
	// The configured endpoint with another bucket stays allowed without a list.
	code, _ := e.post(t, "/api/v1/storage/change", `{"endpoint":"`+e.old.URL+`/","bucket":"other","region":"us-east-1","pathStyle":true}`)
	if code == http.StatusForbidden {
		t.Fatal("the configured endpoint was refused")
	}
}

func TestStorageChange_anUnreachableCandidateIsReportedWithoutItsAddress(t *testing.T) {
	e := newChangeEnv(t)
	e.dst.Close()
	rr := httpDo(t, e.srv, http.MethodPost, "/api/v1/storage/change", e.body(""), map[string]string{"Content-Type": "application/json"})
	if rr.Code < 500 {
		t.Fatalf("%d %s", rr.Code, rr.Body)
	}
	if strings.Contains(rr.Body.String()+e.logs.String(), e.dst.URL) {
		t.Fatal("the address of the candidate leaked")
	}
}

func TestStorageChange_answersDoNotNameTheLocations(t *testing.T) {
	e := newChangeEnv(t)
	_, _ = e.post(t, "/api/v1/storage/change/confirm", e.body(`,"choice":"start_fresh"`))
	rr := httpDo(t, e.srv, http.MethodGet, "/api/v1/storage/change", "", nil)
	for _, secret := range []string{e.old.URL, e.dst.URL, e.old.Bucket, e.dst.Bucket} {
		if strings.Contains(rr.Body.String(), secret) {
			t.Fatalf("%q in %s", secret, rr.Body)
		}
	}
}

func TestStorageChange_aFailedQueueLeavesTheNewLocationEmptyForARetry(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("directory permissions do not bind root")
	}
	e := newChangeEnv(t)
	if err := os.Chmod(e.srv.cfg.DataDir, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(e.srv.cfg.DataDir, 0o755) })
	code, _ := e.post(t, "/api/v1/storage/change/confirm", e.body(`,"choice":"start_fresh"`))
	if code != http.StatusInternalServerError {
		t.Fatalf("status %d", code)
	}
	if k := e.dst.Keys(); len(k) != 0 {
		t.Fatalf("the new location keeps %v", k)
	}
	_ = os.Chmod(e.srv.cfg.DataDir, 0o755)
	if code, resp := e.post(t, "/api/v1/storage/change/confirm", e.body(`,"choice":"start_fresh"`)); code != http.StatusOK {
		t.Fatalf("retry: %d %v", code, resp)
	}
}

func TestStorageChange_noCredentialsIsRefused(t *testing.T) {
	e := newChangeEnv(t)
	e.srv.cfg.S3AccessKey = ""
	if code, resp := e.post(t, "/api/v1/storage/change", e.body("")); code != http.StatusConflict || resp["code"] != "storage_not_configured" {
		t.Fatalf("%d %v", code, resp)
	}
}

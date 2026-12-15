package httpapi

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"noteroot/internal/objstore"
	"noteroot/internal/storecfg"
)

const (
	changePath  = "/api/v1/storage/change"
	confirmPath = "/api/v1/storage/change/confirm"
)

func (e *changeEnv) seedSourceMarker(t *testing.T) {
	t.Helper()
	putChangeObj(t, e.old, objstore.MarkerKey, `{"store_id":"`+oldStoreID+`","format_version":1}`)
}

func waitMigration(t *testing.T, e *changeEnv, state string) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if m, _ := e.srv.migrationSnapshot(); m.State == state {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	m, _ := e.srv.migrationSnapshot()
	t.Fatalf("migration state %q, want %q (reason %q)", m.State, state, m.Reason)
}

func TestStorageMigrate_copiesPausesWritesAndQueuesTheSwitch(t *testing.T) {
	e := newChangeEnv(t)
	e.seedSourceMarker(t)
	if code, resp := e.post(t, changePath, e.body("")); code != http.StatusOK ||
		optionOf(resp, "migrate")["available"] != true {
		t.Fatalf("check: %d %v", code, resp)
	}
	code, resp := e.post(t, confirmPath, e.body(`,"choice":"migrate"`))
	if code != http.StatusAccepted || resp["migrating"] != true {
		t.Fatalf("%d %v", code, resp)
	}
	t.Cleanup(e.srv.stopMigration)
	waitMigration(t, e, storecfg.MigrationComplete)

	p, ok, err := storecfg.ReadPending(e.srv.cfg.DataDir)
	if err != nil || !ok || p.Choice != storecfg.ChoiceMigrate {
		t.Fatalf("pending %+v %v %v", p, ok, err)
	}
	rr := httpDo(t, e.srv, http.MethodPost, "/api/v1/notebooks", `{}`, map[string]string{"Content-Type": "application/json"})
	if rr.Code != http.StatusLocked || !strings.Contains(rr.Body.String(), codeMigrationDone) {
		t.Fatalf("write during migration: %d %s", rr.Code, rr.Body)
	}
	if rr := httpDo(t, e.srv, http.MethodGet, changePath, "", nil); !strings.Contains(rr.Body.String(), `"migration"`) {
		t.Fatalf("status: %s", rr.Body)
	}
	if strings.Contains(e.logs.String(), offsiteSecret) {
		t.Fatal("secret in the logs")
	}
}

func TestStorageMigrate_cancelClearsTheRecordAndReopensWrites(t *testing.T) {
	e := newChangeEnv(t)
	e.seedSourceMarker(t)
	if code, resp := e.post(t, confirmPath, e.body(`,"choice":"migrate"`)); code != http.StatusAccepted {
		t.Fatalf("%d %v", code, resp)
	}
	waitMigration(t, e, storecfg.MigrationComplete)
	if rr := httpDo(t, e.srv, http.MethodDelete, changePath, "", nil); rr.Code != http.StatusOK {
		t.Fatalf("%d %s", rr.Code, rr.Body)
	}
	if _, ok, _ := storecfg.ReadMigration(e.srv.cfg.DataDir); ok {
		t.Fatal("record kept")
	}
	if _, busy := e.srv.migrationSnapshot(); busy {
		t.Fatal("still paused")
	}
}

func TestStorageMigrate_refusedWithoutASourceStoreOfThisServer(t *testing.T) {
	e := newChangeEnv(t) // the source has no marker
	code, resp := e.post(t, confirmPath, e.body(`,"choice":"migrate"`))
	if code != http.StatusConflict || resp["code"] != "migrate_unavailable" {
		t.Fatalf("%d %v", code, resp)
	}
	if _, ok, _ := storecfg.ReadMigration(e.srv.cfg.DataDir); ok {
		t.Fatal("a refused migration was recorded")
	}
}

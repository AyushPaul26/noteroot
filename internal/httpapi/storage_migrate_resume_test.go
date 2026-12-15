package httpapi

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"noteroot/internal/storecfg"
	"noteroot/internal/storemigrate"
)

func (e *changeEnv) destLocation() storecfg.Location {
	return storecfg.Location{Endpoint: e.dst.URL, Bucket: e.dst.Bucket, Region: "us-east-1", PathStyle: true}
}

func TestStorageMigrate_aRecordedRunResumesAtStart(t *testing.T) {
	e := newChangeEnv(t)
	e.seedSourceMarker(t)
	src := openChangeStore(t, e.old)
	dst := openChangeStore(t, e.dst)
	plan, err := storemigrate.BuildPlan(context.Background(), e.srv.migrationDeps(src, nil), oldStoreID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := storemigrate.Start(e.srv.migrationDeps(src, dst), e.destLocation(), oldStoreID, newStoreID, plan); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(e.srv.stopMigration)
	e.srv.initMigration()
	waitMigration(t, e, storecfg.MigrationComplete)
}

func TestStorageMigrate_anUnreadableRecordPausesWritesUntilCancelled(t *testing.T) {
	e := newChangeEnv(t)
	if err := os.WriteFile(filepath.Join(e.srv.cfg.DataDir, storecfg.MigrationFile), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	e.srv.initMigration()
	if m, busy := e.srv.migrationSnapshot(); !busy || m.State != storecfg.MigrationFailed {
		t.Fatalf("%+v %v", m, busy)
	}
	rr := httpDo(t, e.srv, http.MethodPost, "/api/v1/notebooks", `{}`, map[string]string{"Content-Type": "application/json"})
	if rr.Code != http.StatusLocked || !strings.Contains(rr.Body.String(), codeMigrationFailed) {
		t.Fatalf("%d %s", rr.Code, rr.Body)
	}
	if rr := httpDo(t, e.srv, http.MethodDelete, changePath, "", nil); rr.Code != http.StatusOK {
		t.Fatalf("%d %s", rr.Code, rr.Body)
	}
	if _, busy := e.srv.migrationSnapshot(); busy {
		t.Fatal("still paused after cancel")
	}
}

func TestStorageMigrate_aSecondMigrationIsRefusedAndTheCheckSaysSo(t *testing.T) {
	e := newChangeEnv(t)
	e.seedSourceMarker(t)
	if code, _ := e.post(t, confirmPath, e.body(`,"choice":"migrate"`)); code != http.StatusAccepted {
		t.Fatal(code)
	}
	t.Cleanup(e.srv.stopMigration)
	waitMigration(t, e, storecfg.MigrationComplete)
	if code, resp := e.post(t, confirmPath, e.body(`,"choice":"migrate"`)); code != http.StatusConflict || resp["code"] != "migration_exists" {
		t.Fatalf("%d %v", code, resp)
	}
	if code, resp := e.post(t, changePath, e.body("")); code != http.StatusOK || optionOf(resp, "migrate")["available"] != false {
		t.Fatalf("%d %v", code, resp)
	}
}

func TestStorageMigrate_aFailedRunResumesToTheSameLocation(t *testing.T) {
	e := newChangeEnv(t)
	e.seedSourceMarker(t)
	m := storecfg.Migration{Dest: e.destLocation(), SrcID: oldStoreID, DstID: newStoreID, State: storecfg.MigrationFailed, Reason: "unavailable"}
	if err := storecfg.WriteMigration(e.srv.cfg.DataDir, m); err != nil {
		t.Fatal(err)
	}
	e.srv.initMigration()
	t.Cleanup(e.srv.stopMigration)
	code, resp := e.post(t, confirmPath, e.body(`,"choice":"migrate"`))
	if code != http.StatusAccepted || resp["resumed"] != true {
		t.Fatalf("%d %v", code, resp)
	}
	waitMigration(t, e, storecfg.MigrationComplete)
}

func TestStorageMigrate_notConfiguredFailsTheRecordedRun(t *testing.T) {
	e := newChangeEnv(t)
	e.srv.cfg.S3Endpoint = ""
	m := storecfg.Migration{Dest: e.destLocation(), SrcID: oldStoreID, DstID: newStoreID, State: storecfg.MigrationRunning}
	if err := storecfg.WriteMigration(e.srv.cfg.DataDir, m); err != nil {
		t.Fatal(err)
	}
	e.srv.initMigration()
	if got, _ := e.srv.migrationSnapshot(); got.State != storecfg.MigrationFailed || got.Reason != "not_configured" {
		t.Fatalf("%+v", got)
	}
}

func TestMigrationExempt(t *testing.T) {
	for path, want := range map[string]bool{
		"/api/v1/storage/change":     true,
		"/api/v1/auth/login":         true,
		"/n/work/encryption/lock":    true,
		"/n/work/contentlock/unlock": true,
		"/n/work/notes":              false,
		"/api/v1/notebooks":          false,
	} {
		if got := migrationExempt(path); got != want {
			t.Errorf("%s: %v, want %v", path, got, want)
		}
	}
}

func TestMigrationDeps_listsNotebooksAndTheirLiveBlobs(t *testing.T) {
	e := newChangeEnv(t)
	d := e.srv.migrationDeps(nil, nil)
	if got := d.Notebooks(); len(got) != 1 || got[0] != "work" {
		t.Fatalf("notebooks %v", got)
	}
	if _, err := d.LiveBlobs(context.Background(), "work"); err != nil {
		t.Fatal(err)
	}
	if _, err := d.LiveBlobs(context.Background(), "nope"); err == nil {
		t.Fatal("an unknown notebook must be an error")
	}
}

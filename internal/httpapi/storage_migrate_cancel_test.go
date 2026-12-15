package httpapi

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"noteroot/internal/storecfg"
)

func TestStorageMigrate_cancelWhileRunningStopsTheCopyAndReopensWrites(t *testing.T) {
	e := newChangeEnv(t)
	e.seedSourceMarker(t)
	putChangeObj(t, e.old, oldStoreID+"/work/notes/a.md", "hello")
	started := make(chan struct{}, 1)
	release := make(chan struct{})
	t.Cleanup(func() { close(release) }) // runs before the fake server closes
	e.dst.Inject = func(r *http.Request) int {
		// only the copied note is held, not the probe of the confirm itself
		if r.Method == http.MethodPut && strings.HasSuffix(r.URL.Path, "a.md") {
			select {
			case started <- struct{}{}:
			default:
			}
			<-release // hold the copy; the client gives up when cancelled
		}
		return 0
	}
	if code, resp := e.post(t, confirmPath, e.body(`,"choice":"migrate"`)); code != http.StatusAccepted {
		t.Fatalf("%d %v", code, resp)
	}
	select {
	case <-started:
	case <-time.After(10 * time.Second):
		t.Fatal("the copy never started")
	}
	if code, resp := e.post(t, confirmPath, e.body(`,"choice":"migrate"`)); code != http.StatusConflict || resp["code"] != "migration_exists" {
		t.Fatalf("second confirm: %d %v", code, resp)
	}
	if rr := httpDo(t, e.srv, http.MethodDelete, changePath, "", nil); rr.Code != http.StatusOK {
		t.Fatalf("%d %s", rr.Code, rr.Body)
	}
	if _, busy := e.srv.migrationSnapshot(); busy {
		t.Fatal("still paused")
	}
	if _, ok, _ := storecfg.ReadMigration(e.srv.cfg.DataDir); ok {
		t.Fatal("record kept")
	}
	if _, ok, _ := storecfg.ReadPending(e.srv.cfg.DataDir); ok {
		t.Fatal("a cancelled migration queued a switch")
	}
}

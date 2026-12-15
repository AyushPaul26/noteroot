package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"noteroot/internal/crypt"
	"noteroot/internal/notebooks"
	"noteroot/internal/objstore"
	"noteroot/internal/objstore/objstoretest"
	"noteroot/internal/storecfg"
)

const (
	oldStoreID = "0000000000000000000000000000000a"
	newStoreID = "0000000000000000000000000000000b"
)

type changeEnv struct {
	srv  *Server
	old  *objstoretest.FakeS3
	dst  *objstoretest.FakeS3
	logs *bytes.Buffer
}

func newChangeEnv(t *testing.T) *changeEnv {
	t.Helper()
	srv, logs := drillServer(t)
	old := withFakeS3(t, srv)
	srv.cfg.DataDir = t.TempDir()
	dst := objstoretest.NewFakeS3("bkt2")
	t.Cleanup(dst.Close)
	srv.cfg.S3ChangeEndpoints = []string{dst.URL}
	if err := objstore.FileIdentity(filepath.Join(srv.cfg.DataDir, storeIDFile)).Save(oldStoreID); err != nil {
		t.Fatal(err)
	}
	return &changeEnv{srv: srv, old: old, dst: dst, logs: logs}
}

func (e *changeEnv) body(extra string) string {
	b := `{"endpoint":"` + e.dst.URL + `","bucket":"` + e.dst.Bucket + `","region":"us-east-1","pathStyle":true`
	return b + extra + `}`
}

func (e *changeEnv) post(t *testing.T, path, body string) (int, map[string]any) {
	t.Helper()
	rr := httpDo(t, e.srv, http.MethodPost, path, body, map[string]string{"Content-Type": "application/json"})
	var out map[string]any
	_ = json.Unmarshal(rr.Body.Bytes(), &out)
	return rr.Code, out
}

func (e *changeEnv) seedMarker(t *testing.T, id string) {
	t.Helper()
	m := `{"store_id":"` + id + `","format_version":1}`
	putChangeObj(t, e.dst, objstore.MarkerKey, m)
}

func putChangeObj(t *testing.T, f *objstoretest.FakeS3, key, body string) {
	t.Helper()
	st := openChangeStore(t, f)
	if err := st.Put(context.Background(), key, strings.NewReader(body), int64(len(body))); err != nil {
		t.Fatal(err)
	}
}

func openChangeStore(t *testing.T, f *objstoretest.FakeS3) objstore.Store {
	t.Helper()
	srv, _ := drillServer(t)
	srv.cfg.S3Endpoint, srv.cfg.S3Bucket, srv.cfg.S3Region = f.URL, f.Bucket, "us-east-1"
	srv.cfg.S3AccessKey, srv.cfg.S3SecretKey, srv.cfg.S3PathStyle = "AKIDEXAMPLE", offsiteSecret, true
	st, err := srv.openOffsiteStore()
	if err != nil {
		t.Fatal(err)
	}
	return st
}

func (e *changeEnv) localID(t *testing.T) string {
	t.Helper()
	id, err := objstore.FileIdentity(filepath.Join(e.srv.cfg.DataDir, storeIDFile)).Load()
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func optionOf(resp map[string]any, name string) map[string]any {
	opts, _ := resp["options"].([]any)
	for _, o := range opts {
		if m, _ := o.(map[string]any); m["choice"] == name {
			return m
		}
	}
	return nil
}

func TestStorageChange_checkReportsAnEmptyTargetAndWritesNothing(t *testing.T) {
	e := newChangeEnv(t)
	code, resp := e.post(t, "/api/v1/storage/change", e.body(""))
	if code != http.StatusOK || resp["state"] != "empty" {
		t.Fatalf("%d %v", code, resp)
	}
	if o := optionOf(resp, "start_fresh"); o == nil || o["available"] != true {
		t.Fatalf("start_fresh: %v", resp)
	}
	if o := optionOf(resp, "attach"); o == nil || o["available"] != false {
		t.Fatalf("attach on an empty target: %v", resp)
	}
	if o := optionOf(resp, "migrate"); o == nil {
		t.Fatalf("migrate missing: %v", resp)
	}
	if len(e.dst.Keys()) != 0 {
		t.Fatalf("the check wrote %v", e.dst.Keys())
	}
	if _, ok, _ := storecfg.ReadPending(e.srv.cfg.DataDir); ok {
		t.Fatal("a check queued a change")
	}
}

func TestStorageChange_startFreshQueuesAChangeAndLeavesTheOldStoreAlone(t *testing.T) {
	e := newChangeEnv(t)
	oldKeys := len(e.old.Keys())
	code, resp := e.post(t, "/api/v1/storage/change/confirm", e.body(`,"choice":"start_fresh"`))
	if code != http.StatusOK || resp["restartRequired"] != true {
		t.Fatalf("%d %v", code, resp)
	}
	if !strings.Contains(resp["message"].(string), "previous location") {
		t.Fatalf("no word on what remains: %v", resp)
	}
	if len(e.old.Keys()) != oldKeys {
		t.Fatal("the old store changed")
	}
	if len(e.dst.Keys()) != 1 || e.dst.Keys()[0] != objstore.MarkerKey {
		t.Fatalf("new store holds %v, want only the marker", e.dst.Keys())
	}
	p, ok, err := storecfg.ReadPending(e.srv.cfg.DataDir)
	if err != nil || !ok || p.Choice != "start_fresh" || p.StoreID == oldStoreID || p.Location.Bucket != "bkt2" {
		t.Fatalf("pending %+v %v %v", p, ok, err)
	}
	if e.localID(t) != oldStoreID {
		t.Fatal("the remembered id changed before the restart")
	}
}

func TestStorageChange_attachNeedsTheTargetToHoldTheLocalNotes(t *testing.T) {
	e := newChangeEnv(t)
	e.seedMarker(t, newStoreID)
	code, resp := e.post(t, "/api/v1/storage/change", e.body(""))
	if code != http.StatusOK || resp["state"] != "other" {
		t.Fatalf("%d %v", code, resp)
	}
	o := optionOf(resp, "attach")
	if o == nil || o["available"] != false || !strings.Contains(o["reason"].(string), "work") {
		t.Fatalf("attach must name the notebook the target lacks: %v", o)
	}
	code, resp = e.post(t, "/api/v1/storage/change/confirm", e.body(`,"choice":"attach"`))
	if code != http.StatusConflict {
		t.Fatalf("%d %v", code, resp)
	}
	if _, ok, _ := storecfg.ReadPending(e.srv.cfg.DataDir); ok {
		t.Fatal("a refused attach queued a change")
	}
}

func TestStorageChange_attachAdoptsTheMarkerWithoutModifyingIt(t *testing.T) {
	e := newChangeEnv(t)
	e.seedMarker(t, newStoreID)
	putChangeObj(t, e.dst, newStoreID+"/work/vault/index.md", "# x")
	before, _ := e.dst.Object(objstore.MarkerKey)
	code, resp := e.post(t, "/api/v1/storage/change/confirm", e.body(`,"choice":"attach"`))
	if code != http.StatusOK {
		t.Fatalf("%d %v", code, resp)
	}
	after, _ := e.dst.Object(objstore.MarkerKey)
	if !bytes.Equal(before, after) {
		t.Fatal("the marker was modified")
	}
	p, ok, _ := storecfg.ReadPending(e.srv.cfg.DataDir)
	if !ok || p.StoreID != newStoreID || p.Choice != "attach" {
		t.Fatalf("pending %+v", p)
	}
}

func encryptWork(t *testing.T, e *changeEnv) string {
	t.Helper()
	np, err := crypt.NewParams()
	if err != nil {
		t.Fatal(err)
	}
	key, params, err := crypt.Setup([]byte("correct horse battery"), np)
	if err != nil {
		t.Fatal(err)
	}
	key.Zero()
	nb, err := e.srv.reg.SetEncryption("work", notebooks.NewEncryption(params))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, root := range nb.Layout.CryptRoots() {
			crypt.Keys.Disable(root)
		}
	})
	return keyFingerprint(nb)
}

func TestStorageChange_attachChecksEachEncryptedNotebooksKey(t *testing.T) {
	e := newChangeEnv(t)
	fp := encryptWork(t, e)
	e.seedMarker(t, newStoreID)
	putChangeObj(t, e.dst, newStoreID+"/work/vault/ab/id1", "sealed")

	// No fingerprint in the target: refused with a specific message.
	code, resp := e.post(t, "/api/v1/storage/change/confirm", e.body(`,"choice":"attach"`))
	if code != http.StatusConflict || !strings.Contains(resp["error"].(string), "key") {
		t.Fatalf("missing fingerprint: %d %v", code, resp)
	}
	// Another notebook key: refused.
	putChangeObj(t, e.dst, newStoreID+"/work/.key-fingerprint", strings.Repeat("0", 64))
	if code, resp = e.post(t, "/api/v1/storage/change/confirm", e.body(`,"choice":"attach"`)); code != http.StatusConflict {
		t.Fatalf("wrong fingerprint: %d %v", code, resp)
	}
	if _, ok, _ := storecfg.ReadPending(e.srv.cfg.DataDir); ok {
		t.Fatal("a refused attach queued a change")
	}
	// The matching one: accepted. Replace the stale fingerprint.
	st := openChangeStore(t, e.dst)
	if err := st.Put(context.Background(), newStoreID+"/work/.key-fingerprint", strings.NewReader(fp), int64(len(fp))); err != nil {
		t.Fatal(err)
	}
	if code, resp = e.post(t, "/api/v1/storage/change/confirm", e.body(`,"choice":"attach"`)); code != http.StatusOK {
		t.Fatalf("matching fingerprint: %d %v", code, resp)
	}
	if strings.Contains(e.logs.String(), fp) {
		t.Fatal("a fingerprint reached the log")
	}
}

func TestStorageChange_startFreshRecordsTheEncryptedNotebooksFingerprint(t *testing.T) {
	e := newChangeEnv(t)
	fp := encryptWork(t, e)
	if code, resp := e.post(t, "/api/v1/storage/change/confirm", e.body(`,"choice":"start_fresh"`)); code != http.StatusOK {
		t.Fatalf("%d %v", code, resp)
	}
	p, _, _ := storecfg.ReadPending(e.srv.cfg.DataDir)
	got, ok := e.dst.Object(p.StoreID + "/work/.key-fingerprint")
	if !ok || string(got) != fp {
		t.Fatalf("fingerprint object = %q %v", got, ok)
	}
}

func TestStorageChange_refusals(t *testing.T) {
	e := newChangeEnv(t)
	e.seedMarker(t, newStoreID)
	for name, c := range map[string]struct {
		path, body string
		want       int
	}{
		"start fresh on a store": {"/api/v1/storage/change/confirm", e.body(`,"choice":"start_fresh"`), http.StatusConflict},
		"migrate (not yet)":      {"/api/v1/storage/change/confirm", e.body(`,"choice":"migrate"`), http.StatusNotImplemented},
		"unknown choice":         {"/api/v1/storage/change/confirm", e.body(`,"choice":"merge"`), http.StatusBadRequest},
		"no choice":              {"/api/v1/storage/change/confirm", e.body(""), http.StatusBadRequest},
		"bad endpoint":           {"/api/v1/storage/change", `{"endpoint":"ftp://x","bucket":"b","region":"r"}`, http.StatusBadRequest},
		"bad json":               {"/api/v1/storage/change", `{`, http.StatusBadRequest},
		"same location":          {"/api/v1/storage/change", `{"endpoint":"` + e.old.URL + `","bucket":"` + e.old.Bucket + `","region":"us-east-1"}`, http.StatusConflict},
	} {
		if code, resp := e.post(t, c.path, c.body); code != c.want {
			t.Errorf("%s: %d %v, want %d", name, code, resp, c.want)
		}
	}
	if _, ok, _ := storecfg.ReadPending(e.srv.cfg.DataDir); ok {
		t.Fatal("a refusal queued a change")
	}
}

func TestStorageChange_corruptOrNewerTargetsOfferNothing(t *testing.T) {
	e := newChangeEnv(t)
	putChangeObj(t, e.dst, objstore.MarkerKey, "junk")
	_, resp := e.post(t, "/api/v1/storage/change", e.body(""))
	if resp["state"] != "corrupt" {
		t.Fatalf("%v", resp)
	}
	for _, o := range resp["options"].([]any) {
		if o.(map[string]any)["available"] == true {
			t.Fatalf("an option is offered for a corrupt marker: %v", resp)
		}
	}
}

func TestStorageChange_withoutS3IsRefused(t *testing.T) {
	srv, _ := drillServer(t)
	rr := httpDo(t, srv, http.MethodPost, "/api/v1/storage/change", `{"endpoint":"https://x","bucket":"b","region":"r"}`,
		map[string]string{"Content-Type": "application/json"})
	if rr.Code != http.StatusConflict || !strings.Contains(rr.Body.String(), "storage_not_configured") {
		t.Fatalf("%d %s", rr.Code, rr.Body)
	}
}

func TestStorageChange_cancelDropsAQueuedChange(t *testing.T) {
	e := newChangeEnv(t)
	if code, _ := e.post(t, "/api/v1/storage/change/confirm", e.body(`,"choice":"start_fresh"`)); code != http.StatusOK {
		t.Fatal(code)
	}
	if rr := httpDo(t, e.srv, http.MethodDelete, "/api/v1/storage/change", "", nil); rr.Code != http.StatusOK {
		t.Fatalf("%d %s", rr.Code, rr.Body)
	}
	if _, ok, _ := storecfg.ReadPending(e.srv.cfg.DataDir); ok {
		t.Fatal("still queued")
	}
	if rr := httpDo(t, e.srv, http.MethodGet, "/api/v1/storage/change", "", nil); !strings.Contains(rr.Body.String(), `"pending":false`) {
		t.Fatalf("%s", rr.Body)
	}
}

func TestStorageChange_noCredentialOrURLReachesLogsOrAnswers(t *testing.T) {
	e := newChangeEnv(t)
	var all strings.Builder
	for _, c := range []string{"start_fresh", "attach"} {
		rr := httpDo(t, e.srv, http.MethodPost, "/api/v1/storage/change/confirm", e.body(`,"choice":"`+c+`"`),
			map[string]string{"Content-Type": "application/json"})
		all.WriteString(rr.Body.String())
	}
	all.WriteString(e.logs.String())
	for _, secret := range []string{offsiteSecret, "AKIDEXAMPLE", "X-Amz-Signature"} {
		if strings.Contains(all.String(), secret) {
			t.Fatalf("%q leaked", secret)
		}
	}
	if _, err := os.Stat(filepath.Join(e.srv.cfg.DataDir, storecfg.PendingFile)); err == nil {
		b, _ := os.ReadFile(filepath.Join(e.srv.cfg.DataDir, storecfg.PendingFile))
		if strings.Contains(string(b), offsiteSecret) {
			t.Fatal("secret in the pending file")
		}
	}
}

func TestStoreRefusalBody_offersTheChoices(t *testing.T) {
	b := storeRefusalBody("store_mismatch", "msg")
	if b["code"] != "store_mismatch" || b["change"] != "/api/v1/storage/change" {
		t.Fatalf("%v", b)
	}
	if got, _ := b["options"].([]string); len(got) != 3 {
		t.Fatalf("options %v", b["options"])
	}
}

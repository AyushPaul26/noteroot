package storemigrate

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"noteroot/internal/objstore"
	"noteroot/internal/storecfg"
)

const (
	srcID = "0000000000000000000000000000000a"
	dstID = "0000000000000000000000000000000b"
)

var testLoc = storecfg.Location{Endpoint: "http://new.example", Bucket: "new", Region: "us-east-1", PathStyle: true}

func shaOf(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

func put(t *testing.T, st objstore.Store, key, body string) {
	t.Helper()
	if err := st.Put(context.Background(), key, strings.NewReader(body), int64(len(body))); err != nil {
		t.Fatal(err)
	}
}

func get(t *testing.T, st objstore.Store, key string) (string, bool) {
	t.Helper()
	rc, err := st.Get(context.Background(), key)
	if errors.Is(err, objstore.ErrNotFound) {
		return "", false
	}
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rc.Close() }()
	b, _ := io.ReadAll(rc)
	return string(b), true
}

func keys(t *testing.T, st objstore.Store) []string {
	t.Helper()
	var out []string
	tok := ""
	for {
		p, err := st.List(context.Background(), "", tok, 2)
		if err != nil {
			t.Fatal(err)
		}
		for _, it := range p.Items {
			out = append(out, it.Key)
		}
		if p.Next == "" {
			break
		}
		tok = p.Next
	}
	sort.Strings(out)
	return out
}

// seedSource writes a small store: two notebooks, an archived one, a root
// file, another store, the marker and two legacy bare-sha blobs.
func seedSource(t *testing.T) (*objstore.Mem, map[string]string) {
	t.Helper()
	m := objstore.NewMem()
	want := map[string]string{
		srcID + "/work/vault/a.md":                     "# a",
		srcID + "/work/vault/b.md":                     "# b longer",
		srcID + "/work/git/manifest":                   "[]",
		srcID + "/home/vault/c.md":                     "# c",
		srcID + "/archived_notebooks/old-1/vault/d.md": "# d",
		srcID + "/stray":                               "root file",
	}
	for k, v := range want {
		put(t, m, k, v)
	}
	put(t, m, objstore.MarkerKey, `{"store_id":"`+srcID+`","format_version":1}`)
	put(t, m, "00000000000000000000000000000099/work/vault/z.md", "other store")
	put(t, m, shaOf("blob-one"), "blob-one")
	put(t, m, shaOf("blob-two"), "blob-two")
	return m, want
}

type env struct {
	src, dst *objstore.Mem
	dir      string
	want     map[string]string
	deps     Deps
	dstPuts  *putLog
}

type putLog struct {
	mu   sync.Mutex
	keys []string
}

func (p *putLog) add(k string) { p.mu.Lock(); p.keys = append(p.keys, k); p.mu.Unlock() }
func (p *putLog) count(prefix string) int {
	p.mu.Lock()
	defer p.mu.Unlock()
	n := 0
	for _, k := range p.keys {
		if strings.HasPrefix(k, prefix) {
			n++
		}
	}
	return n
}

// logStore records every Put (and can corrupt one).
type logStore struct {
	objstore.Store
	log     *putLog
	corrupt func(key string) bool
}

func (l logStore) Put(ctx context.Context, key string, r io.Reader, size int64) error {
	l.log.add(key)
	if l.corrupt != nil && l.corrupt(key) {
		b, _ := io.ReadAll(r)
		for i := range b {
			b[i] ^= 0xff
		}
		return l.Store.Put(ctx, key, bytes.NewReader(b), size)
	}
	return l.Store.Put(ctx, key, r, size)
}

func newEnv(t *testing.T) *env {
	t.Helper()
	src, want := seedSource(t)
	dst := objstore.NewMem()
	pl := &putLog{}
	e := &env{src: src, dst: dst, dir: t.TempDir(), want: want, dstPuts: pl}
	e.deps = Deps{
		Src: src, Dst: logStore{Store: dst, log: pl}, Dir: e.dir,
		Notebooks: func() []string { return []string{"work", "home"} },
		LiveBlobs: func(_ context.Context, slug string) (map[string]bool, error) {
			if slug == "work" {
				return map[string]bool{shaOf("blob-one"): true, shaOf("blob-two"): true}, nil
			}
			return map[string]bool{shaOf("blob-two"): true}, nil
		},
		Log:   slog.New(slog.NewTextHandler(io.Discard, nil)),
		Sleep: func(context.Context, time.Duration) error { return nil },
	}
	return e
}

func (e *env) start(t *testing.T) storecfg.Migration {
	t.Helper()
	plan, err := BuildPlan(context.Background(), e.deps, srcID)
	if err != nil {
		t.Fatal(err)
	}
	m, err := Start(e.deps, testLoc, srcID, dstID, plan)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func TestBuildPlan_countsObjectsBytesAndUnits(t *testing.T) {
	e := newEnv(t)
	plan, err := BuildPlan(context.Background(), e.deps, srcID)
	if err != nil {
		t.Fatal(err)
	}
	// 6 store objects + 2 legacy verbatim + 3 scoped (work: 2, home: 1)
	if plan.Objects != 11 {
		t.Fatalf("objects = %d, want 11", plan.Objects)
	}
	var bytesWant int64
	for _, v := range e.want {
		bytesWant += int64(len(v))
	}
	bytesWant += 2 * int64(len("blob-one")) // the two legacy blobs
	bytesWant += int64(len("blob-one")+len("blob-two")) + int64(len("blob-two"))
	if plan.Bytes != bytesWant {
		t.Fatalf("bytes = %d, want %d", plan.Bytes, bytesWant)
	}
	if plan.EstimateSeconds < 1 {
		t.Fatalf("estimate = %d", plan.EstimateSeconds)
	}
	if plan.Notebooks != 3 { // work, home, archived_notebooks
		t.Fatalf("notebooks = %d, want 3", plan.Notebooks)
	}
	if n := len(keys(t, e.src)); n != 10 { // untouched: the plan wrote nothing
		t.Fatalf("source changed: %d keys", n)
	}
	if k := keys(t, e.dst); len(k) != 0 {
		t.Fatalf("the plan wrote %v", k)
	}
}

func TestRun_copiesEverythingVerifiedAndSwitchesOnlyAtTheEnd(t *testing.T) {
	e := newEnv(t)
	m := e.start(t)
	before := keys(t, e.src)
	if err := Run(context.Background(), e.deps, &m); err != nil {
		t.Fatal(err)
	}
	for k, v := range e.want {
		dk := dstID + strings.TrimPrefix(k, srcID)
		if got, ok := get(t, e.dst, dk); !ok || got != v {
			t.Errorf("%s = %q %v, want %q", dk, got, ok, v)
		}
	}
	// legacy blobs: verbatim and scoped per referencing notebook
	for _, k := range []string{shaOf("blob-one"), shaOf("blob-two"), dstID + "/work/blobs/" + shaOf("blob-one"),
		dstID + "/work/blobs/" + shaOf("blob-two"), dstID + "/home/blobs/" + shaOf("blob-two")} {
		if _, ok := get(t, e.dst, k); !ok {
			t.Errorf("missing %s", k)
		}
	}
	if _, ok := get(t, e.dst, dstID+"/home/blobs/"+shaOf("blob-one")); ok {
		t.Error("a blob home does not reference was scoped into it")
	}
	if got, ok := get(t, e.dst, objstore.MarkerKey); !ok || !strings.Contains(got, dstID) {
		t.Fatalf("marker = %q %v", got, ok)
	}
	if _, ok := get(t, e.dst, "00000000000000000000000000000099/work/vault/z.md"); ok {
		t.Error("another store was copied")
	}
	if !equal(before, keys(t, e.src)) {
		t.Fatal("the source changed")
	}
	p, ok, err := storecfg.ReadPending(e.dir)
	if err != nil || !ok || p.Choice != storecfg.ChoiceMigrate || p.StoreID != dstID || p.Location != testLoc {
		t.Fatalf("pending %+v %v %v", p, ok, err)
	}
	if m.State != storecfg.MigrationComplete {
		t.Fatalf("state %q", m.State)
	}
	if rm, ok, _ := storecfg.ReadMigration(e.dir); !ok || rm.State != storecfg.MigrationComplete {
		t.Fatalf("recorded %+v", rm)
	}
}

func equal(a, b []string) bool { return fmt.Sprint(a) == fmt.Sprint(b) }

func TestRun_doesNotSwitchWhileUnfinished(t *testing.T) {
	e := newEnv(t)
	m := e.start(t)
	e.deps.Hook = func(n int64) error {
		if n == 4 {
			return context.Canceled
		}
		return nil
	}
	if err := Run(context.Background(), e.deps, &m); !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v", err)
	}
	if _, ok, _ := storecfg.ReadPending(e.dir); ok {
		t.Fatal("pending written before the end")
	}
	if _, ok := get(t, e.dst, objstore.MarkerKey); ok {
		t.Fatal("destination marker written before the end")
	}
	if m.State != storecfg.MigrationRunning {
		t.Fatalf("an interrupted run is %q, want running", m.State)
	}
}

func TestRun_resumesAfterAKillWithoutRecopyingVerifiedObjects(t *testing.T) {
	for _, killAfter := range []int64{1, 3, 5, 8, 10} {
		t.Run(fmt.Sprint("after", killAfter), func(t *testing.T) {
			e := newEnv(t)
			m := e.start(t)
			e.deps.Hook = func(n int64) error {
				if n == killAfter {
					return context.Canceled
				}
				return nil
			}
			_ = Run(context.Background(), e.deps, &m)
			firstRun := len(e.dstPuts.keys)

			// "restart": reload the record from disk, new Deps, no hook
			rm, ok, err := storecfg.ReadMigration(e.dir)
			if err != nil || !ok {
				t.Fatalf("record %v %v", ok, err)
			}
			if rm.Verified != killAfter {
				t.Fatalf("recorded %d verified, want %d", rm.Verified, killAfter)
			}
			e.deps.Hook = nil
			if err := Run(context.Background(), e.deps, &rm); err != nil {
				t.Fatal(err)
			}
			// every object (11) once, plus the marker; the first run's puts
			// are not repeated
			objs := len(e.dstPuts.keys) - 1
			if objs != 11 {
				t.Fatalf("puts = %d (first run %d), want exactly 11 objects", objs, firstRun)
			}
			seen := map[string]int{}
			for _, k := range e.dstPuts.keys {
				seen[k]++
			}
			for k, n := range seen {
				if n > 1 {
					t.Errorf("%s written %d times", k, n)
				}
			}
			if got := len(keys(t, e.dst)); got != 12 {
				t.Fatalf("destination holds %d objects, want 12 (11 + marker)", got)
			}
			if _, ok, _ := storecfg.ReadPending(e.dir); !ok {
				t.Fatal("not switched after a completed resume")
			}
		})
	}
}

func TestRun_anObjectWrittenButNotRecordedIsVerifiedNotRewritten(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		rewritten  bool
	}{
		{"same content", "# c", false},
		{"same size, other content", "# X", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newEnv(t)
			m := e.start(t)
			e.deps.Hook = func(n int64) error {
				if n == 2 {
					return context.Canceled
				}
				return nil
			}
			_ = Run(context.Background(), e.deps, &m)
			rm, _, _ := storecfg.ReadMigration(e.dir)
			// the process died after the next object (the one of notebook
			// home) was put but before its progress was recorded
			next := dstID + "/home/vault/c.md"
			put(t, e.dst, next, tc.body)
			e.deps.Hook = nil
			if err := Run(context.Background(), e.deps, &rm); err != nil {
				t.Fatal(err)
			}
			n := e.dstPuts.count(next)
			if tc.rewritten && n != 1 || !tc.rewritten && n != 0 {
				t.Fatalf("written %d times on resume (rewrite wanted: %v)", n, tc.rewritten)
			}
			if got, _ := get(t, e.dst, next); got != "# c" {
				t.Fatalf("content = %q", got)
			}
		})
	}
}

func TestRun_aCorruptCopyIsCaughtAndNothingIsSwitched(t *testing.T) {
	e := newEnv(t)
	e.deps.Dst = logStore{Store: e.dst, log: e.dstPuts, corrupt: func(k string) bool {
		return strings.HasSuffix(k, "/work/vault/b.md")
	}}
	m := e.start(t)
	err := Run(context.Background(), e.deps, &m)
	if !errors.Is(err, ErrVerify) {
		t.Fatalf("err = %v, want ErrVerify", err)
	}
	if strings.Contains(err.Error(), "b.md") || strings.Contains(err.Error(), dstID) {
		t.Fatalf("error leaks a key: %v", err)
	}
	if m.State != storecfg.MigrationFailed || m.Reason != "verify" {
		t.Fatalf("state %q reason %q", m.State, m.Reason)
	}
	if _, ok, _ := storecfg.ReadPending(e.dir); ok {
		t.Fatal("switched after a failed verification")
	}
	if _, ok := get(t, e.dst, objstore.MarkerKey); ok {
		t.Fatal("marker written after a failed verification")
	}
}

func TestRun_aSizeMismatchOfTheSourceIsAVerificationFailure(t *testing.T) {
	e := newEnv(t)
	m := e.start(t)
	// the object grows after the plan: the listing's size no longer matches
	e.deps.Src = growing{Store: e.src}
	err := Run(context.Background(), e.deps, &m)
	if !errors.Is(err, ErrVerify) {
		t.Fatalf("err = %v", err)
	}
}

type growing struct{ objstore.Store }

func (g growing) Get(ctx context.Context, key string) (io.ReadCloser, error) {
	rc, err := g.Store.Get(ctx, key)
	if err != nil || !strings.HasSuffix(key, "a.md") {
		return rc, err
	}
	b, _ := io.ReadAll(rc)
	_ = rc.Close()
	return io.NopCloser(bytes.NewReader(append(b, "extra"...))), nil
}

func TestRun_reconcileCarriesWhatTheSourceGainedMeanwhile(t *testing.T) {
	e := newEnv(t)
	m := e.start(t)
	late := false
	e.deps.Hook = func(n int64) error {
		if n == 11 && !late { // all units done: the next step is the reconcile
			late = true
			put(t, e.src, srcID+"/work/backups/new-manifest.json", "late")
		}
		return nil
	}
	if err := Run(context.Background(), e.deps, &m); err != nil {
		t.Fatal(err)
	}
	if got, ok := get(t, e.dst, dstID+"/work/backups/new-manifest.json"); !ok || got != "late" {
		t.Fatalf("late object = %q %v", got, ok)
	}
}

func TestRun_reconcileFailsWhenTheDestinationLacksASourceObject(t *testing.T) {
	e := newEnv(t)
	m := e.start(t)
	e.deps.Dst = vanishing{Store: logStore{Store: e.dst, log: e.dstPuts}}
	err := Run(context.Background(), e.deps, &m)
	if err == nil {
		t.Fatal("a destination that loses objects must not complete")
	}
	if _, ok, _ := storecfg.ReadPending(e.dir); ok {
		t.Fatal("switched")
	}
}

// vanishing accepts a Put of the stray root file and forgets it.
type vanishing struct{ objstore.Store }

func (v vanishing) Put(ctx context.Context, key string, r io.Reader, size int64) error {
	if strings.HasSuffix(key, "/stray") {
		_, _ = io.Copy(io.Discard, r)
		return nil
	}
	return v.Store.Put(ctx, key, r, size)
}

func TestRun_logsCarryNoKeysOrLocations(t *testing.T) {
	e := newEnv(t)
	var buf bytes.Buffer
	e.deps.Log = slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	m := e.start(t)
	if err := Run(context.Background(), e.deps, &m); err != nil {
		t.Fatal(err)
	}
	out := buf.String()
	for _, bad := range []string{".md", "new.example", "bucket", srcID, dstID, shaOf("blob-one")} {
		if strings.Contains(out, bad) {
			t.Errorf("log contains %q:\n%s", bad, out)
		}
	}
}

func TestRun_aRetriedTransientErrorStillCopiesOnce(t *testing.T) {
	e := newEnv(t)
	flaky := &flakyStore{Store: logStore{Store: e.dst, log: e.dstPuts}, failFirst: 2}
	e.deps.Dst = flaky
	m := e.start(t)
	if err := Run(context.Background(), e.deps, &m); err != nil {
		t.Fatal(err)
	}
	if got := len(keys(t, e.dst)); got != 12 {
		t.Fatalf("destination holds %d, want 12", got)
	}
}

type flakyStore struct {
	objstore.Store
	failFirst int
	n         int
}

func (f *flakyStore) Put(ctx context.Context, key string, r io.Reader, size int64) error {
	f.n++
	if f.n <= f.failFirst {
		return objstore.ErrUnavailable
	}
	return f.Store.Put(ctx, key, r, size)
}

func TestRun_aPersistentStoreFailureStopsAsFailedAndIsResumable(t *testing.T) {
	e := newEnv(t)
	e.deps.Dst = &flakyStore{Store: e.dst, failFirst: 1000}
	m := e.start(t)
	err := Run(context.Background(), e.deps, &m)
	if !errors.Is(err, objstore.ErrUnavailable) {
		t.Fatalf("err = %v", err)
	}
	if m.State != storecfg.MigrationFailed || m.Reason != "unavailable" {
		t.Fatalf("%q %q", m.State, m.Reason)
	}
	// the owner fixes the store and resumes
	e.deps.Dst = logStore{Store: e.dst, log: e.dstPuts}
	rm, _, _ := storecfg.ReadMigration(e.dir)
	if err := Run(context.Background(), e.deps, &rm); err != nil {
		t.Fatal(err)
	}
	if rm.State != storecfg.MigrationComplete {
		t.Fatalf("state %q", rm.State)
	}
}

func TestRun_refusesWhenTheSourceIsNotTheRecordedStore(t *testing.T) {
	e := newEnv(t)
	m := e.start(t)
	put(t, e.src, objstore.MarkerKey, `{"store_id":"00000000000000000000000000000077","format_version":1}`)
	if err := Run(context.Background(), e.deps, &m); !errors.Is(err, ErrSourceChanged) {
		t.Fatalf("err = %v", err)
	}
	if got := len(keys(t, e.dst)); got != 0 {
		t.Fatalf("copied %d objects from the wrong store", got)
	}
}

func TestNewStoreID_is32HexAndUnique(t *testing.T) {
	a, err := NewStoreID()
	b, _ := NewStoreID()
	if err != nil || !storeIDRe.MatchString(a) || a == b {
		t.Fatalf("%q %q %v", a, b, err)
	}
}

func TestReasonOf_codes(t *testing.T) {
	for err, want := range map[error]string{
		ErrVerify: "verify", ErrSourceChanged: "source_changed", objstore.ErrTimeout: "timeout",
		objstore.ErrAccessDenied: "access_denied", objstore.ErrUnavailable: "unavailable", errors.New("x"): "error",
	} {
		if got := reasonOf(err); got != want {
			t.Errorf("%v = %q, want %q", err, got, want)
		}
	}
}

func TestDefaults_fillEverythingAndSleepHonoursContext(t *testing.T) {
	d := Deps{}.defaults()
	if d.Log == nil || d.Now == nil || d.Sleep == nil || d.ObjTimeout <= 0 || d.Notebooks() != nil {
		t.Fatalf("%+v", d)
	}
	if v, err := d.LiveBlobs(context.Background(), "x"); v != nil || err != nil {
		t.Fatal("default LiveBlobs")
	}
	if err := d.Sleep(context.Background(), time.Millisecond); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := d.Sleep(ctx, time.Hour); err == nil {
		t.Fatal("sleep ignored the context")
	}
}

func TestRun_aForeignMarkerInTheDestinationIsNeverOverwritten(t *testing.T) {
	e := newEnv(t)
	m := e.start(t)
	put(t, e.dst, objstore.MarkerKey, `{"store_id":"00000000000000000000000000000055","format_version":1}`)
	if err := Run(context.Background(), e.deps, &m); !errors.Is(err, ErrVerify) {
		t.Fatalf("err = %v", err)
	}
	if got, _ := get(t, e.dst, objstore.MarkerKey); !strings.Contains(got, "55") {
		t.Fatal("the foreign marker was replaced")
	}
	if _, ok, _ := storecfg.ReadPending(e.dir); ok {
		t.Fatal("switched")
	}
}

func TestRun_aFinishedMigrationRunsAgainWithoutCopying(t *testing.T) {
	e := newEnv(t)
	m := e.start(t)
	if err := Run(context.Background(), e.deps, &m); err != nil {
		t.Fatal(err)
	}
	n := len(e.dstPuts.keys)
	if err := Run(context.Background(), e.deps, &m); err != nil {
		t.Fatal(err)
	}
	if len(e.dstPuts.keys) != n {
		t.Fatalf("%d puts on a rerun", len(e.dstPuts.keys)-n)
	}
}

func TestRun_unreadableReferencesFailTheScopedUnit(t *testing.T) {
	e := newEnv(t)
	m := e.start(t)
	e.deps.LiveBlobs = func(context.Context, string) (map[string]bool, error) { return nil, errors.New("sealed") }
	err := Run(context.Background(), e.deps, &m)
	if !errors.Is(err, objstore.ErrUnavailable) {
		t.Fatalf("err = %v", err)
	}
}

func TestBuildPlan_skipsNotebooksWhoseReferencesCannotBeRead(t *testing.T) {
	e := newEnv(t)
	e.deps.LiveBlobs = func(context.Context, string) (map[string]bool, error) { return nil, errors.New("sealed") }
	p, err := BuildPlan(context.Background(), e.deps, srcID)
	if err != nil || p.Objects != 8 {
		t.Fatalf("%+v %v", p, err)
	}
	if _, err := BuildPlan(context.Background(), e.deps, "bad"); err == nil {
		t.Fatal("bad id accepted")
	}
}

func TestRun_aSlowObjectTimesOut(t *testing.T) {
	e := newEnv(t)
	e.deps.ObjTimeout = time.Nanosecond
	m := e.start(t)
	err := Run(context.Background(), e.deps, &m)
	if err == nil || m.State != storecfg.MigrationFailed {
		t.Fatalf("%v %q", err, m.State)
	}
}

// markerGone accepts the marker Put and forgets it.
type markerGone struct{ objstore.Store }

func (v markerGone) Put(ctx context.Context, key string, r io.Reader, size int64) error {
	if key == objstore.MarkerKey {
		_, _ = io.Copy(io.Discard, r)
		return nil
	}
	return v.Store.Put(ctx, key, r, size)
}

// markerRefused fails the marker Put.
type markerRefused struct{ objstore.Store }

func (v markerRefused) Put(ctx context.Context, key string, r io.Reader, size int64) error {
	if key == objstore.MarkerKey {
		return errors.New("refused")
	}
	return v.Store.Put(ctx, key, r, size)
}

func TestRun_aMarkerThatDoesNotReadBackIsNotSwitched(t *testing.T) {
	e := newEnv(t)
	e.deps.Dst = markerGone{e.deps.Dst}
	m := e.start(t)
	if err := Run(context.Background(), e.deps, &m); !errors.Is(err, ErrVerify) {
		t.Fatalf("err = %v", err)
	}
	if _, ok, _ := storecfg.ReadPending(e.dir); ok {
		t.Fatal("switched")
	}
}

func TestRun_aRefusedMarkerStopsTheMigrationResumably(t *testing.T) {
	e := newEnv(t)
	e.deps.Dst = markerRefused{e.deps.Dst}
	m := e.start(t)
	if err := Run(context.Background(), e.deps, &m); err == nil {
		t.Fatal("a refused marker must fail the run")
	}
	if m.State != storecfg.MigrationFailed {
		t.Fatalf("state %q", m.State)
	}
	if _, ok, _ := storecfg.ReadPending(e.dir); ok {
		t.Fatal("switched")
	}
}

func TestStart_failsWhenTheRecordCannotBeWritten(t *testing.T) {
	e := newEnv(t)
	e.deps.Dir = filepath.Join(e.dir, "missing", "dir")
	if _, err := Start(e.deps, testLoc, srcID, dstID, Plan{}); err == nil {
		t.Fatal("expected an error")
	}
}

// shortRead delivers fewer bytes than the listing promised.
type shortRead struct{ objstore.Store }

func (s shortRead) Get(ctx context.Context, key string) (io.ReadCloser, error) {
	rc, err := s.Store.Get(ctx, key)
	if err != nil {
		return nil, err
	}
	b, _ := io.ReadAll(rc)
	_ = rc.Close()
	if len(b) > 0 {
		b = b[:len(b)-1]
	}
	return io.NopCloser(bytes.NewReader(b)), nil
}

func TestHashOf_aShortBodyIsAVerificationFailureAndAMissingKeyIsTyped(t *testing.T) {
	e := newEnv(t)
	put(t, e.src, "k", "hello")
	if _, err := e.deps.hashOf(context.Background(), shortRead{e.src}, "k", 5); !errors.Is(err, ErrVerify) {
		t.Fatalf("short: %v", err)
	}
	if _, err := e.deps.hashOf(context.Background(), e.src, "absent", 1); err == nil {
		t.Fatal("a missing key must fail")
	}
}

// pager serves the listing one item at a time; failList fails it.
type pager struct {
	objstore.Store
	failList bool
}

func (p pager) List(ctx context.Context, prefix, tok string, _ int) (objstore.Page, error) {
	if p.failList {
		return objstore.Page{}, errors.New("list refused")
	}
	return p.Store.List(ctx, prefix, tok, 1)
}

func TestBuildPlan_followsPagesAndReportsAListFailure(t *testing.T) {
	e := newEnv(t)
	want, err := BuildPlan(context.Background(), e.deps, srcID)
	if err != nil {
		t.Fatal(err)
	}
	e.deps.Src = pager{Store: e.src}
	got, err := BuildPlan(context.Background(), e.deps, srcID)
	if err != nil || got.Objects != want.Objects || got.Bytes != want.Bytes {
		t.Fatalf("paged plan %+v %v, want %+v", got, err, want)
	}
	e.deps.Src = pager{Store: e.src, failList: true}
	if _, err := BuildPlan(context.Background(), e.deps, srcID); err == nil {
		t.Fatal("a failing listing must fail the plan")
	}
}

package storecfg

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

var loc = Location{Endpoint: "https://s3.example.com", Bucket: "notes2", Region: "us-east-1", PathStyle: true}

func TestPendingRoundTripAndPermissions(t *testing.T) {
	dir := t.TempDir()
	if _, ok, err := ReadPending(dir); ok || err != nil {
		t.Fatalf("empty: %v %v", ok, err)
	}
	want := Pending{Location: loc, StoreID: strings.Repeat("ab", 16), Choice: ChoiceAttach}
	if err := WritePending(dir, want); err != nil {
		t.Fatal(err)
	}
	got, ok, err := ReadPending(dir)
	if err != nil || !ok || got.Location != loc || got.StoreID != want.StoreID || got.Choice != ChoiceAttach {
		t.Fatalf("%+v %v %v", got, ok, err)
	}
	st, _ := os.Stat(filepath.Join(dir, PendingFile))
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", st.Mode())
	}
}

func TestApplyMovesPendingToTheActiveLocationAndId(t *testing.T) {
	dir := t.TempDir()
	if applied, err := Apply(dir, nil); applied || err != nil {
		t.Fatalf("nothing pending: %v %v", applied, err)
	}
	id := strings.Repeat("cd", 16)
	_ = WritePending(dir, Pending{Location: loc, StoreID: id, Choice: ChoiceStartFresh})
	var saved string
	applied, err := Apply(dir, func(s string) error { saved = s; return nil })
	if err != nil || !applied || saved != id {
		t.Fatalf("%v %v saved=%q", applied, err, saved)
	}
	got, ok, err := ReadLocation(dir)
	if err != nil || !ok || got != loc {
		t.Fatalf("location %+v %v %v", got, ok, err)
	}
	if _, ok, _ := ReadPending(dir); ok {
		t.Fatal("pending kept")
	}
}

func TestApplyFailureKeepsPendingSoItRunsAgain(t *testing.T) {
	dir := t.TempDir()
	_ = WritePending(dir, Pending{Location: loc, StoreID: strings.Repeat("cd", 16), Choice: ChoiceAttach})
	if _, err := Apply(dir, func(string) error { return os.ErrPermission }); err == nil {
		t.Fatal("no error")
	}
	if _, ok, _ := ReadPending(dir); !ok {
		t.Fatal("pending lost")
	}
	if applied, err := Apply(dir, func(string) error { return nil }); !applied || err != nil {
		t.Fatalf("retry: %v %v", applied, err)
	}
}

func TestInvalidFilesAreRefused(t *testing.T) {
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, PendingFile), []byte("{"), 0o600)
	if _, _, err := ReadPending(dir); err == nil {
		t.Fatal("corrupt pending accepted")
	}
	_ = os.WriteFile(filepath.Join(dir, LocationFile), []byte(`{"bucket":"b"}`), 0o600)
	if _, _, err := ReadLocation(dir); err == nil {
		t.Fatal("location without endpoint accepted")
	}
	if err := WritePending(dir, Pending{Location: loc, StoreID: "nope", Choice: ChoiceAttach}); err == nil {
		t.Fatal("bad store id accepted")
	}
	if err := WritePending(dir, Pending{Location: loc, StoreID: strings.Repeat("ab", 16), Choice: "other"}); err == nil {
		t.Fatal("bad choice accepted")
	}
}

func TestLocationValidate(t *testing.T) {
	for _, l := range []Location{
		{}, {Endpoint: "ftp://x", Bucket: "b", Region: "r"}, {Endpoint: "https://x", Region: "r"},
		{Endpoint: "https://x", Bucket: "b"}, {Endpoint: "https://u:p@x", Bucket: "b", Region: "r"},
	} {
		if l.Validate() == nil {
			t.Errorf("%+v accepted", l)
		}
	}
	if err := loc.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestClearPendingIsIdempotent(t *testing.T) {
	dir := t.TempDir()
	if err := ClearPending(dir); err != nil {
		t.Fatalf("nothing to clear: %v", err)
	}
	_ = WritePending(dir, Pending{Location: loc, StoreID: strings.Repeat("ab", 16), Choice: ChoiceAttach})
	if err := ClearPending(dir); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := ReadPending(dir); ok {
		t.Fatal("still pending")
	}
}

func TestApplyKeepsTheActiveLocationWhenTheLocationFileCannotBeWritten(t *testing.T) {
	dir := t.TempDir()
	_ = WritePending(dir, Pending{Location: loc, StoreID: strings.Repeat("ab", 16), Choice: ChoiceAttach})
	if err := os.Mkdir(filepath.Join(dir, LocationFile), 0o755); err != nil { // a directory in the way
		t.Fatal(err)
	}
	if applied, err := Apply(dir, func(string) error { return nil }); applied || err == nil {
		t.Fatalf("applied=%v err=%v", applied, err)
	}
	if _, ok, _ := ReadPending(dir); !ok {
		t.Fatal("pending lost")
	}
}

func validMigration() Migration {
	return Migration{
		Dest:  Location{Endpoint: "http://new.example", Bucket: "b", Region: "r"},
		SrcID: "0000000000000000000000000000000a", DstID: "0000000000000000000000000000000b",
		Units: []string{"p:work"}, State: MigrationRunning,
	}
}

func TestMigration_roundTripsAndClears(t *testing.T) {
	dir := t.TempDir()
	if _, ok, err := ReadMigration(dir); ok || err != nil {
		t.Fatalf("%v %v", ok, err)
	}
	m := validMigration()
	m.Cursor, m.Verified = "k", 3
	if err := WriteMigration(dir, m); err != nil {
		t.Fatal(err)
	}
	got, ok, err := ReadMigration(dir)
	if err != nil || !ok || got.Cursor != "k" || got.Verified != 3 || got.UpdatedAt.IsZero() {
		t.Fatalf("%+v %v %v", got, ok, err)
	}
	if err := ClearMigration(dir); err != nil {
		t.Fatal(err)
	}
	if err := ClearMigration(dir); err != nil {
		t.Fatal("clearing twice must be fine")
	}
	if _, ok, _ := ReadMigration(dir); ok {
		t.Fatal("still there")
	}
}

func TestMigration_rejectsInvalidRecords(t *testing.T) {
	bad := []func(*Migration){
		func(m *Migration) { m.State = "x" },
		func(m *Migration) { m.DstID = m.SrcID },
		func(m *Migration) { m.SrcID = "short" },
		func(m *Migration) { m.Unit = 5 },
		func(m *Migration) { m.Dest.Bucket = "" },
	}
	for i, f := range bad {
		m := validMigration()
		f(&m)
		if err := WriteMigration(t.TempDir(), m); err == nil {
			t.Errorf("case %d accepted", i)
		}
	}
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, MigrationFile), []byte("{"), 0o600)
	if _, _, err := ReadMigration(dir); err == nil {
		t.Fatal("garbage accepted")
	}
}

func TestApply_aMigrationEndsWhenItsResultBecomesActive(t *testing.T) {
	dir := t.TempDir()
	m := validMigration()
	m.State = MigrationComplete
	_ = WriteMigration(dir, m)
	_ = WritePending(dir, Pending{Location: m.Dest, StoreID: m.DstID, Choice: ChoiceMigrate})
	var saved string
	if ok, err := Apply(dir, func(id string) error { saved = id; return nil }); !ok || err != nil || saved != m.DstID {
		t.Fatalf("%v %v %q", ok, err, saved)
	}
	if _, ok, _ := ReadMigration(dir); ok {
		t.Fatal("the migration record outlived the switch")
	}
}

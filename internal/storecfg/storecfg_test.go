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

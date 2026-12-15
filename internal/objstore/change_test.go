package objstore_test

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"

	"noteroot/internal/objstore"
)

func put(t *testing.T, st objstore.Store, key, body string) {
	t.Helper()
	if err := st.Put(context.Background(), key, strings.NewReader(body), int64(len(body))); err != nil {
		t.Fatal(err)
	}
}

func TestInspect_classifiesTheTarget(t *testing.T) {
	ctx := context.Background()
	other := strings.Repeat("11", 16)
	mine := strings.Repeat("22", 16)

	empty := newSpy()
	if in, err := objstore.Inspect(ctx, empty, &memID{id: mine}); err != nil || in.State != objstore.StateEmpty {
		t.Fatalf("empty: %+v %v", in, err)
	}

	data := newSpy()
	put(t, data, "x/y/z", "1")
	if in, _ := objstore.Inspect(ctx, data, &memID{id: mine}); in.State != objstore.StateData {
		t.Fatalf("data without marker: %+v", in)
	}

	for _, c := range []struct {
		name   string
		body   string
		local  string
		want   objstore.TargetState
		hasMrk bool
	}{
		{"same", `{"store_id":"` + mine + `","format_version":1}`, mine, objstore.StateSame, true},
		{"other", `{"store_id":"` + other + `","format_version":1}`, mine, objstore.StateOther, true},
		{"no local id", `{"store_id":"` + other + `","format_version":1}`, "", objstore.StateOther, true},
		{"corrupt", `not json`, mine, objstore.StateCorrupt, false},
		{"newer", `{"store_id":"` + other + `","format_version":99}`, mine, objstore.StateUnsupported, false},
	} {
		st := newSpy()
		putMarker(t, st, c.body)
		in, err := objstore.Inspect(ctx, st, &memID{id: c.local})
		if err != nil || in.State != c.want || (in.Marker != nil) != c.hasMrk {
			t.Errorf("%s: %+v %v", c.name, in, err)
		}
		if in.Marker != nil && in.Marker.StoreID == "" {
			t.Errorf("%s: no id", c.name)
		}
	}
}

func TestInspect_writesNothing(t *testing.T) {
	st := newSpy()
	if _, err := objstore.Inspect(context.Background(), st, &memID{}); err != nil {
		t.Fatal(err)
	}
	if w := st.writes(); len(w) != 0 {
		t.Fatalf("writes: %v", w)
	}
}

type getFails struct {
	*opSpy
	err error
}

func (g getFails) Get(context.Context, string) (io.ReadCloser, error) { return nil, g.err }

func TestInspect_storeErrorIsTyped(t *testing.T) {
	_, err := objstore.Inspect(context.Background(), getFails{newSpy(), objstore.ErrAccessDenied}, &memID{})
	if !errors.Is(err, objstore.ErrAccessDenied) {
		t.Fatalf("err = %v", err)
	}
}

func TestStartFresh_createsANewStoreAndLeavesTheOldOneAlone(t *testing.T) {
	ctx := context.Background()
	st, id := newSpy(), &memID{id: strings.Repeat("22", 16)}
	m, err := objstore.StartFresh(ctx, st, id, opts())
	if err != nil {
		t.Fatal(err)
	}
	if id.id != m.StoreID || m.StoreID == strings.Repeat("22", 16) {
		t.Fatalf("local id %q, marker %q", id.id, m.StoreID)
	}
	if w := st.writes(); len(w) != 1 || !strings.Contains(w[0], objstore.MarkerKey) {
		t.Fatalf("writes: %v", w)
	}
}

func TestStartFresh_refusesATargetThatHoldsAnything(t *testing.T) {
	ctx := context.Background()
	for name, setup := range map[string]func(*opSpy){
		"marker": func(s *opSpy) { putMarker(t, s, `{"store_id":"`+strings.Repeat("11", 16)+`","format_version":1}`) },
		"data":   func(s *opSpy) { put(t, s, "a/b", "1") },
	} {
		st, id := newSpy(), &memID{id: strings.Repeat("22", 16)}
		setup(st)
		before := len(st.writes())
		if _, err := objstore.StartFresh(ctx, st, id, opts()); !errors.Is(err, objstore.ErrLocationNotEmpty) {
			t.Errorf("%s: err = %v", name, err)
		}
		if id.id != strings.Repeat("22", 16) || len(st.writes()) != before {
			t.Errorf("%s: something changed (id %q, writes %v)", name, id.id, st.writes())
		}
	}
}

func TestAttach_adoptsTheMarkerWithoutModifyingIt(t *testing.T) {
	ctx := context.Background()
	other := strings.Repeat("11", 16)
	st, id := newSpy(), &memID{id: strings.Repeat("22", 16)}
	putMarker(t, st, `{"store_id":"`+other+`","format_version":1}`)
	before := len(st.writes())
	m, err := objstore.Attach(ctx, st, id)
	if err != nil || m.StoreID != other || id.id != other {
		t.Fatalf("%+v %v id=%q", m, err, id.id)
	}
	if len(st.writes()) != before {
		t.Fatalf("the marker was modified: %v", st.writes())
	}
}

func TestAttach_refusesWhatItCannotAdopt(t *testing.T) {
	ctx := context.Background()
	for name, c := range map[string]struct {
		body string
		want error
	}{
		"none":    {"", objstore.ErrMarkerMissing},
		"corrupt": {"nope", objstore.ErrMarkerCorrupt},
		"newer":   {`{"store_id":"` + strings.Repeat("11", 16) + `","format_version":9}`, objstore.ErrMarkerUnsupported},
	} {
		st, id := newSpy(), &memID{id: strings.Repeat("22", 16)}
		if c.body != "" {
			putMarker(t, st, c.body)
		}
		if _, err := objstore.Attach(ctx, st, id); !errors.Is(err, c.want) || id.id != strings.Repeat("22", 16) {
			t.Errorf("%s: err = %v id = %q", name, err, id.id)
		}
	}
}

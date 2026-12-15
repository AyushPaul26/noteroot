// Package storemigrate copies a NoteRoot object store to a new location in a
// resumable, verified way (#253, ADR 0007). The source is only ever read.
// The copy lives under a new store id; the store marker of the destination is
// written last and the switch is queued (storecfg pending change) only after
// every object was read back and compared (size and sha256). Progress is
// recorded after every verified object, so a killed process carries on
// after the last one without copying a verified object again.
//
// Nothing here logs or returns a key, an endpoint, a bucket or a credential:
// only counts and reason codes.
package storemigrate

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"hash"
	"io"
	"log/slog"
	"regexp"
	"sort"
	"strings"
	"time"

	"noteroot/internal/objstore"
	"noteroot/internal/storecfg"
)

var (
	// ErrVerify: a copied object did not read back the same (size or hash).
	ErrVerify = errors.New("storemigrate: a copied object did not verify")
	// ErrSourceChanged: the source is not the store the migration started from.
	ErrSourceChanged = errors.New("storemigrate: the source is not the store this migration started from")
)

var (
	shaRE     = regexp.MustCompile(`^[0-9a-f]{64}$`)
	storeIDRe = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

const (
	unitRoot   = "r:"
	unitPrefix = "p:"
	unitLegacy = "legacy"
	unitScoped = "scoped:"

	pageSize = 1000
	attempts = 3
	// The estimate assumes this throughput and a per-object overhead; it is
	// shown before the owner confirms and is only a guide.
	estBytesPerSecond   = 8 << 20
	estObjectsPerSecond = 20
)

// Deps are the collaborators of a migration.
type Deps struct {
	Src, Dst objstore.Store
	// Dir is the data directory that holds the migration record.
	Dir string
	// Notebooks lists the registered notebook slugs.
	Notebooks func() []string
	// LiveBlobs returns the attachment shas a notebook references. An error
	// means no scoped copies are made for that notebook (its legacy blobs
	// are still copied verbatim).
	LiveBlobs func(ctx context.Context, slug string) (map[string]bool, error)
	Log       *slog.Logger
	// Now, Sleep and ObjTimeout are for tests; nil/0 mean the clock, a timer
	// and five minutes per object.
	Now        func() time.Time
	Sleep      func(context.Context, time.Duration) error
	ObjTimeout time.Duration
	// Hook runs after each verified object with the number verified so far.
	// An error stops the run (a test's "kill").
	Hook func(verified int64) error
}

func (d Deps) defaults() Deps {
	if d.Log == nil {
		d.Log = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	if d.Now == nil {
		d.Now = time.Now
	}
	if d.Sleep == nil {
		d.Sleep = func(ctx context.Context, dur time.Duration) error {
			t := time.NewTimer(dur)
			defer t.Stop()
			select {
			case <-t.C:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		}
	}
	if d.ObjTimeout <= 0 {
		d.ObjTimeout = 5 * time.Minute
	}
	if d.Notebooks == nil {
		d.Notebooks = func() []string { return nil }
	}
	if d.LiveBlobs == nil {
		d.LiveBlobs = func(context.Context, string) (map[string]bool, error) { return nil, nil }
	}
	return d
}

// NewStoreID makes the id of the destination store.
func NewStoreID() (string, error) {
	var raw [16]byte
	if _, err := io.ReadFull(rand.Reader, raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}

// Plan is what a migration would copy: shown to the owner before confirming.
type Plan struct {
	Units           []string `json:"-"`
	Objects         int64    `json:"objects"`
	Bytes           int64    `json:"bytes"`
	Notebooks       int      `json:"notebooks"`
	EstimateSeconds int64    `json:"estimateSeconds"`
}

func listAll(ctx context.Context, st objstore.Store, prefix string, fn func(objstore.Info) error) error {
	tok := ""
	for {
		p, err := st.List(ctx, prefix, tok, pageSize)
		if err != nil {
			return objstore.Typed(err)
		}
		for _, it := range p.Items {
			if err := fn(it); err != nil {
				return err
			}
		}
		if p.Next == "" {
			return nil
		}
		tok = p.Next
	}
}

// BuildPlan reads the source (listing only) and returns what a migration
// from the store srcID would copy: every object under <srcID>/, every legacy
// bare-sha attachment blob, and a scoped copy of each legacy blob a notebook
// references.
func BuildPlan(ctx context.Context, d Deps, srcID string) (Plan, error) {
	d = d.defaults()
	if !storeIDRe.MatchString(srcID) {
		return Plan{}, errors.New("storemigrate: invalid store id")
	}
	var p Plan
	segs := map[string]bool{}
	root := false
	legacy := map[string]int64{}
	prefix := srcID + "/"
	err := listAll(ctx, d.Src, "", func(it objstore.Info) error {
		switch {
		case strings.HasPrefix(it.Key, prefix):
			rest := strings.TrimPrefix(it.Key, prefix)
			if s, _, ok := strings.Cut(rest, "/"); ok {
				segs[s] = true
			} else {
				root = true
			}
			p.Objects++
			p.Bytes += it.Size
		case shaRE.MatchString(it.Key):
			legacy[it.Key] = it.Size
			p.Objects++
			p.Bytes += it.Size
		}
		return nil
	})
	if err != nil {
		return Plan{}, err
	}
	if root {
		p.Units = append(p.Units, unitRoot)
	}
	names := make([]string, 0, len(segs))
	for s := range segs {
		names = append(names, s)
	}
	sort.Strings(names)
	for _, s := range names {
		p.Units = append(p.Units, unitPrefix+s)
	}
	p.Notebooks = len(names)
	if len(legacy) > 0 {
		p.Units = append(p.Units, unitLegacy)
		slugs := append([]string(nil), d.Notebooks()...)
		sort.Strings(slugs)
		for _, slug := range slugs {
			if _, err := objstore.NewKeyspace(srcID, slug); err != nil {
				continue
			}
			live, err := d.LiveBlobs(ctx, slug)
			if err != nil {
				d.Log.Warn("storemigrate: attachments of a notebook could not be listed; no scoped copies for it")
				continue
			}
			var n int64
			for sha := range live {
				if size, ok := legacy[sha]; ok {
					n++
					p.Bytes += size
				}
			}
			if n > 0 {
				p.Units = append(p.Units, unitScoped+slug)
				p.Objects += n
			}
		}
	}
	p.EstimateSeconds = p.Bytes/estBytesPerSecond + p.Objects/estObjectsPerSecond + 1
	return p, nil
}

// Start records a new migration (state running) and returns it. The caller
// has checked that the destination is empty.
func Start(d Deps, dest storecfg.Location, srcID, dstID string, p Plan) (storecfg.Migration, error) {
	d = d.defaults()
	m := storecfg.Migration{
		Dest: dest, SrcID: srcID, DstID: dstID, Units: p.Units,
		TotalObjects: p.Objects, TotalBytes: p.Bytes,
		State: storecfg.MigrationRunning, StartedAt: d.Now().UTC(),
	}
	if err := storecfg.WriteMigration(d.Dir, m); err != nil {
		return storecfg.Migration{}, err
	}
	return m, nil
}

// reasonOf is the stable code of a failure; it carries no detail.
func reasonOf(err error) string {
	switch {
	case errors.Is(err, ErrVerify):
		return "verify"
	case errors.Is(err, ErrSourceChanged):
		return "source_changed"
	case errors.Is(err, objstore.ErrTimeout):
		return "timeout"
	case errors.Is(err, objstore.ErrAccessDenied):
		return "access_denied"
	case errors.Is(err, objstore.ErrUnavailable):
		return "unavailable"
	}
	return "error"
}

func cancelled(err error) bool {
	return errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded)
}

// Run does the migration (or what is left of it) and updates m and the
// record. It returns nil only when everything is verified and the switch is
// queued. A cancelled context leaves the record running: the next start
// resumes. Any other failure records state failed with a reason code; Run
// can be called again on the same record.
func Run(ctx context.Context, d Deps, m *storecfg.Migration) (err error) {
	d = d.defaults()
	defer func() {
		switch {
		case err == nil:
			m.State, m.Reason = storecfg.MigrationComplete, ""
		case cancelled(err):
			m.State = storecfg.MigrationRunning
			return
		default:
			m.State, m.Reason = storecfg.MigrationFailed, reasonOf(err)
		}
		if serr := storecfg.WriteMigration(d.Dir, *m); serr != nil && err == nil {
			err = serr
		}
	}()
	m.State, m.Reason = storecfg.MigrationRunning, ""
	if err = storecfg.WriteMigration(d.Dir, *m); err != nil {
		return err
	}
	mk, merr := objstore.ReadMarker(ctx, d.Src)
	switch {
	case merr == nil && mk.StoreID == m.SrcID:
	case merr == nil || errors.Is(merr, objstore.ErrMarkerMissing) || errors.Is(merr, objstore.ErrMarkerCorrupt):
		return ErrSourceChanged
	default:
		return objstore.Typed(merr)
	}
	d.Log.Info("storage migration running", "units", len(m.Units), "from_unit", m.Unit, "verified", m.Verified)
	first := true
	for m.Unit < len(m.Units) {
		if err = d.runUnit(ctx, m, m.Units[m.Unit], &first); err != nil {
			return err
		}
		m.Unit++
		m.Cursor = ""
		if err = storecfg.WriteMigration(d.Dir, *m); err != nil {
			return err
		}
	}
	if err = d.reconcile(ctx, m); err != nil {
		return err
	}
	if err = d.finalize(ctx, m); err != nil {
		return err
	}
	d.Log.Info("storage migration complete", "objects", m.Verified, "bytes", m.VerifiedBytes)
	return nil
}

type item struct {
	sortKey, srcKey, dstKey string
	size                    int64
}

// each calls fn for the objects of one unit that come after the cursor, in
// key order.
func (d Deps) each(ctx context.Context, m *storecfg.Migration, unit string, fn func(item) error) error {
	dstOf := func(srcKey string) string { return m.DstID + strings.TrimPrefix(srcKey, m.SrcID) }
	emit := func(it objstore.Info, dst string) error {
		if it.Key <= m.Cursor {
			return nil
		}
		return fn(item{sortKey: it.Key, srcKey: it.Key, dstKey: dst, size: it.Size})
	}
	switch {
	case unit == unitRoot:
		return listAll(ctx, d.Src, m.SrcID+"/", func(it objstore.Info) error {
			if strings.Contains(strings.TrimPrefix(it.Key, m.SrcID+"/"), "/") {
				return nil
			}
			return emit(it, dstOf(it.Key))
		})
	case strings.HasPrefix(unit, unitPrefix):
		return listAll(ctx, d.Src, m.SrcID+"/"+strings.TrimPrefix(unit, unitPrefix)+"/", func(it objstore.Info) error {
			return emit(it, dstOf(it.Key))
		})
	case unit == unitLegacy:
		return listAll(ctx, d.Src, "", func(it objstore.Info) error {
			if !shaRE.MatchString(it.Key) {
				return nil
			}
			return emit(it, it.Key)
		})
	case strings.HasPrefix(unit, unitScoped):
		slug := strings.TrimPrefix(unit, unitScoped)
		ks, err := objstore.NewKeyspace(m.DstID, slug)
		if err != nil {
			return err
		}
		live, err := d.LiveBlobs(ctx, slug)
		if err != nil {
			// the unit was planned, so the references must be readable now
			return objstore.ErrUnavailable
		}
		shas := make([]string, 0, len(live))
		for sha := range live {
			if shaRE.MatchString(sha) {
				shas = append(shas, sha)
			}
		}
		sort.Strings(shas)
		for _, sha := range shas {
			if sha <= m.Cursor {
				continue
			}
			info, err := d.Src.Head(ctx, sha)
			if errors.Is(err, objstore.ErrNotFound) {
				continue
			}
			if err != nil {
				return objstore.Typed(err)
			}
			if err := fn(item{sortKey: sha, srcKey: sha, dstKey: ks.Blob(sha), size: info.Size}); err != nil {
				return err
			}
		}
		return nil
	}
	return errors.New("storemigrate: unknown unit")
}

func (d Deps) runUnit(ctx context.Context, m *storecfg.Migration, unit string, first *bool) error {
	return d.each(ctx, m, unit, func(it item) error {
		if err := d.copyRetry(ctx, it, *first); err != nil {
			return err
		}
		*first = false
		m.Verified++
		m.VerifiedBytes += it.size
		m.Cursor = it.sortKey
		if err := storecfg.WriteMigration(d.Dir, *m); err != nil {
			return err
		}
		if d.Hook != nil {
			return d.Hook(m.Verified)
		}
		return nil
	})
}

func (d Deps) copyRetry(ctx context.Context, it item, precheck bool) error {
	var err error
	for try := 1; try <= attempts; try++ {
		octx, cancel := context.WithTimeout(ctx, d.ObjTimeout)
		err = d.copyVerified(octx, it, precheck)
		cancel()
		if err == nil || ctx.Err() != nil {
			break
		}
		if !errors.Is(err, objstore.ErrUnavailable) && !errors.Is(err, objstore.ErrTimeout) {
			break
		}
		d.Log.Warn("storage migration: an object failed, retrying", "attempt", try, "reason", reasonOf(err))
		if serr := d.Sleep(ctx, time.Duration(try)*time.Second); serr != nil {
			return serr
		}
	}
	return err
}

// meter reads a source object: it hashes it and refuses a body that is not
// exactly the size the listing gave.
type meter struct {
	r        io.Reader
	h        hash.Hash
	want, n  int64
	mismatch bool
}

func (m *meter) Read(p []byte) (int, error) {
	n, err := m.r.Read(p)
	m.h.Write(p[:n])
	m.n += int64(n)
	if m.n > m.want || (err == io.EOF && m.n != m.want) {
		m.mismatch = true
		return n, ErrVerify
	}
	return n, err
}

func (d Deps) hashOf(ctx context.Context, st objstore.Store, key string, size int64) ([]byte, error) {
	rc, err := st.Get(ctx, key)
	if err != nil {
		return nil, objstore.Typed(err)
	}
	defer func() { _ = rc.Close() }()
	mt := &meter{r: rc, h: sha256.New(), want: size}
	if _, err := io.Copy(io.Discard, mt); err != nil {
		if mt.mismatch {
			return nil, ErrVerify
		}
		return nil, objstore.Typed(err)
	}
	return mt.h.Sum(nil), nil
}

// copyVerified copies one object and reads it back from the destination: the
// size and the sha256 of both sides must be equal. With precheck an object
// that is already at the destination with the same size and hash (written
// before a kill, progress not yet recorded) is not written again.
func (d Deps) copyVerified(ctx context.Context, it item, precheck bool) error {
	if precheck {
		if info, err := d.Dst.Head(ctx, it.dstKey); err == nil && info.Size == it.size {
			a, aerr := d.hashOf(ctx, d.Src, it.srcKey, it.size)
			b, berr := d.hashOf(ctx, d.Dst, it.dstKey, it.size)
			if aerr == nil && berr == nil && bytes.Equal(a, b) {
				return nil
			}
		}
	}
	rc, err := d.Src.Get(ctx, it.srcKey)
	if err != nil {
		return objstore.Typed(err)
	}
	defer func() { _ = rc.Close() }()
	mt := &meter{r: rc, h: sha256.New(), want: it.size}
	if err := d.Dst.Put(ctx, it.dstKey, mt, it.size); err != nil {
		if mt.mismatch {
			return ErrVerify
		}
		return objstore.Typed(err)
	}
	if mt.n != it.size {
		return ErrVerify
	}
	info, err := d.Dst.Head(ctx, it.dstKey)
	if err != nil {
		if errors.Is(err, objstore.ErrNotFound) {
			return ErrVerify
		}
		return objstore.Typed(err)
	}
	if info.Size != it.size {
		return ErrVerify
	}
	got, err := d.hashOf(ctx, d.Dst, it.dstKey, it.size)
	if err != nil {
		if errors.Is(err, objstore.ErrNotFound) {
			return ErrVerify
		}
		return err
	}
	if !bytes.Equal(got, mt.h.Sum(nil)) {
		return ErrVerify
	}
	return nil
}

// reconcile closes the gap of a source that kept changing while it was
// copied (a backup shipped, a git bundle): it compares the source and the
// destination listings and copies, with verification, whatever the
// destination lacks or holds in another size, and whatever the source
// changed after the migration started. It fails when the destination still
// differs afterwards.
func (d Deps) reconcile(ctx context.Context, m *storecfg.Migration) error {
	srcPrefix, dstPrefix := m.SrcID+"/", m.DstID+"/"
	src := map[string]objstore.Info{}
	if err := listAll(ctx, d.Src, srcPrefix, func(it objstore.Info) error {
		src[strings.TrimPrefix(it.Key, srcPrefix)] = it
		return nil
	}); err != nil {
		return err
	}
	dst := map[string]objstore.Info{}
	if err := listAll(ctx, d.Dst, dstPrefix, func(it objstore.Info) error {
		dst[strings.TrimPrefix(it.Key, dstPrefix)] = it
		return nil
	}); err != nil {
		return err
	}
	rels := make([]string, 0, len(src))
	for rel := range src {
		rels = append(rels, rel)
	}
	sort.Strings(rels)
	extra := 0
	for _, rel := range rels {
		s := src[rel]
		got, ok := dst[rel]
		if ok && got.Size == s.Size && !s.ModTime.After(m.StartedAt) {
			continue
		}
		extra++
		it := item{srcKey: s.Key, dstKey: dstPrefix + rel, size: s.Size}
		if err := d.copyRetry(ctx, it, false); err != nil {
			return err
		}
	}
	if extra > 0 {
		d.Log.Info("storage migration: objects that changed during the copy were carried over", "objects", extra)
	}
	// the destination must now hold every source object, in the same size
	missing := 0
	err := listAll(ctx, d.Dst, dstPrefix, func(it objstore.Info) error {
		rel := strings.TrimPrefix(it.Key, dstPrefix)
		if s, ok := src[rel]; ok && s.Size == it.Size {
			delete(src, rel)
		}
		return nil
	})
	if err != nil {
		return err
	}
	missing = len(src)
	if missing > 0 {
		d.Log.Error("storage migration: the destination lacks source objects", "objects", missing)
		return ErrVerify
	}
	return nil
}

// finalize writes the destination's marker (the last object) and queues the
// switch. Both are idempotent, so a kill in between is repaired by running
// again.
func (d Deps) finalize(ctx context.Context, m *storecfg.Migration) error {
	have, err := objstore.ReadMarker(ctx, d.Dst)
	switch {
	case err == nil && have.StoreID == m.DstID:
	case errors.Is(err, objstore.ErrMarkerMissing):
		body, merr := json.Marshal(objstore.Marker{StoreID: m.DstID, FormatVersion: objstore.MarkerFormat, CreatedAt: d.Now().UTC()})
		if merr != nil {
			return merr
		}
		if perr := d.Dst.Put(ctx, objstore.MarkerKey, bytes.NewReader(body), int64(len(body))); perr != nil {
			return objstore.Typed(perr)
		}
		if got, rerr := objstore.ReadMarker(ctx, d.Dst); rerr != nil || got.StoreID != m.DstID {
			return ErrVerify
		}
	case err != nil && !errors.Is(err, objstore.ErrMarkerCorrupt) && !errors.Is(err, objstore.ErrMarkerUnsupported):
		return objstore.Typed(err)
	default:
		return ErrVerify // someone else's marker is in the destination
	}
	return storecfg.WritePending(d.Dir, storecfg.Pending{Location: m.Dest, StoreID: m.DstID, Choice: storecfg.ChoiceMigrate})
}

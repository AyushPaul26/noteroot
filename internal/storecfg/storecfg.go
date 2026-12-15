// Package storecfg keeps the owner's choice when the object store location
// changes (#252, ADR 0007). The location is only ever switched at server
// start: the choice is written as a pending change, and Apply (called by
// config.Load) turns it into the active location and the expected store id.
// Credentials never appear here; they stay in the environment.
package storecfg

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

const (
	// LocationFile overrides the S3 endpoint, bucket and region of the
	// environment once the owner changed the location.
	LocationFile = "s3-location.json"
	// PendingFile is a confirmed change that takes effect at the next start.
	PendingFile = "s3-pending.json"
	// StoreIDFile remembers which store this server expects.
	StoreIDFile = "s3-store-id"

	// MigrationFile records a migration to a new location (#253): its plan,
	// progress and state. It outlives restarts so a killed migration resumes.
	MigrationFile = "s3-migration.json"

	ChoiceStartFresh = "start_fresh"
	ChoiceAttach     = "attach"
	ChoiceMigrate    = "migrate"

	MigrationRunning  = "running"
	MigrationFailed   = "failed"
	MigrationComplete = "complete"
)

var storeIDRe = regexp.MustCompile(`^[0-9a-f]{32}$`)

// Location is where the object store lives. No secret belongs here.
type Location struct {
	Endpoint  string `json:"endpoint"`
	Bucket    string `json:"bucket"`
	Region    string `json:"region"`
	PathStyle bool   `json:"pathStyle"`
}

// Validate rejects a location that could not be dialled or that carries
// credentials in its URL.
func (l Location) Validate() error {
	u, err := url.Parse(l.Endpoint)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return errors.New("storecfg: endpoint must be an http(s) URL without credentials")
	}
	if l.Bucket == "" || l.Region == "" {
		return errors.New("storecfg: bucket and region are required")
	}
	return nil
}

// Pending is a confirmed change waiting for the next start.
type Pending struct {
	Location Location  `json:"location"`
	StoreID  string    `json:"storeId"`
	Choice   string    `json:"choice"`
	At       time.Time `json:"at"`
}

func (p Pending) validate() error {
	if err := p.Location.Validate(); err != nil {
		return err
	}
	if !storeIDRe.MatchString(p.StoreID) {
		return errors.New("storecfg: invalid store id")
	}
	if p.Choice != ChoiceStartFresh && p.Choice != ChoiceAttach && p.Choice != ChoiceMigrate {
		return errors.New("storecfg: invalid choice")
	}
	return nil
}

func writeJSON(path string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".storecfg-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	if _, err = tmp.Write(b); err == nil {
		err = tmp.Sync()
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Chmod(tmp.Name(), 0o600)
	}
	if err == nil {
		err = os.Rename(tmp.Name(), path)
	}
	return err
}

func readJSON(path string, v any) (bool, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if err := json.Unmarshal(b, v); err != nil {
		return false, fmt.Errorf("storecfg: %s is unreadable", filepath.Base(path))
	}
	return true, nil
}

// WritePending records a confirmed change for the next start.
func WritePending(dir string, p Pending) error {
	if p.At.IsZero() {
		p.At = time.Now().UTC()
	}
	if err := p.validate(); err != nil {
		return err
	}
	return writeJSON(filepath.Join(dir, PendingFile), p)
}

// ReadPending returns the waiting change, if any.
func ReadPending(dir string) (Pending, bool, error) {
	var p Pending
	ok, err := readJSON(filepath.Join(dir, PendingFile), &p)
	if err != nil || !ok {
		return Pending{}, false, err
	}
	if err := p.validate(); err != nil {
		return Pending{}, false, err
	}
	return p, true, nil
}

// ClearPending cancels a waiting change.
func ClearPending(dir string) error {
	err := os.Remove(filepath.Join(dir, PendingFile))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// ReadLocation returns the active location chosen by the owner, if any.
func ReadLocation(dir string) (Location, bool, error) {
	var l Location
	ok, err := readJSON(filepath.Join(dir, LocationFile), &l)
	if err != nil || !ok {
		return Location{}, false, err
	}
	if err := l.Validate(); err != nil {
		return Location{}, false, err
	}
	return l, true, nil
}

// Apply makes a pending change active: the location file first, then the
// expected store id, then the pending file goes. A failure leaves the
// pending file, so the next start repeats the (idempotent) steps.
func Apply(dir string, saveID func(string) error) (bool, error) {
	p, ok, err := ReadPending(dir)
	if err != nil || !ok {
		return false, err
	}
	if err := writeJSON(filepath.Join(dir, LocationFile), p.Location); err != nil {
		return false, err
	}
	if err := saveID(p.StoreID); err != nil {
		return false, err
	}
	if p.Choice == ChoiceMigrate {
		// the migration is over once its result is the active location
		if err := ClearMigration(dir); err != nil {
			return false, err
		}
	}
	return true, ClearPending(dir)
}

// Migration is the persisted state of a migration to a new location. The
// destination holds the objects under DstID; the source is never changed.
// Units are worked one at a time in order: Unit is the one in progress and
// Cursor the last source key of it that was verified, so a restart carries on
// after it without copying a verified object again.
type Migration struct {
	Dest          Location  `json:"dest"`
	SrcID         string    `json:"srcId"`
	DstID         string    `json:"dstId"`
	Units         []string  `json:"units"`
	Unit          int       `json:"unit"`
	Cursor        string    `json:"cursor"`
	Verified      int64     `json:"verified"`
	VerifiedBytes int64     `json:"verifiedBytes"`
	TotalObjects  int64     `json:"totalObjects"`
	TotalBytes    int64     `json:"totalBytes"`
	State         string    `json:"state"`
	Reason        string    `json:"reason,omitempty"`
	StartedAt     time.Time `json:"startedAt"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

func (m Migration) validate() error {
	if err := m.Dest.Validate(); err != nil {
		return err
	}
	if !storeIDRe.MatchString(m.SrcID) || !storeIDRe.MatchString(m.DstID) || m.SrcID == m.DstID {
		return errors.New("storecfg: invalid store id in migration")
	}
	if m.Unit < 0 || m.Unit > len(m.Units) {
		return errors.New("storecfg: invalid migration progress")
	}
	switch m.State {
	case MigrationRunning, MigrationFailed, MigrationComplete:
	default:
		return errors.New("storecfg: invalid migration state")
	}
	return nil
}

// WriteMigration saves the migration atomically (the file is the record
// resume relies on).
func WriteMigration(dir string, m Migration) error {
	m.UpdatedAt = time.Now().UTC()
	if err := m.validate(); err != nil {
		return err
	}
	return writeJSON(filepath.Join(dir, MigrationFile), m)
}

// ReadMigration returns the recorded migration, if any.
func ReadMigration(dir string) (Migration, bool, error) {
	var m Migration
	ok, err := readJSON(filepath.Join(dir, MigrationFile), &m)
	if err != nil || !ok {
		return Migration{}, false, err
	}
	if err := m.validate(); err != nil {
		return Migration{}, false, err
	}
	return m, true, nil
}

// ClearMigration forgets the migration (cancelled, or applied).
func ClearMigration(dir string) error {
	err := os.Remove(filepath.Join(dir, MigrationFile))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

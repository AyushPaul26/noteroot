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

	ChoiceStartFresh = "start_fresh"
	ChoiceAttach     = "attach"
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
	if p.Choice != ChoiceStartFresh && p.Choice != ChoiceAttach {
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
	return true, ClearPending(dir)
}

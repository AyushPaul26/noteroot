package objstore

import (
	"context"
	"errors"
)

// ErrLocationNotEmpty: starting fresh needs a location that holds nothing at
// all, so an existing store or stray data is never mixed with a new one.
var ErrLocationNotEmpty = errors.New("objstore: the new location is not empty")

// TargetState is what a candidate location holds, as seen by the owner who
// is about to change the storage configuration (ADR 0007).
type TargetState string

const (
	// StateEmpty: no marker and no objects. Start fresh is possible.
	StateEmpty TargetState = "empty"
	// StateData: objects but no marker. Neither start fresh nor attach.
	StateData TargetState = "data"
	// StateSame: the marker is the store this server already remembers.
	StateSame TargetState = "same"
	// StateOther: a valid marker of another store (or none is remembered).
	// Attach is possible.
	StateOther TargetState = "other"
	// StateCorrupt: the marker exists but cannot be understood.
	StateCorrupt TargetState = "corrupt"
	// StateUnsupported: the marker was written by a newer format.
	StateUnsupported TargetState = "unsupported"
)

// Inspection is the read-only answer of Inspect. Marker is set only for a
// valid marker.
type Inspection struct {
	State  TargetState
	Marker *Marker
}

// Inspect classifies a candidate location without writing anything.
func Inspect(ctx context.Context, st Store, local Identity) (Inspection, error) {
	have, err := local.Load()
	if err != nil {
		return Inspection{}, err
	}
	m, err := ReadMarker(ctx, st)
	switch {
	case errors.Is(err, ErrMarkerMissing):
		page, lerr := st.List(ctx, "", "", 1)
		if lerr != nil {
			return Inspection{}, Typed(lerr)
		}
		if len(page.Items) > 0 {
			return Inspection{State: StateData}, nil
		}
		return Inspection{State: StateEmpty}, nil
	case errors.Is(err, ErrMarkerCorrupt):
		return Inspection{State: StateCorrupt}, nil
	case errors.Is(err, ErrMarkerUnsupported):
		return Inspection{State: StateUnsupported}, nil
	case err != nil:
		return Inspection{}, err
	}
	if m.StoreID == have {
		return Inspection{State: StateSame, Marker: &m}, nil
	}
	return Inspection{State: StateOther, Marker: &m}, nil
}

// StartFresh creates a new store at an empty location and remembers its id.
// Nothing at the previous location is touched.
func StartFresh(ctx context.Context, st Store, local Identity, opt ResolveOptions) (Marker, error) {
	in, err := Inspect(ctx, st, local)
	if err != nil {
		return Marker{}, err
	}
	if in.State != StateEmpty {
		return Marker{}, ErrLocationNotEmpty
	}
	m, err := createMarker(ctx, st, opt)
	if err != nil {
		return Marker{}, refuse(ctx, err)
	}
	if err := local.Save(m.StoreID); err != nil {
		return Marker{}, err
	}
	return m, nil
}

// Attach adopts the store whose valid marker the location holds: the marker
// is not modified, only the id this server expects changes.
func Attach(ctx context.Context, st Store, local Identity) (Marker, error) {
	m, err := ReadMarker(ctx, st)
	if err != nil {
		return Marker{}, refuse(ctx, err)
	}
	if err := local.Save(m.StoreID); err != nil {
		return Marker{}, err
	}
	return m, nil
}

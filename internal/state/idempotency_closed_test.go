package state

import (
	"context"
	"testing"
	"time"
)

func TestIdempotency_errorsOnAClosedDatabase(t *testing.T) {
	ctx := context.Background()
	db := openIdem(t)
	_ = db.Close()
	if _, _, err := db.IdemGet(ctx, "k", time.Hour); err == nil {
		t.Error("IdemGet: no error")
	}
	if err := db.IdemPut(ctx, "k", IdemResult{Fingerprint: "f", Status: 200}); err == nil {
		t.Error("IdemPut: no error")
	}
	if _, err := db.IdemPrune(ctx, time.Hour); err == nil {
		t.Error("IdemPrune: no error")
	}
}

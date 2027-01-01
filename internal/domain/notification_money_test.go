package domain

import (
	"math"
	"testing"
)

func TestNotificationUSDIsDecimalNotFloat(t *testing.T) {
	got, err := NormalizeUSDThreshold("20.1")
	if err != nil || got != "20.100000" {
		t.Fatalf("got=%q err=%v", got, err)
	}
	if cmp, err := CompareUSD("19.999999", "20.000000"); err != nil || cmp >= 0 {
		t.Fatalf("decimal compare cmp=%d err=%v", cmp, err)
	}
	if cmp, _ := CompareUSD("20.000000", "20.000000"); cmp != 0 {
		t.Fatalf("equal amounts must compare zero, got %d", cmp)
	}
	for _, bad := range []string{"", "-0.1", "NaN", "1e2", "20.1234567", "abc"} {
		if _, err := NormalizeUSDThreshold(bad); err == nil {
			t.Fatalf("bad threshold %q accepted", bad)
		}
	}
}

func TestNotificationSnapshotBalanceUnknownIsNotZero(t *testing.T) {
	if got := FormatSnapshotBalanceUSD(nil); got != nil {
		t.Fatalf("nil balance must remain unknown, got %v", *got)
	}
	nan, inf := math.NaN(), math.Inf(1)
	if FormatSnapshotBalanceUSD(&nan) != nil || FormatSnapshotBalanceUSD(&inf) != nil {
		t.Fatal("non-finite balance must remain unknown")
	}
	zero := 0.0
	got := FormatSnapshotBalanceUSD(&zero)
	if got == nil || *got != "0.000000" {
		t.Fatalf("real zero must stay zero: %v", got)
	}
}

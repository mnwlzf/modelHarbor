package domain

import (
	"testing"
	"time"
)

func TestParseRoutingWindow(t *testing.T) {
	cases := []struct {
		raw  string
		want RoutingWindow
		ok   bool
	}{
		{"", RoutingWindow7d, true},
		{"7d", RoutingWindow7d, true},
		{"30d", RoutingWindow30d, true},
		{"all", RoutingWindowAll, true},
		{"24h", "", false},
		{"7D", "", false},
	}
	for _, tc := range cases {
		got, ok := ParseRoutingWindow(tc.raw)
		if got != tc.want || ok != tc.ok {
			t.Errorf("ParseRoutingWindow(%q) = (%q, %v), want (%q, %v)", tc.raw, got, ok, tc.want, tc.ok)
		}
	}
}

func TestRoutingWindowStart(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 123456789, time.UTC)
	for _, tc := range []struct {
		window  RoutingWindow
		bounded bool
		offset  time.Duration
	}{
		{RoutingWindow7d, true, -7 * 24 * time.Hour},
		{RoutingWindow30d, true, -30 * 24 * time.Hour},
		{RoutingWindowAll, false, 0},
	} {
		got, bounded := tc.window.Start(now)
		if bounded != tc.bounded {
			t.Errorf("%s bounded = %v, want %v", tc.window, bounded, tc.bounded)
		}
		if tc.bounded && !got.Equal(now.Add(tc.offset)) {
			t.Errorf("%s start = %v, want %v", tc.window, got, now.Add(tc.offset))
		}
		if !tc.bounded && !got.IsZero() {
			t.Errorf("%s start = %v, want zero", tc.window, got)
		}
	}
}

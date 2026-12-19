package profit

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestValidateDSN(t *testing.T) {
	valid := []string{
		"postgres://report@db.example/downstream",
		"postgresql://report:p%40ss@[::1]:5433/sub2api?sslmode=disable&connect_timeout=2",
		"postgres://report@db_internal/sub2api?sslmode=verify-full",
	}
	for _, dsn := range valid {
		if !ValidateDSN(dsn) {
			t.Errorf("expected valid DSN: %s", dsn)
		}
	}
	invalid := []string{
		"", "host=localhost user=report dbname=sub2api", "https://report@db/sub2api",
		"postgres://db/sub2api", "postgres://report@/sub2api", "postgres://report@db/", "postgres://report@db/a%2Fb",
		"postgres://report@db:0/sub2api", "postgres://report@db:65536/sub2api", "postgres://report@db:/sub2api",
		"postgres://report@db,other/sub2api", "postgres://report@db/sub2api#fragment",
		"postgres://report@db/sub2api?host=other", "postgres://report@db/sub2api?%68ost=other",
		"postgres://report@db/sub2api?database=other", "postgres://report@db/sub2api?service=default",
		"postgres://report@db/sub2api?passfile=secrets", "postgres://report@db/sub2api?sslrootcert=secrets",
		"postgres://report@db/sub2api?options=overrides", "postgres://report@db/sub2api?search_path=overrides",
		"postgres://report@db/sub2api?sslmode=prefer", "postgres://report@db/sub2api?sslmode=disable&sslmode=require",
		"postgres://report@db/sub2api?sslmode=require;host=other", "postgres://report@db/sub2api?connect_timeout=11",
		"postgres://report@db/sub2api?connect_timeout=0", "postgres://report@db/sub2api?sslmode=%zz",
	}
	for _, dsn := range invalid {
		if ValidateDSN(dsn) {
			t.Errorf("accepted invalid DSN: %s", dsn)
		}
	}
}

func TestBuildDSNFromStructuredFields(t *testing.T) {
	parts := ConnectionParts{
		Host: "db.example", Port: 5433, Database: "sub2api",
		Username: "report", Password: "p@ss:/?# 字",
		SSLMode: "require", ConnectTimeoutSeconds: 2,
	}
	dsn, err := BuildDSN(parts)
	if err != nil {
		t.Fatal(err)
	}
	if !ValidateDSN(dsn) {
		t.Fatalf("built DSN is not valid: %s", dsn)
	}
	if strings.Contains(dsn, "p@ss") || !strings.Contains(dsn, "sslmode=require") {
		t.Fatalf("unexpected built DSN: %s", dsn)
	}
	got, ok := ConnectionPartsFromDSN(dsn)
	if !ok || got != parts {
		t.Fatalf("round trip = %+v, %v; want %+v", got, ok, parts)
	}

	// Defaults match the connection defaults applied when the DSN is opened.
	dsn, err = BuildDSN(ConnectionParts{Host: "db", Database: "sub2api", Username: "report"})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{":5432/", "sslmode=verify-full", "connect_timeout=5"} {
		if !strings.Contains(dsn, want) {
			t.Fatalf("defaults missing %q from %s", want, dsn)
		}
	}
	got, ok = ConnectionPartsFromDSN(dsn)
	if !ok || got.Port != 5432 || got.SSLMode != "verify-full" || got.ConnectTimeoutSeconds != 5 {
		t.Fatalf("defaults did not decode: %+v", got)
	}
}

func TestBuildDSNRejectsInvalidFields(t *testing.T) {
	base := ConnectionParts{Host: "db.example", Database: "sub2api", Username: "report"}
	cases := []ConnectionParts{
		{Host: "", Database: "sub2api", Username: "report"},
		{Host: "db.example", Database: "", Username: "report"},
		{Host: "db.example", Database: "sub2api", Username: ""},
		{Host: "db example", Database: "sub2api", Username: "report"},
		{Host: "db.example", Database: "a/b", Username: "report"},
	}
	for i, c := range cases {
		if _, err := BuildDSN(c); err == nil {
			t.Errorf("case %d accepted invalid fields: %+v", i, c)
		}
	}
	for _, modify := range []func(*ConnectionParts){
		func(p *ConnectionParts) { p.Port = -1 },
		func(p *ConnectionParts) { p.Port = 65536 },
		func(p *ConnectionParts) { p.ConnectTimeoutSeconds = 11 },
		func(p *ConnectionParts) { p.SSLMode = "prefer" },
	} {
		c := base
		modify(&c)
		if _, err := BuildDSN(c); err == nil {
			t.Errorf("accepted invalid field: %+v", c)
		}
	}
}

func TestConnectionPartsFromLegacyDSN(t *testing.T) {
	parts, ok := ConnectionPartsFromDSN("postgresql://report:p%40ss@[::1]:5433/sub2api?sslmode=disable&connect_timeout=2")
	if !ok {
		t.Fatal("valid DSN was not decoded")
	}
	want := ConnectionParts{
		Host: "::1", Port: 5433, Database: "sub2api", Username: "report",
		Password: "p@ss", SSLMode: "disable", ConnectTimeoutSeconds: 2,
	}
	if parts != want {
		t.Fatalf("decoded = %+v, want %+v", parts, want)
	}
	parts, ok = ConnectionPartsFromDSN("postgres://report@db/sub2api")
	if !ok || parts.Port != 5432 || parts.SSLMode != "verify-full" || parts.ConnectTimeoutSeconds != 5 {
		t.Fatalf("previous defaults not shown: %+v", parts)
	}
}

func TestRevenueConnectionDoesNotInheritOverrides(t *testing.T) {
	t.Setenv("PGSERVICE", "")
	t.Setenv("PGHOST", "other")
	t.Setenv("PGPORT", "6000")
	t.Setenv("PGDATABASE", "other")
	t.Setenv("PGUSER", "other")
	t.Setenv("PGPASSWORD", "not-the-url-password")
	t.Setenv("PGSSLMODE", "disable")
	t.Setenv("PGSSLROOTCERT", "file-that-does-not-exist")
	t.Setenv("PGSSLKEY", "file-that-does-not-exist")
	t.Setenv("PGSSLNEGOTIATION", "direct")
	t.Setenv("PGOPTIONS", "-c search_path=other")
	c, err := revenueConnConfig("postgres://report@db/sub2api")
	if err != nil {
		t.Fatal(err)
	}
	if c.Host != "db" || c.Port != 5432 || c.User != "report" || c.Database != "sub2api" || c.Password != "" {
		t.Fatal("driver inherited a target or credential from the environment")
	}
	if c.TLSConfig == nil || c.TLSConfig.InsecureSkipVerify || len(c.Fallbacks) != 0 || c.SSLNegotiation != "postgres" {
		t.Fatal("driver did not use the application's TLS defaults")
	}
	if _, found := c.RuntimeParams["options"]; found || c.RuntimeParams["search_path"] != "pg_catalog" {
		t.Fatal("driver inherited session options")
	}
	t.Setenv("PGSERVICE", "should-not-be-read")
	if c, err := revenueConnConfig("postgres://report@db/sub2api"); c != nil || err != errRevenueDSN {
		t.Fatal("driver service override was not rejected")
	}
}

func TestRevenueInvalidConfigurationDoesNotExposeDSN(t *testing.T) {
	const secret = "should-not-be-exposed"
	start := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	rows, err := LoadRevenue(context.Background(), "postgres://report:"+secret+"@db/sub2api?host=other", start, start.AddDate(0, 0, 1), time.UTC)
	if rows != nil || err == nil || strings.Contains(err.Error(), secret) {
		t.Fatal("invalid configuration did not return a redacted error")
	}
	if rows, err := LoadRevenue(context.Background(), "", start, start, time.UTC); rows != nil || err != errRevenueRange {
		t.Fatal("empty range was not rejected")
	}
}

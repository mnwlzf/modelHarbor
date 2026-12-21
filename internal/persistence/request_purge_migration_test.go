package persistence

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
)

// FR-UI-028 / MH-SPEC-10 §2.3: an existing database without the cleanup retention columns
// must gain them idempotently, keep old rows, and backfill billing_pending.key_id from the
// still-present request before any cleanup can delete that request.
func TestPurgeSchemaMigrationOnLegacyDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy-purge.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open legacy database: %v", err)
	}
	legacy := `
CREATE TABLE downstream_keys (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	key_hash   TEXT NOT NULL UNIQUE,
	policy     TEXT NOT NULL,
	secret     TEXT,
	created_at TEXT NOT NULL
);
CREATE TABLE proxy_requests (
	id             INTEGER PRIMARY KEY AUTOINCREMENT,
	key_id         INTEGER,
	route_id       INTEGER,
	started_at     TEXT NOT NULL,
	status         TEXT NOT NULL,
	reserved_micro INTEGER,
	settled_micro  INTEGER,
	data           TEXT NOT NULL
);
CREATE TABLE billing_pending (
	request_id  INTEGER NOT NULL,
	sequence    INTEGER NOT NULL,
	account_id  INTEGER NOT NULL DEFAULT 0,
	site_id     INTEGER NOT NULL DEFAULT 0,
	token_id    INTEGER NOT NULL DEFAULT 0,
	origin      TEXT NOT NULL DEFAULT '',
	upstream_id TEXT NOT NULL DEFAULT '',
	model       TEXT NOT NULL DEFAULT '',
	day         TEXT NOT NULL DEFAULT '',
	queued_at   TEXT NOT NULL,
	started_at  TEXT NOT NULL DEFAULT '',
	status      TEXT NOT NULL DEFAULT 'pending',
	billing     TEXT NOT NULL DEFAULT '{}',
	matched_at  TEXT,
	PRIMARY KEY (request_id, sequence)
);
INSERT INTO downstream_keys(id,key_hash,policy,created_at) VALUES(5,'legacy-hash','{"name":"legacy-key"}','2026-12-18T00:00:00Z');
INSERT INTO proxy_requests(id,key_id,started_at,status,data) VALUES(42,5,'2026-12-19T00:00:00Z','succeeded','{}');
INSERT INTO billing_pending(request_id,sequence,account_id,token_id,upstream_id,model,day,queued_at,started_at,status)
VALUES(42,1,7,11,'client:legacy','legacy-model','2026-12-19','2026-12-19T00:00:01Z','2026-12-19T00:00:00Z','pending');
`
	if _, err := raw.Exec(legacy); err != nil {
		raw.Close()
		t.Fatalf("create legacy schema: %v", err)
	}
	if err := raw.Close(); err != nil {
		t.Fatalf("close legacy database: %v", err)
	}

	store, err := Open(path)
	if err != nil {
		t.Fatalf("open migrated database: %v", err)
	}
	for table, columns := range map[string][]string{
		"billing_pending": {"key_id"},
		"downstream_keys": {"committed_offset_micro", "last_used_at"},
	} {
		for _, column := range columns {
			var found int
			if err := store.db.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('`+table+`') WHERE name=?`, column).Scan(&found); err != nil || found != 1 {
				t.Fatalf("column %s.%s was not added by migration: found=%d err=%v", table, column, found, err)
			}
		}
	}
	var keyID, offset int64
	var lastUsed string
	if err := store.db.QueryRow(`SELECT key_id FROM billing_pending WHERE request_id=42 AND sequence=1`).Scan(&keyID); err != nil {
		t.Fatalf("read migrated billing_pending.key_id: %v", err)
	}
	if keyID != 5 {
		t.Fatalf("billing_pending.key_id backfill = %d, want 5", keyID)
	}
	if err := store.db.QueryRow(`SELECT committed_offset_micro,last_used_at FROM downstream_keys WHERE id=5`).Scan(&offset, &lastUsed); err != nil {
		t.Fatalf("read migrated downstream_keys retention columns: %v", err)
	}
	if offset != 0 || lastUsed != "" {
		t.Fatalf("legacy key defaults = offset %d lastUsed %q, want 0/empty", offset, lastUsed)
	}

	// Cleanup after migration deletes only the request log; attribution stays in billing.
	result, err := store.PurgeRequestLogs(context.Background(), nil)
	if err != nil {
		t.Fatalf("purge after migration: %v", err)
	}
	if result.DeletedRequests != 1 || result.RetainedBillingRequests != 1 {
		t.Fatalf("purge after migration = %+v, want 1 deleted / 1 retained billing request", result)
	}
	if err := store.db.QueryRow(`SELECT key_id FROM billing_pending WHERE request_id=42 AND sequence=1`).Scan(&keyID); err != nil || keyID != 5 {
		t.Fatalf("billing key attribution after purge = %d, %v; want 5", keyID, err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("close migrated database: %v", err)
	}

	again, err := Open(path)
	if err != nil {
		t.Fatalf("second open should be idempotent: %v", err)
	}
	defer again.Close()
	if err := again.db.QueryRow(`SELECT key_id FROM billing_pending WHERE request_id=42 AND sequence=1`).Scan(&keyID); err != nil || keyID != 5 {
		t.Fatalf("key attribution after reopen = %d, %v; want 5", keyID, err)
	}
}

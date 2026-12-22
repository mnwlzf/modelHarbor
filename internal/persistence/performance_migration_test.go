package persistence

import (
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

// 旧库的文本时间含 .999xxx 毫秒时，在同一事务里先补虚拟列再建索引可能生成
// 偏移 1ms 的索引项；性能迁移必须 REINDEX 并保持可重复启动。
func TestPerformanceMigrationRebuildsVirtualIndexes(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := raw.Exec(`
		CREATE TABLE token_log_rates (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			token_id INTEGER NOT NULL,
			rate TEXT NOT NULL,
			occurred_at TEXT NOT NULL,
			matched_at TEXT NOT NULL,
			request_id INTEGER NOT NULL DEFAULT 0
		);
		INSERT INTO token_log_rates(token_id,rate,occurred_at,matched_at,request_id)
		VALUES(1,'0.1','2026-12-21T06:54:26.999986675Z','2026-12-21T06:55:00Z',1);
	`); err != nil {
		raw.Close()
		t.Fatal(err)
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	var check string
	if err := store.db.QueryRow(`PRAGMA integrity_check`).Scan(&check); err != nil {
		t.Fatal(err)
	}
	if check != "ok" {
		t.Fatalf("integrity_check = %q, want ok", check)
	}
	var n int
	if err := store.db.QueryRow(`
		SELECT COUNT(*) FROM token_log_rates INDEXED BY idx_token_log_rates_token_ms_id
		WHERE occurred_at_ms >= ?`, time.Date(2026, 12, 21, 6, 54, 26, 0, time.UTC).UnixMilli()).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("indexed rows = %d, want 1", n)
	}

	// 二次启动命中迁移守卫且仍保持索引完整。
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if err := store.db.QueryRow(`PRAGMA integrity_check`).Scan(&check); err != nil {
		t.Fatal(err)
	}
	if check != "ok" {
		t.Fatalf("integrity_check after reopen = %q, want ok", check)
	}
}

func TestPerformanceMigrationReplacesFloatingMillisColumns(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy-round.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := raw.Exec(`
		CREATE TABLE token_log_rates (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			token_id INTEGER NOT NULL,
			rate TEXT NOT NULL,
			occurred_at TEXT NOT NULL,
			matched_at TEXT NOT NULL,
			request_id INTEGER NOT NULL DEFAULT 0,
			occurred_at_ms INTEGER GENERATED ALWAYS AS
				(CAST(ROUND((julianday(occurred_at)-2440587.5)*86400000.0) AS INTEGER)) VIRTUAL
		);
		INSERT INTO token_log_rates(token_id,rate,occurred_at,matched_at,request_id)
		VALUES(1,'0.1','2026-12-21T06:54:26.999986675Z','2026-12-21T06:55:00Z',1);
		CREATE INDEX idx_token_log_rates_token_ms_id
			ON token_log_rates(token_id, occurred_at_ms DESC, id DESC);
	`); err != nil {
		raw.Close()
		t.Fatal(err)
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	want := time.Date(2026, 12, 21, 6, 54, 26, 999986675, time.UTC).UnixMilli()
	var got int64
	if err := store.db.QueryRow(`SELECT occurred_at_ms FROM token_log_rates WHERE id=1`).Scan(&got); err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("occurred_at_ms = %d, want UnixMilli %d", got, want)
	}
	var check string
	if err := store.db.QueryRow(`PRAGMA integrity_check`).Scan(&check); err != nil {
		t.Fatal(err)
	}
	if check != "ok" {
		t.Fatalf("integrity_check = %q, want ok", check)
	}
}

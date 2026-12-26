package persistence

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// TestProbeV2SchemaNewDatabase 覆盖 FR-POOL-050/051/052/053 新库 schema：
// origin_reads 预算列 + 索引、probes offset/paused、conversion paused、transport_failures 表。
func TestProbeV2SchemaNewDatabase(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()

	columns := map[string][]string{
		"model_pool_origin_reads": {
			"account_id", "budget_account_id", "token_id", "work_kind", "model", "protocol",
			"client_protocol", "state", "round_id", "borrowed",
		},
		"model_pool_probes":             {"stagger_offset_seconds", "auto_retry_paused"},
		"model_pool_conversion_probes":  {"auto_retry_paused"},
		"model_pool_transport_failures": {"id", "site_id", "account_id", "at", "error_code", "at_ms"},
	}
	for table, names := range columns {
		for _, name := range names {
			var found int
			if err := store.db.QueryRow(
				`SELECT COUNT(*) FROM pragma_table_xinfo('`+table+`') WHERE name=?`, name).Scan(&found); err != nil {
				t.Fatalf("table_xinfo %s.%s: %v", table, name, err)
			}
			if found != 1 {
				t.Fatalf("%s.%s missing from new schema", table, name)
			}
		}
	}
	for _, idx := range []string{
		"idx_pool_origin_reads_account_kind_state_ms",
		"idx_pool_origin_reads_budget_account_kind_state_ms",
		"idx_transport_failures_site_at_ms",
		"idx_pool_origin_reads_origin_kind_ms",
	} {
		var found int
		if err := store.db.QueryRow(
			`SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name=?`, idx).Scan(&found); err != nil {
			t.Fatalf("sqlite_master index %s: %v", idx, err)
		}
		if found != 1 {
			t.Fatalf("index %s missing from new schema", idx)
		}
	}

	// 旧调用 AddOriginRead 只写旧列：新列取默认（state='sent'，其余 0/''）。
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	if err := store.AddOriginRead(ctx, "site:1", "probe", now, 1); err != nil {
		t.Fatalf("add origin read: %v", err)
	}
	var (
		accountID, budgetAccountID, tokenID, borrowed int64
		workKind, model, protocol, clientProtocol     string
		state, roundID                                string
	)
	if err := store.db.QueryRowContext(ctx, `
		SELECT account_id, budget_account_id, token_id, work_kind, model, protocol,
		       client_protocol, state, round_id, borrowed
		FROM model_pool_origin_reads ORDER BY id DESC LIMIT 1`).
		Scan(&accountID, &budgetAccountID, &tokenID, &workKind, &model, &protocol,
			&clientProtocol, &state, &roundID, &borrowed); err != nil {
		t.Fatalf("scan default origin read: %v", err)
	}
	if accountID != 0 || budgetAccountID != 0 || tokenID != 0 || workKind != "" || model != "" ||
		protocol != "" || clientProtocol != "" || state != probeBudgetStateSent || roundID != "" || borrowed != 0 {
		t.Fatalf("legacy AddOriginRead defaults = %d/%d/%d/%q/%q/%q/%q/%q/%q/%d, want zero/zero/sent",
			accountID, budgetAccountID, tokenID, workKind, model, protocol, clientProtocol, state, roundID, borrowed)
	}

	// 原生 SQL 插入（不走 UpsertProbe 的零值写入）：新列默认 offset=-1、paused=0。
	if _, err := store.db.ExecContext(ctx,
		`INSERT INTO model_pool_probes(token_id, model, protocol) VALUES(?,?,?)`,
		token.ID, "defaults", domain.ProtocolChat); err != nil {
		t.Fatalf("insert default probe: %v", err)
	}
	def, err := store.GetProbe(ctx, token.ID, "defaults", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get default probe: %v", err)
	}
	if def.StaggerOffsetSeconds != -1 || def.AutoRetryPaused {
		t.Fatalf("probe defaults = offset %d paused %v, want -1/false", def.StaggerOffsetSeconds, def.AutoRetryPaused)
	}

	// 转换探测新列默认 0。
	if _, err := store.db.ExecContext(ctx, `
		INSERT INTO model_pool_conversion_probes(token_id, model, client_protocol, upstream_protocol)
		VALUES(?,?,?,?)`, token.ID, "m", domain.ProtocolChat, domain.ProtocolMessages); err != nil {
		t.Fatalf("insert default conversion probe: %v", err)
	}
	convs, err := store.ListConversionProbesByToken(ctx, token.ID)
	if err != nil || len(convs) != 1 {
		t.Fatalf("list conversion probes = %+v err=%v", convs, err)
	}
	if convs[0].AutoRetryPaused {
		t.Fatalf("conversion probe default paused = true")
	}

	// transport_failures.at_ms 虚拟列可查询，并按 since 计数。
	if err := store.AddTransportFailure(ctx, 1, 2, now, "transport_timeout"); err != nil {
		t.Fatalf("add transport failure: %v", err)
	}
	var atMS int64
	if err := store.db.QueryRowContext(ctx,
		`SELECT at_ms FROM model_pool_transport_failures WHERE site_id=1 AND account_id=2`).Scan(&atMS); err != nil {
		t.Fatalf("read transport failure at_ms: %v", err)
	}
	if atMS != now.UnixMilli() {
		t.Fatalf("transport failure at_ms = %d, want %d", atMS, now.UnixMilli())
	}
}

// TestProbeV2MigratesLegacyDatabase 覆盖旧库（无 v2 列/表）Open 时的幂等迁移：
// 补列、默认值、新表、索引，保留旧行且新列不篡改旧数据。
func TestProbeV2MigratesLegacyDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy-probe-v1.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open legacy: %v", err)
	}
	legacy := `
CREATE TABLE sites (
	id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
	platform TEXT NOT NULL CHECK (platform IN ('sub2api','new-api')),
	base_url TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
	options TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
CREATE TABLE accounts (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	site_id INTEGER NOT NULL, name TEXT NOT NULL, credential TEXT NOT NULL,
	enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
	UNIQUE (site_id, name)
);
CREATE TABLE account_tokens (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	account_id INTEGER NOT NULL, name TEXT NOT NULL, credential TEXT NOT NULL,
	enabled INTEGER NOT NULL DEFAULT 1, is_default INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL, UNIQUE (account_id, name)
);
CREATE TABLE model_pool_probes (
	token_id INTEGER NOT NULL, model TEXT NOT NULL, protocol TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'pending', owner TEXT NOT NULL DEFAULT 'active',
	tested_at TEXT, valid_until TEXT, due_at TEXT, next_at TEXT,
	error_code TEXT, failure_class TEXT, http_status INTEGER NOT NULL DEFAULT 0,
	fail_count INTEGER NOT NULL DEFAULT 0, last_event_id INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (token_id, model, protocol)
);
CREATE TABLE model_pool_conversion_probes (
	token_id INTEGER NOT NULL, model TEXT NOT NULL, client_protocol TEXT NOT NULL,
	upstream_protocol TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
	tested_at TEXT, next_at TEXT, fail_count INTEGER NOT NULL DEFAULT 0, error_code TEXT,
	PRIMARY KEY (token_id, model, client_protocol, upstream_protocol)
);
CREATE TABLE model_pool_origin_reads (
	id INTEGER PRIMARY KEY AUTOINCREMENT, origin TEXT NOT NULL, at TEXT NOT NULL,
	kind TEXT NOT NULL, request_count INTEGER NOT NULL DEFAULT 1,
	at_ms INTEGER GENERATED ALWAYS AS (CAST(strftime('%s', substr(at,1,19)) AS INTEGER)*1000 + CAST(substr(CASE WHEN instr(at,'.')>0 THEN replace(substr(at,instr(at,'.')+1,3),'Z','') ELSE '' END || '000',1,3) AS INTEGER)) VIRTUAL
);
INSERT INTO sites(id,name,platform,base_url,enabled,options,created_at)
VALUES(1,'legacy-site','sub2api','https://up.example.com',1,'{}','2026-12-20T00:00:00Z');
INSERT INTO accounts(id,site_id,name,credential,enabled,created_at)
VALUES(7,1,'legacy-account','cipher',1,'2026-12-20T00:00:00Z');
INSERT INTO account_tokens(id,account_id,name,credential,enabled,is_default,created_at)
VALUES(11,7,'legacy-key','cipher',1,0,'2026-12-20T00:00:00Z');
INSERT INTO model_pool_probes(token_id,model,protocol,status,owner,tested_at,valid_until,due_at,next_at,http_status,fail_count)
VALUES(11,'legacy-model','chat','passed','active','2026-12-26T12:00:00Z','2026-12-27T12:00:00Z','2026-12-27T04:00:00Z','2026-12-27T04:00:00Z',200,0);
INSERT INTO model_pool_conversion_probes(token_id,model,client_protocol,upstream_protocol,status,fail_count)
VALUES(11,'legacy-model','chat','messages','failed',2);
INSERT INTO model_pool_origin_reads(origin,at,kind,request_count)
VALUES('site:1','2026-12-26T12:00:00Z','probe',3);
`
	if _, err := raw.Exec(legacy); err != nil {
		raw.Close()
		t.Fatalf("create legacy schema: %v", err)
	}
	if err := raw.Close(); err != nil {
		t.Fatalf("close legacy: %v", err)
	}

	store, err := Open(path)
	if err != nil {
		t.Fatalf("Open migrated db: %v", err)
	}
	ctx := context.Background()

	// 新表存在且 transport_failures.at_ms 可用。
	if err := store.AddTransportFailure(ctx, 1, 7, time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC), "x"); err != nil {
		t.Fatalf("transport failures table missing after migration: %v", err)
	}

	// 旧 probe 行：offset=-1、paused=0，其余字段保留。
	probe, err := store.GetProbe(ctx, 11, "legacy-model", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get migrated probe: %v", err)
	}
	if probe.Status != domain.ProbePassed || probe.StaggerOffsetSeconds != -1 || probe.AutoRetryPaused {
		t.Fatalf("migrated probe = %+v, want passed/offset -1/not paused", probe)
	}
	if probe.TestedAt == nil || !probe.TestedAt.Equal(time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)) {
		t.Fatalf("migrated probe tested_at = %v", probe.TestedAt)
	}

	// 旧转换行：auto_retry_paused 默认 0。
	convs, err := store.ListConversionProbesByToken(ctx, 11)
	if err != nil || len(convs) != 1 {
		t.Fatalf("migrated conversion probes = %+v err=%v", convs, err)
	}
	if convs[0].AutoRetryPaused || convs[0].FailCount != 2 {
		t.Fatalf("migrated conversion probe = %+v, want paused=false failCount=2", convs[0])
	}

	// 旧 origin_reads 行：新列取默认，仍计入旧口径与站点用量。
	var accountID, budgetAccountID, tokenID, borrowed int64
	var state string
	if err := store.db.QueryRowContext(ctx, `
		SELECT account_id, budget_account_id, token_id, state, borrowed
		FROM model_pool_origin_reads WHERE origin='site:1'`).
		Scan(&accountID, &budgetAccountID, &tokenID, &state, &borrowed); err != nil {
		t.Fatalf("scan migrated origin read: %v", err)
	}
	if accountID != 0 || budgetAccountID != 0 || tokenID != 0 || state != probeBudgetStateSent || borrowed != 0 {
		t.Fatalf("migrated origin read defaults = %d/%d/%d/%q/%d", accountID, budgetAccountID, tokenID, state, borrowed)
	}
	n, err := store.CountOriginReads(ctx, "site:1", "probe", time.Date(2026, 12, 26, 0, 0, 0, 0, time.UTC))
	if err != nil || n != 3 {
		t.Fatalf("legacy origin read count = %d err=%v, want 3", n, err)
	}
	usage, err := store.ListSiteProbeUsage(ctx, time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC))
	if err != nil || len(usage) != 1 || usage[0].HourUsed != 3 {
		t.Fatalf("site probe usage after migration = %+v err=%v", usage, err)
	}

	// 新索引存在。
	for _, idx := range []string{
		"idx_pool_origin_reads_account_kind_state_ms",
		"idx_pool_origin_reads_budget_account_kind_state_ms",
		"idx_transport_failures_site_at_ms",
	} {
		var found int
		if err := store.db.QueryRow(
			`SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name=?`, idx).Scan(&found); err != nil {
			t.Fatalf("index lookup %s: %v", idx, err)
		}
		if found != 1 {
			t.Fatalf("index %s missing after legacy migration", idx)
		}
	}

	// 幂等：再次 Open 不报错，且默认值不被改写。
	store.Close()
	again, err := Open(path)
	if err != nil {
		t.Fatalf("second Open should be idempotent: %v", err)
	}
	defer again.Close()
	probe2, err := again.GetProbe(ctx, 11, "legacy-model", domain.ProtocolChat)
	if err != nil || probe2.StaggerOffsetSeconds != -1 || probe2.AutoRetryPaused {
		t.Fatalf("probe after second Open = %+v err=%v", probe2, err)
	}
}

// Package persistence 提供 SQLite（WAL）存储：单写连接、显式事务、幂等迁移。
// 需求编号见 MH-SPEC-09 NFR-REL-001/002/004 与 MH-SPEC-10 §2。
package persistence

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"

	"modelharbor/internal/secure"
)

var (
	ErrNotFound          = errors.New("not found")
	ErrVersionConflict   = errors.New("version conflict")
	ErrDuplicate         = errors.New("duplicate record")
	ErrStorage           = errors.New("storage error")
	ErrKeyStateConflict  = errors.New("key state conflict")
	ErrSecretUnavailable = errors.New("secret unavailable")
	ErrRateLimited       = errors.New("rate limited")
)

// Store 是唯一的持久化入口。同一数据目录只允许单进程（NFR-REL-005）。
type Store struct {
	db                     *sql.DB
	path                   string
	vault                  *secure.Vault
	billingFirstReadJitter time.Duration // set at startup before workers start
	// businessLocation 是业务时区（NFR-COMPAT-001）：只用于生成面向人的通知文本，
	// 存储仍为 UTC。启动时由 app.Build 注入；未注入时回落 UTC。
	businessLocation *time.Location
	// budgetMu 串行化 FR-POOL-050/051 的"读计数→算自留→选来源→插入 reserved 行"。
	// SQLite 单写连接本身串行写，但读-算-写跨多条语句仍需进程内互斥才能避免超发。
	budgetMu sync.Mutex
}

// SetBusinessLocation 注入业务时区（NFR-COMPAT-001）：余额通知里的快照时间按业务时区展示。
// 必须在 worker 启动前调用；nil 视为 UTC。
func (s *Store) SetBusinessLocation(loc *time.Location) {
	s.businessLocation = loc
}

func (s *Store) businessLoc() *time.Location {
	if s.businessLocation == nil {
		return time.UTC
	}
	return s.businessLocation
}

// SetBillingFirstReadJitter configures the startup fallback before work begins.
func (s *Store) SetBillingFirstReadJitter(jitter time.Duration) {
	s.billingFirstReadJitter = jitter
}

// SetVault 注入主密钥加解密能力（M4）：会话 Refresh Token 托管、Key 导入与凭证轮换
// 需要在持久层内完成加密/解密与常量时间比对。app.Build 与测试助手必须调用；
// 未注入时相关方法返回明确错误，而不是落明文。
func (s *Store) SetVault(v *secure.Vault) { s.vault = v }

// encrypt / decrypt 是持久层内部的加解密入口；未注入主密钥时报错（FR-UP-021）。
func (s *Store) encrypt(plain string) (string, error) {
	if plain == "" {
		return "", nil
	}
	if s.vault == nil {
		return "", fmt.Errorf("主密钥未配置")
	}
	return s.vault.Encrypt(plain)
}

func (s *Store) decrypt(cipher string) (string, error) {
	if cipher == "" {
		return "", nil
	}
	if s.vault == nil {
		return "", fmt.Errorf("主密钥未配置")
	}
	return s.vault.Decrypt(cipher)
}

func Open(path string) (*Store, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	// SQLite 单写连接；所有读写串行化，避免长查询阻塞写入导致的 database is locked。
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;`); err != nil {
		db.Close()
		return nil, fmt.Errorf("configure database: %w", err)
	}
	s := &Store{db: db, path: path}
	if err := s.migrate(context.Background()); err != nil {
		db.Close()
		return nil, err
	}
	// FR-POOL-037 的历史归并保留：启动时只按大小写/空白归一合并存量路由与渠道；
	// DEC-042 起不再读取全局映射，Key 级映射也不改写路由目录。
	if err := s.ReconcileModelNames(context.Background()); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) migrate(ctx context.Context) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin migration: %w", err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, schemaV1); err != nil {
		return fmt.Errorf("apply schema: %w", err)
	}
	// M2：旧库的 model_pool_probe_events 缺少探测计费列，按列幂等补齐后再建索引。
	// M3：再补 client_protocol（转换探测事件记录客户端协议，原生事件为空串）。
	if err := ensureColumns(ctx, tx, "model_pool_probe_events", []columnDef{
		{"account_id", "INTEGER NOT NULL DEFAULT 0"},
		{"external_id", "TEXT NOT NULL DEFAULT ''"},
		{"cost_usd", "TEXT"},
		{"rate_multiplier", "TEXT"},
		{"cost_source", "TEXT NOT NULL DEFAULT ''"},
		{"input_tokens", "INTEGER"},
		{"output_tokens", "INTEGER"},
		{"cache_read_tokens", "INTEGER"},
		{"cache_write_tokens", "INTEGER"},
		{"client_protocol", "TEXT NOT NULL DEFAULT ''"},
	}); err != nil {
		return fmt.Errorf("migrate probe billing columns: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS idx_probe_events_billing ON model_pool_probe_events(account_id, external_id)`); err != nil {
		return fmt.Errorf("create probe billing index: %w", err)
	}
	// FR-BILL-016/037: copy historical probe events into the durable cost-fact table
	// before the probe-event retention job can delete them; live events are mirrored
	// by the triggers created in schemaV1.
	if err := migrateProbeCostFacts(ctx, tx); err != nil {
		return fmt.Errorf("migrate probe cost facts: %w", err)
	}
	// M4（docs/plan-m4.md §2）：管理面闭环的旧库补列；全部幂等，旧行取默认值。
	// account_sessions 由 schemaV1 的 CREATE TABLE IF NOT EXISTS 新建；唯一索引见 schema.go。
	if err := ensureColumns(ctx, tx, "accounts", []columnDef{
		{"management_epoch", "INTEGER NOT NULL DEFAULT 0"},
	}); err != nil {
		return fmt.Errorf("migrate account management epoch: %w", err)
	}
	if err := ensureColumns(ctx, tx, "account_tokens", []columnDef{
		{"upstream_id", "INTEGER NOT NULL DEFAULT 0"},
	}); err != nil {
		return fmt.Errorf("migrate token upstream id: %w", err)
	}
	if err := ensureColumns(ctx, tx, "billing_pending", []columnDef{
		{"account_epoch", "INTEGER NOT NULL DEFAULT 0"},
		{"key_id", "INTEGER NOT NULL DEFAULT 0"},
		{"finished_day", "TEXT NOT NULL DEFAULT ''"},
	}); err != nil {
		return fmt.Errorf("migrate billing pending epoch: %w", err)
	}
	if err := ensureColumns(ctx, tx, "billing_matches", []columnDef{
		{"account_epoch", "INTEGER NOT NULL DEFAULT 0"},
	}); err != nil {
		return fmt.Errorf("migrate billing matches epoch: %w", err)
	}
	if err := ensureColumns(ctx, tx, "billing_tasks", []columnDef{
		{"account_epoch", "INTEGER NOT NULL DEFAULT 0"},
		{"tail_time", "TEXT NOT NULL DEFAULT ''"},
		{"tail_id", "INTEGER NOT NULL DEFAULT 0"},
		{"lookback", "INTEGER NOT NULL DEFAULT 0"},
		{"no_progress_reads", "INTEGER NOT NULL DEFAULT 0"},
		{"checkpoint_missing_reads", "INTEGER NOT NULL DEFAULT 0"},
	}); err != nil {
		return fmt.Errorf("migrate billing task scan progress: %w", err)
	}
	// FR-BILL-038：回填明细遥测补充本次读取后的游标结果列；旧遥测行取默认 0/''，
	// 读取侧把 next_page<=0 与空时间渲染为 null（不伪造未知数据）。
	if err := ensureColumns(ctx, tx, "billing_read_telemetry", []columnDef{
		{"next_page", "INTEGER NOT NULL DEFAULT 0"},
		{"scan_count", "INTEGER NOT NULL DEFAULT 0"},
		{"checkpoint_hit", "INTEGER NOT NULL DEFAULT 0"},
		{"approximate", "INTEGER NOT NULL DEFAULT 0"},
		{"checkpoint_id", "INTEGER NOT NULL DEFAULT 0"},
		{"checkpoint_time", "TEXT NOT NULL DEFAULT ''"},
		{"next_at", "TEXT NOT NULL DEFAULT ''"},
	}); err != nil {
		return fmt.Errorf("migrate billing read telemetry cursor columns: %w", err)
	}
	// FR-BILL-011 / DEC-030：默认页大小从 20 升到 50。只升级从未保存过
	// billing_options 的账号（显式保存过的 20/50/100 不动），并按页大小变更语义
	// 重置这些账号的任务游标。守卫保证只执行一次。
	if err := migrateBillingDefaultPageSize(ctx, tx); err != nil {
		return fmt.Errorf("migrate billing default page size: %w", err)
	}
	// FR-BILL-005：旧版本 lookback 终态缺陷可能在存量库留下 page>1 且 lookback=1 的僵死
	// 任务。一次性把这些行放回“页 1 重新开始新一轮”（保留 checkpoint 与账目/审计），
	// 守卫写入同一事务，重复启动或重跑谓词均不会再次重置。
	if err := migrateBillingStuckLookbackV1(ctx, tx); err != nil {
		return fmt.Errorf("migrate stuck billing lookback tasks: %w", err)
	}
	// FR-BILL-002/004/005/016：任务 model 改为网关实际发往上游的原始拼写（usage 过滤区分
	// 大小写）。一次性为存量数据补上缺失的原始拼写任务（只 INSERT，不改旧小写任务），
	// 包括历史尝试的 upstreamModel 与大小写 probe 事件；守卫幂等。
	if err := migrateBillingQuerySpellingTasksV1(ctx, tx); err != nil {
		return fmt.Errorf("migrate billing query spelling tasks: %w", err)
	}
	// FR-BILL-003：v5 账号日任务基线；只新建 billing_day_tasks，旧模型任务保留回滚。
	if err := migrateBillingDayTasksV1(ctx, tx); err != nil {
		return fmt.Errorf("migrate billing day tasks: %w", err)
	}
	// FR-UI-028: 请求日志可被人工清理，账单必须独立保留 Key 归属；旧行从仍存在的请求回填。
	if err := ensureColumns(ctx, tx, "downstream_keys", []columnDef{
		{"committed_offset_micro", "INTEGER NOT NULL DEFAULT 0"},
		{"last_used_at", "TEXT NOT NULL DEFAULT ''"},
	}); err != nil {
		return fmt.Errorf("migrate downstream key log-cleanup retention columns: %w", err)
	}
	// FR-QQ-009：旧库的 QQ 机器人设置补大模型被动回复列；新表 qqbot_ai_replies /
	// qqbot_ai_messages 由 schemaV1 的 CREATE TABLE IF NOT EXISTS 建出。
	if err := ensureColumns(ctx, tx, "qqbot_settings", []columnDef{
		{"llm_enabled", "INTEGER NOT NULL DEFAULT 0"},
		{"llm_base_url", "TEXT NOT NULL DEFAULT ''"},
		{"llm_key_source", "TEXT NOT NULL DEFAULT 'downstream'"},
		{"llm_downstream_key_id", "INTEGER NOT NULL DEFAULT 0"},
		{"llm_api_key", "TEXT NOT NULL DEFAULT ''"},
		{"llm_default_model", "TEXT NOT NULL DEFAULT ''"},
		{"llm_history_turns", "INTEGER NOT NULL DEFAULT 6"},
	}); err != nil {
		return fmt.Errorf("migrate qqbot llm settings columns: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE billing_pending
		SET key_id = COALESCE((SELECT r.key_id FROM proxy_requests r WHERE r.id = billing_pending.request_id), 0)
		WHERE key_id = 0`); err != nil {
		return fmt.Errorf("backfill billing pending key attribution: %w", err)
	}
	// FR-POOL-038（DEC-014）：旧库的 model_pool_probes 补 owner 列；旧行默认 active，
	// 其中仍为 pending 的行由 modelpool.Maintain 收养进首探队列。
	// FR-POOL-052/053：同时补错峰偏移与自动重试暂停；旧行 offset=-1 表示"待铺开"，
	// 不改变旧 due_at/valid_until，由 BackfillStaggerSchedules 一次性补齐。
	if err := ensureColumns(ctx, tx, "model_pool_probes", []columnDef{
		{"owner", "TEXT NOT NULL DEFAULT 'active'"},
		{"stagger_offset_seconds", "INTEGER NOT NULL DEFAULT -1"},
		{"auto_retry_paused", "INTEGER NOT NULL DEFAULT 0"},
	}); err != nil {
		return fmt.Errorf("migrate probe owner: %w", err)
	}
	if err := ensureColumns(ctx, tx, "model_pool_conversion_probes", []columnDef{
		{"auto_retry_paused", "INTEGER NOT NULL DEFAULT 0"},
	}); err != nil {
		return fmt.Errorf("migrate conversion probe pause: %w", err)
	}
	// FR-POOL-050/051：账号预算账列。旧行默认 account_id=0、state='sent'，
	// 即只计入站点总用量、不计入任何账号的 usedOwn；AddOriginRead 旧调用保持兼容。
	if err := ensureColumns(ctx, tx, "model_pool_origin_reads", []columnDef{
		{"account_id", "INTEGER NOT NULL DEFAULT 0"},
		{"budget_account_id", "INTEGER NOT NULL DEFAULT 0"},
		{"token_id", "INTEGER NOT NULL DEFAULT 0"},
		{"work_kind", "TEXT NOT NULL DEFAULT ''"},
		{"model", "TEXT NOT NULL DEFAULT ''"},
		{"protocol", "TEXT NOT NULL DEFAULT ''"},
		{"client_protocol", "TEXT NOT NULL DEFAULT ''"},
		{"state", "TEXT NOT NULL DEFAULT 'sent'"},
		{"round_id", "TEXT NOT NULL DEFAULT ''"},
		{"borrowed", "INTEGER NOT NULL DEFAULT 0"},
	}); err != nil {
		return fmt.Errorf("migrate origin read budget columns: %w", err)
	}
	// 新表 model_pool_transport_failures 已由 schemaV1 建出；这里再幂等补 at_ms，
	// 兼容未来旧结构/手工建表的库。
	if err := ensureColumns(ctx, tx, "model_pool_transport_failures", []columnDef{
		{"at_ms", "INTEGER GENERATED ALWAYS AS (CAST(strftime('%s', substr(at,1,19)) AS INTEGER)*1000 + CAST(substr(CASE WHEN instr(at,'.')>0 THEN replace(substr(at,instr(at,'.')+1,3),'Z','') ELSE '' END || '000',1,3) AS INTEGER)) VIRTUAL"},
	}); err != nil {
		return fmt.Errorf("migrate transport failure millis column: %w", err)
	}
	// FR-POOL-043：探测决策从仅记 Key 级原因扩展到可追溯到具体模型/协议与是否执行。
	if err := ensureColumns(ctx, tx, "model_pool_probe_decisions", []columnDef{
		{"model", "TEXT NOT NULL DEFAULT ''"},
		{"protocol", "TEXT NOT NULL DEFAULT ''"},
		{"client_protocol", "TEXT NOT NULL DEFAULT ''"},
		{"selected", "INTEGER NOT NULL DEFAULT 0"},
		{"slack_ms", "INTEGER"},
	}); err != nil {
		return fmt.Errorf("migrate probe decision details: %w", err)
	}
	// 热路径时间与请求筛选字段由 SQLite 虚拟生成列维护：旧库只需补列，无需逐行回填，
	// 文本时间仍是唯一事实源（NFR-REL-002 / MH-SPEC-10 §2.3）。
	// 毫秒列必须用整数拼接计算：julianday()*86400000 的浮点舍入在 CLI 与内嵌
	// SQLite 实现间可能差 1 毫秒，不能用作持久索引键。
	const millisExpr = "INTEGER GENERATED ALWAYS AS (CAST(strftime('%s', substr(at,1,19)) AS INTEGER)*1000 + CAST(substr(CASE WHEN instr(at,'.')>0 THEN replace(substr(at,instr(at,'.')+1,3),'Z','') ELSE '' END || '000',1,3) AS INTEGER)) VIRTUAL"
	for _, table := range []string{"model_pool_probe_decisions", "model_pool_probe_events",
		"model_pool_first_reads", "model_pool_origin_reads", "model_pool_transport_failures"} {
		if err := ensureColumns(ctx, tx, table, []columnDef{{"at_ms", millisExpr}}); err != nil {
			return fmt.Errorf("migrate %s millis column: %w", table, err)
		}
	}
	if err := ensureColumns(ctx, tx, "token_log_rates", []columnDef{
		{"occurred_at_ms", "INTEGER GENERATED ALWAYS AS (CAST(strftime('%s', substr(occurred_at,1,19)) AS INTEGER)*1000 + CAST(substr(CASE WHEN instr(occurred_at,'.')>0 THEN replace(substr(occurred_at,instr(occurred_at,'.')+1,3),'Z','') ELSE '' END || '000',1,3) AS INTEGER)) VIRTUAL"},
	}); err != nil {
		return fmt.Errorf("migrate token log rate millis column: %w", err)
	}
	if err := ensureColumns(ctx, tx, "proxy_requests", []columnDef{
		{"started_at_ms", "INTEGER GENERATED ALWAYS AS (CAST(strftime('%s', substr(started_at,1,19)) AS INTEGER)*1000 + CAST(substr(CASE WHEN instr(started_at,'.')>0 THEN replace(substr(started_at,instr(started_at,'.')+1,3),'Z','') ELSE '' END || '000',1,3) AS INTEGER)) VIRTUAL"},
		{"model_norm", "TEXT GENERATED ALWAYS AS (lower(trim(COALESCE(json_extract(data,'$.model'),'')))) VIRTUAL"},
		{"switched", "INTEGER GENERATED ALWAYS AS (CASE WHEN json_type(data,'$.attempts')='array' AND json_array_length(data,'$.attempts')>1 THEN 1 ELSE 0 END) VIRTUAL"},
		{"usage_known", "INTEGER GENERATED ALWAYS AS (CASE WHEN json_type(data,'$.usage.promptTokens') IN ('integer','real') AND json_type(data,'$.usage.completionTokens') IN ('integer','real') THEN 1 ELSE 0 END) VIRTUAL"},
		{"prompt_tokens", "INTEGER GENERATED ALWAYS AS (CASE WHEN json_type(data,'$.usage.promptTokens') IN ('integer','real') THEN CAST(json_extract(data,'$.usage.promptTokens') AS INTEGER) ELSE 0 END) VIRTUAL"},
		{"completion_tokens", "INTEGER GENERATED ALWAYS AS (CASE WHEN json_type(data,'$.usage.completionTokens') IN ('integer','real') THEN CAST(json_extract(data,'$.usage.completionTokens') AS INTEGER) ELSE 0 END) VIRTUAL"},
		{"duration_ms", "INTEGER GENERATED ALWAYS AS (COALESCE(CAST(json_extract(data,'$.durationMs') AS INTEGER),0)) VIRTUAL"},
	}); err != nil {
		return fmt.Errorf("migrate request query columns: %w", err)
	}
	millisRebuilt, err := migrateIntegerMillisColumns(ctx, tx)
	if err != nil {
		return fmt.Errorf("migrate integer millisecond columns: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS idx_account_tokens_upstream ON account_tokens(account_id, upstream_id)`); err != nil {
		return fmt.Errorf("create token upstream index: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS idx_billing_pending_epoch ON billing_pending(account_id, account_epoch, status)`); err != nil {
		return fmt.Errorf("create billing pending epoch index: %w", err)
	}
	// 查询计划需要的复合索引全部走幂等迁移；仅补列后会随之创建，不依赖新库建表顺序。
	for _, stmt := range []string{
		`CREATE INDEX IF NOT EXISTS idx_billing_matches_account_external_epoch
			ON billing_matches(account_id, external_id, account_epoch)`,
		`CREATE INDEX IF NOT EXISTS idx_billing_matches_matched_at ON billing_matches(matched_at)`,
		`CREATE INDEX IF NOT EXISTS idx_billing_pending_queued_at ON billing_pending(queued_at)`,
		`CREATE INDEX IF NOT EXISTS idx_billing_reads_at ON billing_reads(at)`,
		`CREATE INDEX IF NOT EXISTS idx_billing_pending_due_lookup
			ON billing_pending(account_id, status, lower(model), day)`,
		`CREATE INDEX IF NOT EXISTS idx_probe_decisions_at_ms_id
			ON model_pool_probe_decisions(at_ms DESC, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_probe_decisions_token_at_ms_id
			ON model_pool_probe_decisions(token_id, at_ms DESC, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_probe_events_at_ms_id
			ON model_pool_probe_events(at_ms DESC, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_probe_events_token_at_ms_id
			ON model_pool_probe_events(token_id, at_ms DESC, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_probe_events_token_id
			ON model_pool_probe_events(token_id, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_probe_events_recent_native
			ON model_pool_probe_events(token_id, model, protocol, at_ms DESC, id DESC)
			WHERE COALESCE(client_protocol, '') = ''`,
		`CREATE INDEX IF NOT EXISTS idx_probe_events_unmatched_billing
			ON model_pool_probe_events(cost_source, account_id, external_id)`,
		`CREATE INDEX IF NOT EXISTS idx_first_reads_origin_kind_ms
			ON model_pool_first_reads(origin, kind, at_ms)`,
		`CREATE INDEX IF NOT EXISTS idx_pool_origin_reads_origin_kind_ms
			ON model_pool_origin_reads(origin, kind, at_ms)`,
		// FR-POOL-050/051：预算账按使用方/额度来源聚合滚动窗口。
		`CREATE INDEX IF NOT EXISTS idx_pool_origin_reads_account_kind_state_ms
			ON model_pool_origin_reads(account_id, kind, state, at_ms)`,
		`CREATE INDEX IF NOT EXISTS idx_pool_origin_reads_budget_account_kind_state_ms
			ON model_pool_origin_reads(budget_account_id, kind, state, at_ms)`,
		`CREATE INDEX IF NOT EXISTS idx_transport_failures_site_at_ms
			ON model_pool_transport_failures(site_id, at_ms)`,
		`CREATE INDEX IF NOT EXISTS idx_proxy_requests_key_started_ms_id
			ON proxy_requests(key_id, started_at_ms DESC, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_proxy_requests_started_ms_id
			ON proxy_requests(started_at_ms DESC, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_proxy_requests_status_id
			ON proxy_requests(status, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_proxy_requests_key_id_id
			ON proxy_requests(key_id, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_proxy_requests_key_micros
			ON proxy_requests(key_id, settled_micro, reserved_micro)`,
		`CREATE INDEX IF NOT EXISTS idx_proxy_requests_model_norm_id
			ON proxy_requests(model_norm, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_proxy_requests_switched_id
			ON proxy_requests(switched, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_token_log_rates_token_ms_id
			ON token_log_rates(token_id, occurred_at_ms DESC, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_proxy_attempts_channel_request
			ON proxy_attempts(channel_id, request_id)`,
		`CREATE INDEX IF NOT EXISTS idx_gateway_cooldowns_until ON gateway_cooldowns(until_at)`,
	} {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return fmt.Errorf("create performance index: %w", err)
		}
	}
	// 旧表在同一迁移事务中先 ADD VIRTUAL 列再建索引时，部分恰好向上取整的毫秒
	// 旧行可能写入偏差 1ms 的索引键（表值正确，索引查找不一致）。一次性 REINDEX
	// 让索引按虚拟列重新取值；守卫避免每次启动重建全部索引。
	var reindexed int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM schema_migrations WHERE name='perf_indexes_reindex_v2'`).Scan(&reindexed); err != nil {
		return fmt.Errorf("check performance index migration: %w", err)
	}
	if reindexed == 0 || millisRebuilt {
		if _, err := tx.ExecContext(ctx, `REINDEX`); err != nil {
			return fmt.Errorf("reindex performance columns: %w", err)
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO schema_migrations(name, applied_at) VALUES('perf_indexes_reindex_v2', ?)
			 ON CONFLICT(name) DO NOTHING`, nowString()); err != nil {
			return fmt.Errorf("record performance index migration: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO schema_migrations(name, applied_at) VALUES('v1', ?) ON CONFLICT(name) DO NOTHING`,
		nowString()); err != nil {
		return fmt.Errorf("record migration: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit migration: %w", err)
	}
	return nil
}

// Ping 用于 /healthz（NFR-OPS-001）。
func (s *Store) Ping(ctx context.Context) error { return s.db.PingContext(ctx) }

// ----------------------------- 小工具 -----------------------------

func nowString() string { return FormatTime(time.Now()) }

// FormatTime 统一 UTC RFC3339Nano；API 层再转本地展示。
func FormatTime(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }

func parseTime(raw string) time.Time {
	if raw == "" {
		return time.Time{}
	}
	t, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return time.Time{}
	}
	return t
}

func parseTimePtr(raw sql.NullString) *time.Time {
	if !raw.Valid || raw.String == "" {
		return nil
	}
	t := parseTime(raw.String)
	if t.IsZero() {
		return nil
	}
	return &t
}

func nullTime(t *time.Time) any {
	if t == nil || t.IsZero() {
		return nil
	}
	return FormatTime(*t)
}

func nullInt64(v *int64) any {
	if v == nil {
		return nil
	}
	return *v
}

func ptrInt64(v int64) *int64 { return &v }

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func intBool(v int) bool { return v != 0 }

func jsonString(v any) string {
	if v == nil {
		return "{}"
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return "{}"
	}
	return string(raw)
}

func decodeJSON(raw string, out any) error {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	return json.Unmarshal([]byte(raw), out)
}

// bumpCatalogFromWrite 用于目录相关写操作：递增版本，让 catalog 快照立即失效。
// 失败不掩盖主操作错误（版本号是优化，TTL 30s 兜底）。
func (s *Store) bumpCatalogFromWrite(ctx context.Context) {
	_, _ = s.BumpCatalog(ctx)
}

// BumpCatalog 递增目录版本；任何影响目录的写操作都必须调用（FR-DK-010 / NFR-PERF-003）。
func (s *Store) BumpCatalog(ctx context.Context) (int64, error) {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO identity_sequences(name, value) VALUES('catalog_version', 1)
		ON CONFLICT(name) DO UPDATE SET value = value + 1`)
	if err != nil {
		return 0, wrap("bump catalog", err)
	}
	return s.CatalogVersion(ctx)
}

func (s *Store) CatalogVersion(ctx context.Context) (int64, error) {
	var v int64
	err := s.db.QueryRowContext(ctx,
		`SELECT value FROM identity_sequences WHERE name='catalog_version'`).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, wrap("read catalog version", err)
	}
	return v, nil
}

func wrap(op string, err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if strings.Contains(strings.ToLower(err.Error()), "unique constraint") {
		return fmt.Errorf("%w: %v", ErrDuplicate, err)
	}
	return fmt.Errorf("%s: %w", op, err)
}

// columnDef 是幂等加列所需的最小描述（列名 + 列定义）。
type columnDef struct {
	Name       string
	Definition string
}

// ensureColumns 在事务内按 PRAGMA table_info 补齐缺失列；只做 ADD COLUMN，不重建表
// （MH-SPEC-10 §2.3 / NFR-REL-002）。表名与列定义只能来自代码常量，不拼接外部输入。
func ensureColumns(ctx context.Context, tx *sql.Tx, table string, columns []columnDef) error {
	// table_xinfo 与 table_info 的区别是包含生成列/隐藏列；虚拟生成列不会出现在
	// table_info 中，若按它判断会重复 ADD COLUMN（SQLite 返回 duplicate column name）。
	rows, err := tx.QueryContext(ctx, `PRAGMA table_xinfo(`+table+`)`)
	if err != nil {
		return err
	}
	existing := map[string]bool{}
	for rows.Next() {
		var cid int
		var name, ctype string
		var notNull, pk, hidden int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &ctype, &notNull, &dflt, &pk, &hidden); err != nil {
			rows.Close()
			return err
		}
		existing[strings.ToLower(name)] = true
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	for _, col := range columns {
		if existing[strings.ToLower(col.Name)] {
			continue
		}
		if _, err := tx.ExecContext(ctx, `ALTER TABLE `+table+` ADD COLUMN `+col.Name+` `+col.Definition); err != nil {
			return fmt.Errorf("add column %s.%s: %w", table, col.Name, err)
		}
	}
	return nil
}

func execAffected(res sql.Result, err error) error {
	if err != nil {
		return wrap("exec", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return wrap("rows affected", err)
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

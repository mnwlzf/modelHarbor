package persistence

// schemaV1 是重写实现的首版 schema（M0 主链路）。新列一律 ALTER TABLE ADD COLUMN，
// 不重建表；迁移在 Open 中按 schema_migrations 幂等执行（NFR-REL-002）。
const schemaV1 = `
CREATE TABLE IF NOT EXISTS schema_migrations (
	name       TEXT PRIMARY KEY,
	applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS identity_sequences (
	name  TEXT PRIMARY KEY,
	value INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sites (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	name       TEXT NOT NULL UNIQUE,
	platform   TEXT NOT NULL CHECK (platform IN ('sub2api','new-api')),
	base_url   TEXT NOT NULL,
	enabled    INTEGER NOT NULL DEFAULT 1,
	options    TEXT NOT NULL DEFAULT '{}',
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	site_id    INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
	name       TEXT NOT NULL,
	credential TEXT NOT NULL,
	enabled    INTEGER NOT NULL DEFAULT 1,
	created_at TEXT NOT NULL,
	UNIQUE (site_id, name)
);

CREATE TABLE IF NOT EXISTS account_management (
	account_id      INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
	settings        TEXT NOT NULL DEFAULT '{}',
	snapshot        TEXT NOT NULL DEFAULT '{}',
	last_attempt_at TEXT,
	last_error      TEXT
);

-- M4（docs/plan-m4.md §2）：会话凭证托管与身份绑定。
-- refresh 为 AES-GCM 密文；expires_at 为毫秒时间戳；metadata 存 SessionLifecycle JSON。
CREATE TABLE IF NOT EXISTS account_sessions (
	account_id       INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
	site_id          INTEGER NOT NULL DEFAULT 0,
	refresh          TEXT NOT NULL DEFAULT '',
	expires_at       INTEGER,
	upstream_user_id INTEGER,
	metadata         TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS account_tokens (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
	name       TEXT NOT NULL,
	credential TEXT NOT NULL,
	enabled    INTEGER NOT NULL DEFAULT 1,
	is_default INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	UNIQUE (account_id, name)
);

CREATE TABLE IF NOT EXISTS token_models (
	token_id   INTEGER NOT NULL REFERENCES account_tokens(id) ON DELETE CASCADE,
	name       TEXT NOT NULL,
	enabled    INTEGER NOT NULL DEFAULT 1,
	available  INTEGER NOT NULL DEFAULT 1,
	updated_at TEXT NOT NULL,
	PRIMARY KEY (token_id, name)
);

-- FR-POOL-036/037：模型名称映射（alias → target）。两侧均为裁剪并转小写后的名称；
-- 支持链式映射，环由写入校验拒绝。原始上游模型名保留在 token_models/route_channels。
CREATE TABLE IF NOT EXISTS model_name_mappings (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	alias      TEXT NOT NULL UNIQUE,
	target     TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

-- FR-POOL-040 / DEC-042：Key 级模型映射（每把分发 Key 独立的客户端请求名 → 目标路由名）。
-- 全局 model_name_mappings 仅作为退役旧表保留，运行时不读取、不写入。
-- source_model/target_model 均为裁剪并转小写后的名称；目标必须是 routes.name 中已存在的规范名。
CREATE TABLE IF NOT EXISTS downstream_key_model_mappings (
	id           INTEGER PRIMARY KEY AUTOINCREMENT,
	key_id       INTEGER NOT NULL REFERENCES downstream_keys(id) ON DELETE CASCADE,
	source_model TEXT NOT NULL,
	target_model TEXT NOT NULL,
	created_at   TEXT NOT NULL,
	updated_at   TEXT NOT NULL,
	UNIQUE (key_id, source_model)
);
CREATE INDEX IF NOT EXISTS idx_key_model_mappings_key_updated
	ON downstream_key_model_mappings(key_id, updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS token_gateway_settings (
	token_id INTEGER PRIMARY KEY REFERENCES account_tokens(id) ON DELETE CASCADE,
	settings TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS downstream_keys (
	id                     INTEGER PRIMARY KEY AUTOINCREMENT,
	key_hash               TEXT NOT NULL UNIQUE,
	policy                 TEXT NOT NULL,
	secret                 TEXT,
	created_at             TEXT NOT NULL,
	-- FR-UI-028: 请求日志清理后仍保留终身预算已占用与最近使用时间。
	committed_offset_micro INTEGER NOT NULL DEFAULT 0,
	last_used_at           TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS routes (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	name       TEXT NOT NULL UNIQUE,
	strategy   TEXT NOT NULL DEFAULT 'priority' CHECK (strategy IN ('priority','round_robin','fair_share','cost_first','stable_first','balanced')),
	enabled    INTEGER NOT NULL DEFAULT 1,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS route_gateway_settings (
	route_id INTEGER PRIMARY KEY REFERENCES routes(id) ON DELETE CASCADE,
	settings TEXT NOT NULL DEFAULT '{}',
	version  INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS route_channels (
	id             INTEGER PRIMARY KEY AUTOINCREMENT,
	route_id       INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
	token_id       INTEGER NOT NULL REFERENCES account_tokens(id) ON DELETE CASCADE,
	upstream_model TEXT NOT NULL,
	priority       INTEGER NOT NULL DEFAULT 0,
	enabled        INTEGER NOT NULL DEFAULT 1,
	settings       TEXT NOT NULL DEFAULT '{}',
	UNIQUE (route_id, token_id, upstream_model)
);

CREATE TABLE IF NOT EXISTS route_tombstones (
	name       TEXT PRIMARY KEY,
	deleted_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_pool_config (
	token_id        INTEGER PRIMARY KEY REFERENCES account_tokens(id) ON DELETE CASCADE,
	version         INTEGER NOT NULL DEFAULT 1,
	config          TEXT NOT NULL DEFAULT '{}',
	next_refresh    TEXT,
	last_refresh    TEXT,
	last_error      TEXT,
	catalog_version INTEGER NOT NULL DEFAULT 0,
	lease_until     TEXT,
	lease_visit     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS model_pool_probes (
	token_id      INTEGER NOT NULL REFERENCES account_tokens(id) ON DELETE CASCADE,
	model         TEXT NOT NULL,
	protocol      TEXT NOT NULL,
	status        TEXT NOT NULL DEFAULT 'pending',
	-- FR-POOL-038：调度归属。first = 独立首探队列，active = 主动探测。
	owner         TEXT NOT NULL DEFAULT 'active',
	tested_at     TEXT,
	valid_until   TEXT,
	due_at        TEXT,
	next_at       TEXT,
	error_code    TEXT,
	failure_class TEXT,
	http_status   INTEGER NOT NULL DEFAULT 0,
	fail_count    INTEGER NOT NULL DEFAULT 0,
	last_event_id INTEGER NOT NULL DEFAULT 0,
	-- FR-POOL-052：错峰复审偏移量（秒，-1 表示尚未分配），不改变有效期。
	stagger_offset_seconds INTEGER NOT NULL DEFAULT -1,
	-- FR-POOL-053：达到最长重试等待后再次失败，自动重试暂停。
	auto_retry_paused      INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (token_id, model, protocol)
);

-- M3：按需的转换链探测队列（FR-PROTO-013 / FR-POOL-024）。
-- 只有路由开启 allowConversion 且上游协议原生已证、客户端协议无原生支持时才排期。
CREATE TABLE IF NOT EXISTS model_pool_conversion_probes (
	token_id          INTEGER NOT NULL REFERENCES account_tokens(id) ON DELETE CASCADE,
	model             TEXT NOT NULL,
	client_protocol   TEXT NOT NULL,
	upstream_protocol TEXT NOT NULL,
	status            TEXT NOT NULL DEFAULT 'pending',
	tested_at         TEXT,
	next_at           TEXT,
	fail_count        INTEGER NOT NULL DEFAULT 0,
	error_code        TEXT,
	-- FR-POOL-053：转换链自动重试达到最长等待后再次失败时暂停。
	auto_retry_paused INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (token_id, model, client_protocol, upstream_protocol)
);

CREATE TABLE IF NOT EXISTS protocol_evidence (
	token_id          INTEGER NOT NULL REFERENCES account_tokens(id) ON DELETE CASCADE,
	model             TEXT NOT NULL,
	client_protocol   TEXT NOT NULL,
	upstream_protocol TEXT NOT NULL,
	feature           TEXT NOT NULL DEFAULT 'basic',
	status            TEXT NOT NULL,
	tested_at         TEXT NOT NULL,
	valid_until       TEXT NOT NULL,
	error_code        TEXT,
	source            TEXT,
	endpoint          TEXT,
	version           INTEGER NOT NULL DEFAULT 0,
	site_id           INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (token_id, model, client_protocol, upstream_protocol, feature)
);

CREATE TABLE IF NOT EXISTS model_pool_traffic (
	token_id        INTEGER NOT NULL REFERENCES account_tokens(id) ON DELETE CASCADE,
	model           TEXT NOT NULL,
	protocol        TEXT NOT NULL,
	last_success_at TEXT NOT NULL,
	PRIMARY KEY (token_id, model, protocol)
);

-- FR-POOL-049：文本类真实流量热门状态的滞回记忆。只在 textHot.enabled=true 时
-- 由探测调度更新；关闭开关后不再参与判定，不删除已有行。hot=1 表示上一轮为热门。
CREATE TABLE IF NOT EXISTS model_pool_text_hot (
	token_id   INTEGER NOT NULL REFERENCES account_tokens(id) ON DELETE CASCADE,
	model      TEXT NOT NULL,
	protocol   TEXT NOT NULL,
	hot        INTEGER NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL,
	PRIMARY KEY (token_id, model, protocol)
);

-- FR-POOL-038（DEC-014）：独立首探队列。自己的队列、预算与租约，不与主动探测共享。
CREATE TABLE IF NOT EXISTS model_pool_first_queue (
	token_id    INTEGER NOT NULL REFERENCES account_tokens(id) ON DELETE CASCADE,
	model       TEXT NOT NULL,
	protocol    TEXT NOT NULL,
	status      TEXT NOT NULL DEFAULT 'pending',
	attempts    INTEGER NOT NULL DEFAULT 0,
	next_at     TEXT NOT NULL,
	enqueued_at TEXT NOT NULL,
	expires_at  TEXT NOT NULL,
	last_error  TEXT,
	tested_at   TEXT,
	PRIMARY KEY (token_id, model, protocol)
);

CREATE INDEX IF NOT EXISTS idx_first_queue_due ON model_pool_first_queue(status, next_at);

CREATE TABLE IF NOT EXISTS model_pool_first_reads (
	id            INTEGER PRIMARY KEY AUTOINCREMENT,
	origin        TEXT NOT NULL,
	at            TEXT NOT NULL,
	kind          TEXT NOT NULL,
	request_count INTEGER NOT NULL DEFAULT 1,
	at_ms         INTEGER GENERATED ALWAYS AS (CAST(strftime('%s', substr(at,1,19)) AS INTEGER)*1000 + CAST(substr(CASE WHEN instr(at,'.')>0 THEN replace(substr(at,instr(at,'.')+1,3),'Z','') ELSE '' END || '000',1,3) AS INTEGER)) VIRTUAL
);

CREATE INDEX IF NOT EXISTS idx_first_reads ON model_pool_first_reads(origin, at);

CREATE TABLE IF NOT EXISTS model_pool_first_leases (
	token_id INTEGER PRIMARY KEY REFERENCES account_tokens(id) ON DELETE CASCADE,
	until    TEXT NOT NULL
);

-- FR-POOL-038/039：全局探测策略（单行 JSON）。
CREATE TABLE IF NOT EXISTS probe_settings (
	id         INTEGER PRIMARY KEY CHECK (id = 1),
	settings   TEXT NOT NULL DEFAULT '{}',
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS billing_schedule (
	id                       INTEGER PRIMARY KEY CHECK (id = 1),
	first_read_delay_seconds INTEGER NOT NULL CHECK (first_read_delay_seconds BETWEEN 0 AND 86400),
	page_interval_seconds    INTEGER NOT NULL CHECK (page_interval_seconds BETWEEN 1 AND 86400),
	jitter_seconds           INTEGER NOT NULL CHECK (jitter_seconds BETWEEN 1 AND 3600),
	round_interval_seconds   INTEGER NOT NULL CHECK (round_interval_seconds BETWEEN 1 AND 86400),
	account_budget_per_hour  INTEGER NOT NULL CHECK (account_budget_per_hour BETWEEN 1 AND 3600),
	origin_budget_per_hour   INTEGER NOT NULL CHECK (origin_budget_per_hour BETWEEN 1 AND 3600)
);

CREATE TABLE IF NOT EXISTS model_pool_origin_reads (
	id            INTEGER PRIMARY KEY AUTOINCREMENT,
	origin        TEXT NOT NULL,
	at            TEXT NOT NULL,
	kind          TEXT NOT NULL,
	request_count INTEGER NOT NULL DEFAULT 1,
	-- FR-POOL-050/051：账号预算账。account_id 是使用方（含借用方），
	-- budget_account_id 是额度来源（自用=同 account_id，借用=借出方）。
	account_id        INTEGER NOT NULL DEFAULT 0,
	budget_account_id INTEGER NOT NULL DEFAULT 0,
	token_id          INTEGER NOT NULL DEFAULT 0,
	work_kind         TEXT NOT NULL DEFAULT '',
	model             TEXT NOT NULL DEFAULT '',
	protocol          TEXT NOT NULL DEFAULT '',
	client_protocol   TEXT NOT NULL DEFAULT '',
	-- reserved = 已占名额未发；sent = 已发；refunded = 未发而退还（不计入用量）。
	state             TEXT NOT NULL DEFAULT 'sent',
	round_id          TEXT NOT NULL DEFAULT '',
	borrowed          INTEGER NOT NULL DEFAULT 0,
	at_ms         INTEGER GENERATED ALWAYS AS (CAST(strftime('%s', substr(at,1,19)) AS INTEGER)*1000 + CAST(substr(CASE WHEN instr(at,'.')>0 THEN replace(substr(at,instr(at,'.')+1,3),'Z','') ELSE '' END || '000',1,3) AS INTEGER)) VIRTUAL
);

CREATE INDEX IF NOT EXISTS idx_pool_origin_reads ON model_pool_origin_reads(origin, at);

-- FR-POOL-050/051：传输类失败隔离。最近 1 分钟内同站点 >=2 个不同账号失败才升级为站点 gate；
-- 单账号只做账号退避。error_code 为稳定原因码，不含上游错误原文。
CREATE TABLE IF NOT EXISTS model_pool_transport_failures (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	site_id    INTEGER NOT NULL,
	account_id INTEGER NOT NULL,
	at         TEXT NOT NULL,
	error_code TEXT NOT NULL DEFAULT '',
	at_ms      INTEGER GENERATED ALWAYS AS (CAST(strftime('%s', substr(at,1,19)) AS INTEGER)*1000 + CAST(substr(CASE WHEN instr(at,'.')>0 THEN replace(substr(at,instr(at,'.')+1,3),'Z','') ELSE '' END || '000',1,3) AS INTEGER)) VIRTUAL
);
-- 索引由 migrate 在幂等补列之后创建（便于旧库/手工建表缺 at_ms 时先补列再建索引）。

CREATE TABLE IF NOT EXISTS model_pool_gates (
	origin  TEXT PRIMARY KEY,
	next_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_pool_account_backoffs (
	account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
	next_at    TEXT NOT NULL,
	reason     TEXT
);

CREATE TABLE IF NOT EXISTS model_pool_probe_events (
	id                 INTEGER PRIMARY KEY AUTOINCREMENT,
	token_id           INTEGER NOT NULL,
	model              TEXT NOT NULL,
	protocol           TEXT NOT NULL,
	tier               TEXT NOT NULL,
	status             TEXT NOT NULL,
	http_status        INTEGER NOT NULL DEFAULT 0,
	error_code         TEXT,
	failure_class      TEXT,
	duration_ms        INTEGER NOT NULL DEFAULT 0,
	at                 TEXT NOT NULL,
	account_id         INTEGER NOT NULL DEFAULT 0,
	external_id        TEXT NOT NULL DEFAULT '',
	cost_usd           TEXT,
	rate_multiplier    TEXT,
	cost_source        TEXT NOT NULL DEFAULT '',
	input_tokens       INTEGER,
	output_tokens      INTEGER,
	cache_read_tokens  INTEGER,
	cache_write_tokens INTEGER,
	-- M3：转换探测事件记录客户端协议（原生事件为空串）；protocol 列记上游协议。
	client_protocol    TEXT NOT NULL DEFAULT '',
	at_ms              INTEGER GENERATED ALWAYS AS (CAST(strftime('%s', substr(at,1,19)) AS INTEGER)*1000 + CAST(substr(CASE WHEN instr(at,'.')>0 THEN replace(substr(at,instr(at,'.')+1,3),'Z','') ELSE '' END || '000',1,3) AS INTEGER)) VIRTUAL
);

CREATE INDEX IF NOT EXISTS idx_probe_events_token ON model_pool_probe_events(token_id, at);

-- FR-BILL-016/037/047: 探测成本事实独立于可清理的探测事件保存。报表只读本表，
-- 探测事件按 168h/可配保留期分批删除后，历史探测成本与 unpriced 证据不丢失。
CREATE TABLE IF NOT EXISTS model_pool_probe_cost_facts (
	event_id           INTEGER PRIMARY KEY,
	token_id           INTEGER NOT NULL,
	account_id         INTEGER NOT NULL DEFAULT 0,
	model              TEXT NOT NULL,
	at                 TEXT NOT NULL,
	cost_usd           TEXT,
	cost_source        TEXT NOT NULL DEFAULT '',
	input_tokens       INTEGER,
	output_tokens      INTEGER,
	cache_read_tokens  INTEGER,
	cache_write_tokens INTEGER
);
CREATE INDEX IF NOT EXISTS idx_probe_cost_facts_at ON model_pool_probe_cost_facts(at);


CREATE TABLE IF NOT EXISTS model_pool_probe_decisions (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	token_id   INTEGER NOT NULL,
	decision   TEXT NOT NULL,
	reason     TEXT,
	tier       TEXT,
	-- FR-POOL-043：调度观测。记录本次选中的模型/协议、是否真正执行与复核宽限。
	model          TEXT NOT NULL DEFAULT '',
	protocol       TEXT NOT NULL DEFAULT '',
	client_protocol TEXT NOT NULL DEFAULT '',
	selected       INTEGER NOT NULL DEFAULT 0,
	slack_ms       INTEGER,
	at         TEXT NOT NULL,
	at_ms      INTEGER GENERATED ALWAYS AS (CAST(strftime('%s', substr(at,1,19)) AS INTEGER)*1000 + CAST(substr(CASE WHEN instr(at,'.')>0 THEN replace(substr(at,instr(at,'.')+1,3),'Z','') ELSE '' END || '000',1,3) AS INTEGER)) VIRTUAL
);

CREATE TABLE IF NOT EXISTS proxy_requests (
	id             INTEGER PRIMARY KEY AUTOINCREMENT,
	key_id         INTEGER,
	route_id       INTEGER,
	started_at     TEXT NOT NULL,
	status         TEXT NOT NULL,
	reserved_micro INTEGER,
	settled_micro  INTEGER,
	data           TEXT NOT NULL,
	started_at_ms  INTEGER GENERATED ALWAYS AS (CAST(strftime('%s', substr(started_at,1,19)) AS INTEGER)*1000 + CAST(substr(CASE WHEN instr(started_at,'.')>0 THEN replace(substr(started_at,instr(started_at,'.')+1,3),'Z','') ELSE '' END || '000',1,3) AS INTEGER)) VIRTUAL,
	model_norm     TEXT GENERATED ALWAYS AS (lower(trim(COALESCE(json_extract(data,'$.model'),'')))) VIRTUAL,
	switched       INTEGER GENERATED ALWAYS AS (CASE WHEN json_type(data,'$.attempts')='array' AND json_array_length(data,'$.attempts')>1 THEN 1 ELSE 0 END) VIRTUAL,
	usage_known    INTEGER GENERATED ALWAYS AS (CASE WHEN json_type(data,'$.usage.promptTokens') IN ('integer','real') AND json_type(data,'$.usage.completionTokens') IN ('integer','real') THEN 1 ELSE 0 END) VIRTUAL,
	prompt_tokens  INTEGER GENERATED ALWAYS AS (CASE WHEN json_type(data,'$.usage.promptTokens') IN ('integer','real') THEN CAST(json_extract(data,'$.usage.promptTokens') AS INTEGER) ELSE 0 END) VIRTUAL,
	completion_tokens INTEGER GENERATED ALWAYS AS (CASE WHEN json_type(data,'$.usage.completionTokens') IN ('integer','real') THEN CAST(json_extract(data,'$.usage.completionTokens') AS INTEGER) ELSE 0 END) VIRTUAL,
	duration_ms    INTEGER GENERATED ALWAYS AS (COALESCE(CAST(json_extract(data,'$.durationMs') AS INTEGER),0)) VIRTUAL
);

CREATE INDEX IF NOT EXISTS idx_proxy_requests_started ON proxy_requests(started_at);
CREATE INDEX IF NOT EXISTS idx_proxy_requests_key ON proxy_requests(key_id);

CREATE TABLE IF NOT EXISTS proxy_attempts (
	id          INTEGER PRIMARY KEY AUTOINCREMENT,
	request_id  INTEGER NOT NULL REFERENCES proxy_requests(id) ON DELETE CASCADE,
	sequence    INTEGER NOT NULL,
	token_id    INTEGER NOT NULL DEFAULT 0,
	channel_id  INTEGER NOT NULL DEFAULT 0,
	status      TEXT NOT NULL,
	data        TEXT NOT NULL,
	UNIQUE (request_id, sequence)
);

CREATE TABLE IF NOT EXISTS gateway_cooldowns (
	scope    TEXT PRIMARY KEY,
	until_at TEXT NOT NULL,
	reason   TEXT
);

CREATE TABLE IF NOT EXISTS gateway_cooldown_resets (
	scope TEXT PRIMARY KEY,
	at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS gateway_settings (
	name  TEXT PRIMARY KEY,
	value TEXT NOT NULL
);

-- FR-BILL-048: 盈亏分析每日存档。day 为业务时区自然日（YYYY-MM-DD），每个业务日
-- 一份不可变快照 report_json（单日 Margin Lens 报表事实）；captured_at 为 UTC。
-- 本地请求日志与下游 usage_logs 被清理后，历史盈亏分析只读本表。
CREATE TABLE IF NOT EXISTS profit_daily_archives (
	day         TEXT PRIMARY KEY,
	time_zone   TEXT NOT NULL,
	captured_at TEXT NOT NULL,
	report_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_token_models_name ON token_models(name);
CREATE INDEX IF NOT EXISTS idx_route_channels_token ON route_channels(token_id);
CREATE INDEX IF NOT EXISTS idx_pool_probes_due ON model_pool_probes(status, next_at);

-- M4：同站点同一上游用户只能绑定一个本地账号（FR-UP-011）。
-- 旧库首次打开时由 migrate 补建（见 store.go）。
CREATE UNIQUE INDEX IF NOT EXISTS account_sessions_site_user_idx
	ON account_sessions(site_id, upstream_user_id)
	WHERE upstream_user_id IS NOT NULL;

-- ----------------------------- M2 上游账单对账（MH-SPEC-07） -----------------------------
-- 见 docs/plan-m2.md §2。金额统一十进制字符串，未知为 NULL，不写 0。

CREATE TABLE IF NOT EXISTS billing_pending (
	request_id  INTEGER NOT NULL,
	sequence    INTEGER NOT NULL,
	key_id      INTEGER NOT NULL DEFAULT 0,
	account_id  INTEGER NOT NULL DEFAULT 0,
	site_id     INTEGER NOT NULL DEFAULT 0,
	token_id    INTEGER NOT NULL DEFAULT 0,
	origin      TEXT NOT NULL DEFAULT '',
	upstream_id TEXT NOT NULL DEFAULT '',
	model       TEXT NOT NULL DEFAULT '',
	day         TEXT NOT NULL DEFAULT '',
	-- FR-BILL-001：请求结束日；跨天/多日请求的待回写同时关联开始日与结束日任务。
	finished_day TEXT NOT NULL DEFAULT '',
	queued_at   TEXT NOT NULL,
	started_at  TEXT NOT NULL DEFAULT '',
	status      TEXT NOT NULL DEFAULT 'pending',
	billing     TEXT NOT NULL DEFAULT '{}',
	matched_at  TEXT,
	PRIMARY KEY (request_id, sequence)
);

CREATE INDEX IF NOT EXISTS idx_billing_pending_day ON billing_pending(day, status);
CREATE INDEX IF NOT EXISTS idx_billing_pending_upstream ON billing_pending(account_id, upstream_id, model);
CREATE INDEX IF NOT EXISTS idx_billing_pending_status ON billing_pending(status);

CREATE TABLE IF NOT EXISTS billing_ledger (
	account_id  INTEGER NOT NULL,
	external_id TEXT NOT NULL,
	request_id  TEXT NOT NULL DEFAULT '',
	model       TEXT NOT NULL DEFAULT '',
	record      TEXT NOT NULL DEFAULT '{}',
	expires_at  TEXT NOT NULL,
	conflicted  INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (account_id, external_id)
);

CREATE INDEX IF NOT EXISTS idx_billing_ledger_request ON billing_ledger(account_id, request_id);
CREATE INDEX IF NOT EXISTS idx_billing_ledger_expires ON billing_ledger(expires_at);

CREATE TABLE IF NOT EXISTS billing_matches (
	request_id  INTEGER NOT NULL,
	sequence    INTEGER NOT NULL,
	account_id  INTEGER NOT NULL DEFAULT 0,
	external_id TEXT NOT NULL DEFAULT '',
	matched_at  TEXT NOT NULL,
	PRIMARY KEY (request_id, sequence)
);

CREATE TABLE IF NOT EXISTS billing_tasks (
	account_id       INTEGER NOT NULL,
	model            TEXT NOT NULL,
	day              TEXT NOT NULL,
	page             INTEGER NOT NULL DEFAULT 1,
	page_size        INTEGER NOT NULL DEFAULT 50,
	total            INTEGER NOT NULL DEFAULT -1,
	head_time        TEXT NOT NULL DEFAULT '',
	head_id          INTEGER NOT NULL DEFAULT 0,
	scan_count       INTEGER NOT NULL DEFAULT 0,
	next_at          TEXT NOT NULL DEFAULT '',
	last_at          TEXT NOT NULL DEFAULT '',
	last_error       TEXT NOT NULL DEFAULT '',
	checkpoint_time  TEXT NOT NULL DEFAULT '',
	checkpoint_id    INTEGER NOT NULL DEFAULT 0,
	checkpoint_hit   INTEGER NOT NULL DEFAULT 0,
	approximate      INTEGER NOT NULL DEFAULT 0,
	tail_time        TEXT NOT NULL DEFAULT '',
	tail_id          INTEGER NOT NULL DEFAULT 0,
	lookback         INTEGER NOT NULL DEFAULT 0,
	no_progress_reads INTEGER NOT NULL DEFAULT 0,
	checkpoint_missing_reads INTEGER NOT NULL DEFAULT 0,
	cursor_version   INTEGER NOT NULL DEFAULT 1,
	active_until     TEXT NOT NULL DEFAULT '',
	PRIMARY KEY (account_id, model, day)
);

CREATE INDEX IF NOT EXISTS idx_billing_tasks_next ON billing_tasks(next_at);

-- FR-BILL-003 / DEC-061：账号级账单任务（账号 × 业务日，一次扫描该账号当天全部模型）。
-- 旧的 billing_tasks 保留为模型级只读历史表/回滚路径；启用账号日调度后不再读取。
-- 任务生命周期：pending 清零即休眠（不再凭 active_until 入选），保留期后由 CleanupBilling 清理。
CREATE TABLE IF NOT EXISTS billing_day_tasks (
	account_id       INTEGER NOT NULL,
	day              TEXT NOT NULL,
	page             INTEGER NOT NULL DEFAULT 1,
	page_size        INTEGER NOT NULL DEFAULT 50,
	total            INTEGER NOT NULL DEFAULT -1,
	head_time        TEXT NOT NULL DEFAULT '',
	head_id          INTEGER NOT NULL DEFAULT 0,
	scan_count       INTEGER NOT NULL DEFAULT 0,
	next_at          TEXT NOT NULL DEFAULT '',
	last_at          TEXT NOT NULL DEFAULT '',
	last_error       TEXT NOT NULL DEFAULT '',
	checkpoint_time  TEXT NOT NULL DEFAULT '',
	checkpoint_id    INTEGER NOT NULL DEFAULT 0,
	checkpoint_hit   INTEGER NOT NULL DEFAULT 0,
	approximate      INTEGER NOT NULL DEFAULT 0,
	tail_time        TEXT NOT NULL DEFAULT '',
	tail_id          INTEGER NOT NULL DEFAULT 0,
	lookback         INTEGER NOT NULL DEFAULT 0,
	no_progress_reads INTEGER NOT NULL DEFAULT 0,
	checkpoint_missing_reads INTEGER NOT NULL DEFAULT 0,
	cursor_version   INTEGER NOT NULL DEFAULT 1,
	active_until     TEXT NOT NULL DEFAULT '',
	account_epoch    INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (account_id, day)
);

CREATE INDEX IF NOT EXISTS idx_billing_day_tasks_next ON billing_day_tasks(next_at);
CREATE INDEX IF NOT EXISTS idx_billing_day_tasks_active ON billing_day_tasks(active_until);

CREATE TABLE IF NOT EXISTS billing_gates (
	scope      TEXT PRIMARY KEY,
	next_at    TEXT NOT NULL DEFAULT '',
	cooldown   TEXT NOT NULL DEFAULT '',
	paused     INTEGER NOT NULL DEFAULT 0,
	last_error TEXT NOT NULL DEFAULT '',
	failures   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS billing_reads (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	origin     TEXT NOT NULL,
	account_id INTEGER NOT NULL DEFAULT 0,
	at         TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_billing_reads_origin ON billing_reads(origin, at);
CREATE INDEX IF NOT EXISTS idx_billing_reads_account ON billing_reads(account_id, at);

CREATE TABLE IF NOT EXISTS billing_options (
	account_id INTEGER PRIMARY KEY,
	page_size  INTEGER NOT NULL DEFAULT 50
);

CREATE TABLE IF NOT EXISTS token_log_rates (
	id          INTEGER PRIMARY KEY AUTOINCREMENT,
	token_id    INTEGER NOT NULL,
	rate        TEXT NOT NULL,
	occurred_at TEXT NOT NULL,
	matched_at  TEXT NOT NULL,
	request_id  INTEGER NOT NULL DEFAULT 0,
	occurred_at_ms INTEGER GENERATED ALWAYS AS (CAST(strftime('%s', substr(occurred_at,1,19)) AS INTEGER)*1000 + CAST(substr(CASE WHEN instr(occurred_at,'.')>0 THEN replace(substr(occurred_at,instr(occurred_at,'.')+1,3),'Z','') ELSE '' END || '000',1,3) AS INTEGER)) VIRTUAL
);

CREATE INDEX IF NOT EXISTS idx_token_log_rates_token ON token_log_rates(token_id, occurred_at);

-- FR-BILL-037 / FR-UI-029：日志探针值班总览的分页读取耗时遥测。
-- 只记录耗时与结果分类，不保存凭证、请求正文或上游原始报文；保留 7 天由写入时清理。
-- FR-BILL-038：补充本次读取后的游标结果（next_page/scan_count/checkpoint_hit/
-- approximate/checkpoint_id/checkpoint_time/next_at）；旧行取 0/'' 默认值。
CREATE TABLE IF NOT EXISTS billing_read_telemetry (
	id              INTEGER PRIMARY KEY AUTOINCREMENT,
	read_id         TEXT NOT NULL DEFAULT '',
	account_id      INTEGER NOT NULL DEFAULT 0,
	site_id         INTEGER NOT NULL DEFAULT 0,
	model           TEXT NOT NULL DEFAULT '',
	day             TEXT NOT NULL DEFAULT '',
	page            INTEGER NOT NULL DEFAULT 0,
	page_size       INTEGER NOT NULL DEFAULT 0,
	outcome         TEXT NOT NULL DEFAULT 'committed',
	records         INTEGER NOT NULL DEFAULT 0,
	total           INTEGER NOT NULL DEFAULT 0,
	elapsed_ms      INTEGER NOT NULL DEFAULT 0,
	error_code      TEXT NOT NULL DEFAULT '',
	next_page       INTEGER NOT NULL DEFAULT 0,
	scan_count      INTEGER NOT NULL DEFAULT 0,
	checkpoint_hit  INTEGER NOT NULL DEFAULT 0,
	approximate     INTEGER NOT NULL DEFAULT 0,
	checkpoint_id   INTEGER NOT NULL DEFAULT 0,
	checkpoint_time TEXT NOT NULL DEFAULT '',
	next_at         TEXT NOT NULL DEFAULT '',
	at              TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_billing_read_telemetry_at ON billing_read_telemetry(at);

-- ----------------------------- 标准价目录（models.dev） -----------------------------
-- 同步自 models.dev 的官方首方基础档价格，仅保存有官方标准价的规范模型。
-- 金额为 USD / 百万 Token 的十进制字符串；缺失为 NULL（不写 0），真实 0 保留 '0'。
-- 别名只用于把上游模型 ID 匹配到规范模型，不存任何凭证或第三方原始报文。
CREATE TABLE IF NOT EXISTS model_standard_prices (
	canonical_id       TEXT PRIMARY KEY,
	lab                TEXT NOT NULL,
	model_key          TEXT NOT NULL,
	name               TEXT NOT NULL,
	official_provider  TEXT NOT NULL,
	official_model_id  TEXT NOT NULL,
	input_usd          TEXT,
	output_usd         TEXT,
	cache_read_usd     TEXT,
	cache_write_usd    TEXT,
	currency           TEXT NOT NULL DEFAULT 'USD',
	unit_tokens        INTEGER NOT NULL DEFAULT 1000000,
	source_url         TEXT NOT NULL,
	source_etag        TEXT NOT NULL DEFAULT '',
	fetched_at         TEXT NOT NULL,
	updated_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_standard_aliases (
	alias        TEXT NOT NULL,
	canonical_id TEXT NOT NULL REFERENCES model_standard_prices(canonical_id) ON DELETE CASCADE,
	PRIMARY KEY (alias, canonical_id)
);

CREATE INDEX IF NOT EXISTS idx_model_standard_aliases_canonical ON model_standard_aliases(canonical_id);

CREATE TABLE IF NOT EXISTS modelsdev_sync_state (
	id               INTEGER PRIMARY KEY CHECK (id = 1),
	source_url       TEXT NOT NULL,
	etag             TEXT NOT NULL DEFAULT '',
	last_attempt_at  TEXT,
	last_success_at  TEXT,
	last_http_status INTEGER NOT NULL DEFAULT 0,
	last_not_modified INTEGER NOT NULL DEFAULT 0,
	last_error       TEXT NOT NULL DEFAULT '',
	duration_ms      INTEGER NOT NULL DEFAULT 0,
	canonical_count  INTEGER NOT NULL DEFAULT 0,
	standard_count   INTEGER NOT NULL DEFAULT 0,
	alias_count      INTEGER NOT NULL DEFAULT 0,
	offer_count      INTEGER NOT NULL DEFAULT 0
);

-- FR-UP-045: 公告本地已读标记。只记录 ModelHarbor 管理员在本项目看过哪条公告，
-- 按 (siteId, 上游公告 id) 唯一；绝不写回 Sub2API，也不改变上游 read_at。
CREATE TABLE IF NOT EXISTS announcement_local_reads (
	site_id         INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
	announcement_id INTEGER NOT NULL CHECK (announcement_id > 0),
	local_read_at   TEXT NOT NULL,
	PRIMARY KEY (site_id, announcement_id)
);

CREATE INDEX IF NOT EXISTS idx_announcement_local_reads_read_at
	ON announcement_local_reads(local_read_at);

-- FR-BILL-050：倒挂保护事件归档。独立于运行时 inversionBlocks 与其它业务表：
-- 每次实际生效的禁用周期写入一条事件，名称、判定与价格证据在写入时固化进快照/列，
-- 之后只允许追加释放生命周期信息；不设级联外键，不随 Key/日志/账单清理删除。
CREATE TABLE IF NOT EXISTS inversion_incidents (
	id                   INTEGER PRIMARY KEY AUTOINCREMENT,
	downstream_key_id    INTEGER NOT NULL,
	downstream_key_name  TEXT NOT NULL DEFAULT '',
	upstream_token_id    INTEGER NOT NULL,
	upstream_token_name  TEXT NOT NULL DEFAULT '',
	site_name            TEXT NOT NULL DEFAULT '',
	account_name         TEXT NOT NULL DEFAULT '',
	model                TEXT NOT NULL,
	source               TEXT NOT NULL,
	state                TEXT NOT NULL CHECK (state IN ('blocked','released')),
	detected_at          TEXT NOT NULL,
	blocked_until        TEXT NOT NULL,
	released_at          TEXT NOT NULL DEFAULT '',
	release_reason       TEXT NOT NULL DEFAULT '',
	observe_after        TEXT NOT NULL DEFAULT '',
	previous_incident_id INTEGER NOT NULL DEFAULT 0,
	snapshot_json        TEXT NOT NULL DEFAULT '{}',
	created_at           TEXT NOT NULL,
	updated_at           TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_inversion_incidents_blocked_at
	ON inversion_incidents(detected_at);
CREATE INDEX IF NOT EXISTS idx_inversion_incidents_triple
	ON inversion_incidents(downstream_key_id, upstream_token_id, model);
CREATE INDEX IF NOT EXISTS idx_inversion_incidents_state
	ON inversion_incidents(state, blocked_until);

CREATE TABLE IF NOT EXISTS inversion_incident_events (
	id           INTEGER PRIMARY KEY AUTOINCREMENT,
	incident_id  INTEGER NOT NULL,
	kind         TEXT NOT NULL,
	at           TEXT NOT NULL,
	recorded_at  TEXT NOT NULL,
	source       TEXT NOT NULL DEFAULT '',
	reason       TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_inversion_incident_events_incident
	ON inversion_incident_events(incident_id, id);

-- FR-QQ-001~008 / DEC-055：QQ 官方机器人能力接入。
-- 凭证只存密文；发送记录不设外键，目标删除后仍保留历史；事件按 event_id 去重。
CREATE TABLE IF NOT EXISTS qqbot_settings (
	id           INTEGER PRIMARY KEY CHECK (id = 1),
	enabled      INTEGER NOT NULL DEFAULT 0,
	app_id       TEXT NOT NULL DEFAULT '',
	app_secret   TEXT NOT NULL DEFAULT '',
	callback_url TEXT NOT NULL DEFAULT '',
	llm_enabled  INTEGER NOT NULL DEFAULT 0,
	llm_base_url TEXT NOT NULL DEFAULT '',
	llm_key_source TEXT NOT NULL DEFAULT 'downstream',
	llm_downstream_key_id INTEGER NOT NULL DEFAULT 0,
	llm_api_key  TEXT NOT NULL DEFAULT '',
	llm_default_model TEXT NOT NULL DEFAULT '',
	llm_history_turns INTEGER NOT NULL DEFAULT 6,
	updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS qqbot_targets (
	id            INTEGER PRIMARY KEY AUTOINCREMENT,
	type          TEXT NOT NULL CHECK (type IN ('c2c','group')),
	openid        TEXT NOT NULL,
	name          TEXT NOT NULL DEFAULT '',
	enabled       INTEGER NOT NULL DEFAULT 1,
	source        TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','event')),
	last_event_at TEXT NOT NULL DEFAULT '',
	created_at    TEXT NOT NULL,
	updated_at    TEXT NOT NULL,
	UNIQUE (type, openid)
);

CREATE INDEX IF NOT EXISTS idx_qqbot_targets_updated
	ON qqbot_targets(updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS qqbot_events (
	id           INTEGER PRIMARY KEY AUTOINCREMENT,
	event_id     TEXT NOT NULL UNIQUE,
	event_type   TEXT NOT NULL,
	message_id   TEXT NOT NULL DEFAULT '',
	user_openid  TEXT NOT NULL DEFAULT '',
	group_openid TEXT NOT NULL DEFAULT '',
	content      TEXT NOT NULL DEFAULT '',
	occurred_at  TEXT NOT NULL DEFAULT '',
	received_at  TEXT NOT NULL,
	payload      TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_qqbot_events_received
	ON qqbot_events(received_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_qqbot_events_type_received
	ON qqbot_events(event_type, received_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS qqbot_deliveries (
	id           INTEGER PRIMARY KEY AUTOINCREMENT,
	target_id    INTEGER NOT NULL,
	target_type  TEXT NOT NULL CHECK (target_type IN ('c2c','group')),
	openid       TEXT NOT NULL,
	target_name  TEXT NOT NULL DEFAULT '',
	kind         TEXT NOT NULL DEFAULT 'manual',
	content      TEXT NOT NULL,
	status       TEXT NOT NULL CHECK (status IN ('sent','failed','unknown')),
	error_code   TEXT NOT NULL DEFAULT '',
	upstream_code TEXT NOT NULL DEFAULT '',
	error_message TEXT NOT NULL DEFAULT '',
	message_id   TEXT NOT NULL DEFAULT '',
	created_at   TEXT NOT NULL,
	sent_at      TEXT NOT NULL DEFAULT '',
	duration_ms  INTEGER NOT NULL DEFAULT 0
);

-- FR-QQ-011：被动 AI 回复任务与多轮对话历史。
-- 任务以 event_id 唯一，unknown 不自动重放；历史仅保存正常回复成功送达的轮次。
CREATE TABLE IF NOT EXISTS qqbot_ai_replies (
	id                 INTEGER PRIMARY KEY AUTOINCREMENT,
	event_id           TEXT NOT NULL UNIQUE,
	target_type        TEXT NOT NULL CHECK (target_type IN ('c2c','group')),
	openid             TEXT NOT NULL,
	inbound_message_id TEXT NOT NULL,
	content            TEXT NOT NULL,
	status             TEXT NOT NULL CHECK (status IN ('pending','sending','sent','failed','unknown')),
	error_code         TEXT NOT NULL DEFAULT '',
	error_message      TEXT NOT NULL DEFAULT '',
	fallback_used      INTEGER NOT NULL DEFAULT 0,
	created_at         TEXT NOT NULL,
	sent_at            TEXT NOT NULL DEFAULT '',
	duration_ms        INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_qqbot_ai_replies_status
	ON qqbot_ai_replies(status, id);

CREATE TABLE IF NOT EXISTS qqbot_ai_messages (
	id          INTEGER PRIMARY KEY AUTOINCREMENT,
	target_type TEXT NOT NULL CHECK (target_type IN ('c2c','group')),
	openid      TEXT NOT NULL,
	role        TEXT NOT NULL CHECK (role IN ('user','assistant')),
	content     TEXT NOT NULL,
	created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_qqbot_ai_messages_target
	ON qqbot_ai_messages(target_type, openid, id DESC);

CREATE INDEX IF NOT EXISTS idx_qqbot_deliveries_created
	ON qqbot_deliveries(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_qqbot_deliveries_status
	ON qqbot_deliveries(status, created_at DESC);

-- 通用通知底座（PROP-003 / DEC-056）。业务事实与 QQ 入站事件分表；
-- 通知、渠道投递与单次网络尝试分别保存，未知尝试永不出现在可自动领取的状态里。
CREATE TABLE IF NOT EXISTS notification_topics (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	name       TEXT NOT NULL UNIQUE,
	notes      TEXT NOT NULL DEFAULT '',
	enabled    INTEGER NOT NULL DEFAULT 1,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_bindings (
	id           INTEGER PRIMARY KEY AUTOINCREMENT,
	recipient_id INTEGER NOT NULL REFERENCES notification_topics(id),
	channel      TEXT NOT NULL CHECK (channel IN ('qq')),
	target_id    INTEGER NOT NULL,
	enabled      INTEGER NOT NULL DEFAULT 1,
	created_at   TEXT NOT NULL,
	updated_at   TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_bindings_active_channel
	ON notification_bindings(recipient_id, channel) WHERE enabled=1;
CREATE INDEX IF NOT EXISTS idx_notification_bindings_recipient
	ON notification_bindings(recipient_id, id DESC);

CREATE TABLE IF NOT EXISTS notification_rules (
	id              INTEGER PRIMARY KEY AUTOINCREMENT,
	name            TEXT NOT NULL,
	kind            TEXT NOT NULL CHECK (kind IN ('model.balance_low')),
	type_version    INTEGER NOT NULL DEFAULT 1 CHECK (type_version = 1),
	enabled         INTEGER NOT NULL DEFAULT 0,
	current_version INTEGER NOT NULL,
	created_at      TEXT NOT NULL,
	updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_rule_versions (
	rule_id    INTEGER NOT NULL REFERENCES notification_rules(id),
	version    INTEGER NOT NULL,
	config     TEXT NOT NULL,
	created_at TEXT NOT NULL,
	PRIMARY KEY (rule_id, version)
);

CREATE TABLE IF NOT EXISTS notification_subjects (
	id           INTEGER PRIMARY KEY AUTOINCREMENT,
	rule_id      INTEGER NOT NULL REFERENCES notification_rules(id),
	subject_id   TEXT NOT NULL,
	account_id   INTEGER NOT NULL,
	active       INTEGER NOT NULL DEFAULT 1,
	created_at   TEXT NOT NULL,
	ended_at     TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_subjects_active
	ON notification_subjects(rule_id, subject_id) WHERE active=1;
CREATE INDEX IF NOT EXISTS idx_notification_subjects_account
	ON notification_subjects(account_id, active);

CREATE TABLE IF NOT EXISTS notification_issues (
	id                  INTEGER PRIMARY KEY AUTOINCREMENT,
	onboarding_id       INTEGER NOT NULL REFERENCES notification_subjects(id),
	rule_id             INTEGER NOT NULL REFERENCES notification_rules(id),
	subject_id          TEXT NOT NULL,
	account_id          INTEGER NOT NULL,
	status              TEXT NOT NULL CHECK (status IN ('low','resolved')),
	model_names         TEXT NOT NULL DEFAULT '[]',
	opened_at           TEXT NOT NULL,
	opened_snapshot_at  TEXT NOT NULL,
	resolved_at         TEXT NOT NULL DEFAULT '',
	resolved_snapshot_at TEXT NOT NULL DEFAULT '',
	last_balance_usd    TEXT,
	last_snapshot_at    TEXT NOT NULL DEFAULT '',
	last_evaluated_at   TEXT NOT NULL,
	last_reason_code    TEXT NOT NULL DEFAULT '',
	notify_reason_code  TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_issues_open
	ON notification_issues(onboarding_id) WHERE status='low';
CREATE INDEX IF NOT EXISTS idx_notification_issues_recent
	ON notification_issues(id DESC);

CREATE TABLE IF NOT EXISTS notification_facts (
	id            INTEGER PRIMARY KEY AUTOINCREMENT,
	type          TEXT NOT NULL,
	type_version  INTEGER NOT NULL DEFAULT 1,
	rule_id       INTEGER NOT NULL,
	onboarding_id INTEGER NOT NULL,
	issue_id      INTEGER NOT NULL,
	account_id    INTEGER NOT NULL,
	snapshot_at   TEXT NOT NULL,
	recorded_at   TEXT NOT NULL,
	payload       TEXT NOT NULL,
	dedupe_key    TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_notification_facts_issue
	ON notification_facts(issue_id, id);

CREATE TABLE IF NOT EXISTS notification_evaluations (
	rule_id           INTEGER NOT NULL,
	rule_version      INTEGER NOT NULL,
	account_id        INTEGER NOT NULL,
	models            TEXT NOT NULL DEFAULT '[]',
	balance_usd       TEXT,
	snapshot_at       TEXT NOT NULL DEFAULT '',
	evaluated_at      TEXT NOT NULL,
	in_scope          INTEGER NOT NULL DEFAULT 0,
	account_disabled  INTEGER NOT NULL DEFAULT 0,
	matched           INTEGER NOT NULL DEFAULT 0,
	reason_code       TEXT NOT NULL DEFAULT '',
	issue_id          INTEGER NOT NULL DEFAULT 0,
	issue_state       TEXT NOT NULL DEFAULT 'normal',
	PRIMARY KEY (rule_id, rule_version, account_id)
);

CREATE TABLE IF NOT EXISTS notifications (
	id              INTEGER PRIMARY KEY AUTOINCREMENT,
	rule_id         INTEGER NOT NULL,
	rule_version    INTEGER NOT NULL,
	recipient_id    INTEGER NOT NULL,
	binding_id      INTEGER NOT NULL,
	onboarding_id   INTEGER NOT NULL,
	issue_id        INTEGER NOT NULL,
	kind            TEXT NOT NULL CHECK (kind IN ('low','recovery')),
	cycle           INTEGER NOT NULL DEFAULT 0 CHECK (cycle >= 0),
	account_id      INTEGER NOT NULL,
	recipient_name  TEXT NOT NULL,
	channel         TEXT NOT NULL DEFAULT 'qq',
	target_id       INTEGER NOT NULL,
	target_name     TEXT NOT NULL DEFAULT '',
	content         TEXT NOT NULL,
	status          TEXT NOT NULL DEFAULT 'pending'
		CHECK (status IN ('pending','sending','sent','failed','unknown','cancelled')),
	reason_code     TEXT NOT NULL DEFAULT '',
	error_code      TEXT NOT NULL DEFAULT '',
	upstream_code   TEXT NOT NULL DEFAULT '',
	message_id      TEXT NOT NULL DEFAULT '',
	created_at      TEXT NOT NULL,
	updated_at      TEXT NOT NULL,
	sent_at         TEXT NOT NULL DEFAULT '',
	last_attempt_at TEXT NOT NULL DEFAULT '',
	attempt_count   INTEGER NOT NULL DEFAULT 0,
	UNIQUE (rule_id, binding_id, issue_id, kind, cycle)
);
CREATE INDEX IF NOT EXISTS idx_notifications_pending
	ON notifications(status, id);
CREATE INDEX IF NOT EXISTS idx_notifications_recent
	ON notifications(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_issue
	ON notifications(issue_id, binding_id, kind, cycle DESC);

CREATE TABLE IF NOT EXISTS notification_attempts (
	id             INTEGER PRIMARY KEY AUTOINCREMENT,
	notification_id INTEGER NOT NULL REFERENCES notifications(id),
	attempt_no     INTEGER NOT NULL,
	status         TEXT NOT NULL DEFAULT 'pending'
		CHECK (status IN ('pending','sent','failed','unknown')),
	started_at     TEXT NOT NULL,
	finished_at    TEXT NOT NULL DEFAULT '',
	error_code     TEXT NOT NULL DEFAULT '',
	upstream_code  TEXT NOT NULL DEFAULT '',
	message_id     TEXT NOT NULL DEFAULT '',
	duration_ms    INTEGER NOT NULL DEFAULT 0,
	qq_delivery_id INTEGER NOT NULL DEFAULT 0,
	UNIQUE (notification_id, attempt_no)
);
CREATE INDEX IF NOT EXISTS idx_notification_attempts_notification
	ON notification_attempts(notification_id, attempt_no DESC);

-- FR-LOTTERY-001~008 / DEC-060：QQ 用户邮箱验证绑定、每日消费抽奖、Sub2API 奖励发放与 SMTP。
CREATE TABLE IF NOT EXISTS lottery_settings (
	id                     INTEGER PRIMARY KEY CHECK (id = 1),
	enabled                INTEGER NOT NULL DEFAULT 0,
	sub2api_base_url       TEXT NOT NULL DEFAULT '',
	sub2api_admin_key      TEXT NOT NULL DEFAULT '',
	smtp_enabled           INTEGER NOT NULL DEFAULT 0,
	smtp_host              TEXT NOT NULL DEFAULT '',
	smtp_port              INTEGER NOT NULL DEFAULT 465,
	smtp_username          TEXT NOT NULL DEFAULT '',
	smtp_password          TEXT NOT NULL DEFAULT '',
	smtp_from              TEXT NOT NULL DEFAULT '',
	smtp_from_name         TEXT NOT NULL DEFAULT '',
	smtp_use_tls           INTEGER NOT NULL DEFAULT 1,
	min_usage_daily        TEXT NOT NULL DEFAULT '10.0000000000',
	payout_ratio           TEXT NOT NULL DEFAULT '0.03000000',
	payout_ratio_percent   TEXT NOT NULL DEFAULT '3.0000',
	multiplier_min         TEXT NOT NULL DEFAULT '0.8000',
	multiplier_max         TEXT NOT NULL DEFAULT '1.2000',
	max_reward             TEXT NOT NULL DEFAULT '5.0000',
	daily_budget           TEXT NOT NULL DEFAULT '50.0000',
	updated_at             TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS lottery_email_bindings (
	id               INTEGER PRIMARY KEY AUTOINCREMENT,
	channel          TEXT NOT NULL DEFAULT 'qq' CHECK (channel IN ('qq')),
	external_user_id TEXT NOT NULL,
	email            TEXT NOT NULL,
	verified_at      TEXT NOT NULL,
	created_at       TEXT NOT NULL,
	updated_at       TEXT NOT NULL,
	UNIQUE (channel, external_user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lottery_bindings_email
	ON lottery_email_bindings(channel, lower(email));

CREATE TABLE IF NOT EXISTS lottery_email_verifications (
	id               INTEGER PRIMARY KEY AUTOINCREMENT,
	channel          TEXT NOT NULL DEFAULT 'qq' CHECK (channel IN ('qq')),
	external_user_id TEXT NOT NULL,
	email            TEXT NOT NULL,
	code_salt        TEXT NOT NULL,
	code_hash        TEXT NOT NULL,
	attempts         INTEGER NOT NULL DEFAULT 0,
	expires_at       TEXT NOT NULL,
	created_at       TEXT NOT NULL,
	updated_at       TEXT NOT NULL,
	UNIQUE (channel, external_user_id)
);

CREATE TABLE IF NOT EXISTS lottery_verification_sends (
	id               INTEGER PRIMARY KEY AUTOINCREMENT,
	channel          TEXT NOT NULL DEFAULT 'qq',
	external_user_id TEXT NOT NULL,
	email            TEXT NOT NULL,
	sent_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lottery_verification_sends_user
	ON lottery_verification_sends(channel, external_user_id, sent_at);
CREATE INDEX IF NOT EXISTS idx_lottery_verification_sends_email
	ON lottery_verification_sends(channel, email, sent_at);

CREATE TABLE IF NOT EXISTS qqbot_command_jobs (
	id                 INTEGER PRIMARY KEY AUTOINCREMENT,
	event_id           TEXT NOT NULL UNIQUE,
	target_type        TEXT NOT NULL CHECK (target_type IN ('c2c','group')),
	openid             TEXT NOT NULL,
	inbound_message_id TEXT NOT NULL,
	user_openid        TEXT NOT NULL,
	content            TEXT NOT NULL,
	status             TEXT NOT NULL DEFAULT 'pending'
		CHECK (status IN ('pending','sending','done','failed','unknown')),
	response_text      TEXT NOT NULL DEFAULT '',
	result_code        TEXT NOT NULL DEFAULT '',
	error_message      TEXT NOT NULL DEFAULT '',
	created_at         TEXT NOT NULL,
	finished_at        TEXT NOT NULL DEFAULT '',
	updated_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_qqbot_command_jobs_status
	ON qqbot_command_jobs(status, id);

CREATE TABLE IF NOT EXISTS lottery_draws (
	id                   INTEGER PRIMARY KEY AUTOINCREMENT,
	channel              TEXT NOT NULL DEFAULT 'qq' CHECK (channel IN ('qq')),
	external_user_id     TEXT NOT NULL,
	email                TEXT NOT NULL,
	platform_user_id     INTEGER NOT NULL,
	draw_date            TEXT NOT NULL,
	usage_window_start   TEXT NOT NULL,
	usage_window_end     TEXT NOT NULL,
	eligible_usage       TEXT NOT NULL,
	payout_ratio         TEXT NOT NULL,
	multiplier           TEXT NOT NULL,
	reward_amount        TEXT NOT NULL,
	status               TEXT NOT NULL CHECK (status IN ('pending','credited','failed','unknown','no_prize')),
	idempotency_key      TEXT NOT NULL UNIQUE,
	failure_reason       TEXT NOT NULL DEFAULT '',
	created_at           TEXT NOT NULL,
	credited_at          TEXT NOT NULL DEFAULT '',
	updated_at           TEXT NOT NULL,
	UNIQUE (channel, external_user_id, draw_date)
);
CREATE INDEX IF NOT EXISTS idx_lottery_draws_date_status
	ON lottery_draws(draw_date, status);
CREATE INDEX IF NOT EXISTS idx_lottery_draws_recent
	ON lottery_draws(created_at DESC, id DESC);
`

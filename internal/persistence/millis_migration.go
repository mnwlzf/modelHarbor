package persistence

import (
	"context"
	"database/sql"
)

// integerMillisColumn 记录需要由浮点表达式迁移为整数毫秒表达式的虚拟列。
type integerMillisColumn struct {
	table   string
	source  string
	column  string
	indexes []string
}

var integerMillisColumns = []integerMillisColumn{
	{
		table: "model_pool_probe_decisions", source: "at", column: "at_ms",
		indexes: []string{"idx_probe_decisions_at_ms_id", "idx_probe_decisions_token_at_ms_id"},
	},
	{
		table: "model_pool_probe_events", source: "at", column: "at_ms",
		indexes: []string{"idx_probe_events_at_ms_id", "idx_probe_events_token_at_ms_id", "idx_probe_events_recent_native"},
	},
	{
		table: "model_pool_first_reads", source: "at", column: "at_ms",
		indexes: []string{"idx_first_reads_origin_kind_ms"},
	},
	{
		table: "model_pool_origin_reads", source: "at", column: "at_ms",
		indexes: []string{"idx_pool_origin_reads_origin_kind_ms"},
	},
	{
		table: "proxy_requests", source: "started_at", column: "started_at_ms",
		indexes: []string{"idx_proxy_requests_key_started_ms_id", "idx_proxy_requests_started_ms_id"},
	},
	{
		table: "token_log_rates", source: "occurred_at", column: "occurred_at_ms",
		indexes: []string{"idx_token_log_rates_token_ms_id"},
	},
}

func tableHasColumn(ctx context.Context, tx *sql.Tx, table, column string) (bool, error) {
	rows, err := tx.QueryContext(ctx, `PRAGMA table_xinfo(`+table+`)`)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, ctype string
		var notNull, pk, hidden int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &ctype, &notNull, &dflt, &pk, &hidden); err != nil {
			return false, err
		}
		if name == column {
			return true, nil
		}
	}
	return false, rows.Err()
}

// migrateIntegerMillisColumns 一次性把旧版 julianday 浮点舍入的毫秒虚拟列替换为
// RFC3339 文本整数拆分（秒*1000+三位毫秒）。该表达式跨 SQLite 实现稳定，索引
// 值也等于 time.Time.UnixMilli() 的截断语义。重建虚拟列必须先删依赖索引再重新加列。
func migrateIntegerMillisColumns(ctx context.Context, tx *sql.Tx) (bool, error) {
	var applied int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM schema_migrations WHERE name='perf_millis_integer_v1'`).Scan(&applied); err != nil {
		return false, err
	}
	if applied > 0 {
		return false, nil
	}
	for _, item := range integerMillisColumns {
		for _, idx := range item.indexes {
			if _, err := tx.ExecContext(ctx, `DROP INDEX IF EXISTS `+idx); err != nil {
				return false, err
			}
		}
		exists, err := tableHasColumn(ctx, tx, item.table, item.column)
		if err != nil {
			return false, err
		}
		if exists {
			if _, err := tx.ExecContext(ctx, `ALTER TABLE `+item.table+` DROP COLUMN `+item.column); err != nil {
				return false, err
			}
		}
	}
	for _, item := range integerMillisColumns {
		expr := "INTEGER GENERATED ALWAYS AS (CAST(strftime('%s', substr(" + item.source +
			",1,19)) AS INTEGER)*1000 + CAST(substr(CASE WHEN instr(" + item.source +
			",'.')>0 THEN replace(substr(" + item.source + ",instr(" + item.source +
			",'.')+1,3),'Z','') ELSE '' END || '000',1,3) AS INTEGER)) VIRTUAL"
		if err := ensureColumns(ctx, tx, item.table, []columnDef{{item.column, expr}}); err != nil {
			return false, err
		}
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO schema_migrations(name, applied_at) VALUES('perf_millis_integer_v1', ?)`,
		nowString()); err != nil {
		return false, err
	}
	return true, nil
}

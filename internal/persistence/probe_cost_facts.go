package persistence

import (
	"context"
	"database/sql"
)

// FR-BILL-047: probeCostFactsBackfillMigration guards the one-time copy of pre-existing
// probe events into the durable cost-fact table. New events are mirrored by SQLite
// triggers created below; reports read the durable facts, never the prunable events.
const probeCostFactsBackfillMigration = "probe_cost_facts_v1"

const probeCostFactsTriggers = `
CREATE TRIGGER IF NOT EXISTS trg_probe_event_cost_fact_ai AFTER INSERT ON model_pool_probe_events BEGIN
	INSERT INTO model_pool_probe_cost_facts(event_id, token_id, account_id, model, at, cost_usd, cost_source,
		input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
	VALUES (new.id, new.token_id, new.account_id, new.model, new.at, new.cost_usd, new.cost_source,
		new.input_tokens, new.output_tokens, new.cache_read_tokens, new.cache_write_tokens)
	ON CONFLICT(event_id) DO UPDATE SET token_id=excluded.token_id, account_id=excluded.account_id,
		model=excluded.model, at=excluded.at, cost_usd=excluded.cost_usd, cost_source=excluded.cost_source,
		input_tokens=excluded.input_tokens, output_tokens=excluded.output_tokens,
		cache_read_tokens=excluded.cache_read_tokens, cache_write_tokens=excluded.cache_write_tokens;
END;
CREATE TRIGGER IF NOT EXISTS trg_probe_event_cost_fact_au AFTER UPDATE ON model_pool_probe_events BEGIN
	INSERT INTO model_pool_probe_cost_facts(event_id, token_id, account_id, model, at, cost_usd, cost_source,
		input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
	VALUES (new.id, new.token_id, new.account_id, new.model, new.at, new.cost_usd, new.cost_source,
		new.input_tokens, new.output_tokens, new.cache_read_tokens, new.cache_write_tokens)
	ON CONFLICT(event_id) DO UPDATE SET token_id=excluded.token_id, account_id=excluded.account_id,
		model=excluded.model, at=excluded.at, cost_usd=excluded.cost_usd, cost_source=excluded.cost_source,
		input_tokens=excluded.input_tokens, output_tokens=excluded.output_tokens,
		cache_read_tokens=excluded.cache_read_tokens, cache_write_tokens=excluded.cache_write_tokens;
END;
`

func migrateProbeCostFacts(ctx context.Context, tx *sql.Tx) error {
	// Create triggers only after ensureColumns has added the probe billing columns on
	// legacy databases (schemaV1 may run before that step).
	if _, err := tx.ExecContext(ctx, probeCostFactsTriggers); err != nil {
		return wrap("create probe cost facts triggers", err)
	}
	var applied int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM schema_migrations WHERE name=?`, probeCostFactsBackfillMigration).Scan(&applied); err != nil {
		return wrap("check probe cost facts migration", err)
	}
	if applied > 0 {
		return nil
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO model_pool_probe_cost_facts(event_id, token_id, account_id, model, at, cost_usd,
			cost_source, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
		SELECT e.id, e.token_id, e.account_id, e.model, e.at, e.cost_usd,
			e.cost_source, e.input_tokens, e.output_tokens, e.cache_read_tokens, e.cache_write_tokens
		FROM model_pool_probe_events e
		WHERE NOT EXISTS (SELECT 1 FROM model_pool_probe_cost_facts f WHERE f.event_id = e.id)`); err != nil {
		return wrap("backfill probe cost facts", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO schema_migrations(name, applied_at) VALUES(?, ?)
		ON CONFLICT(name) DO NOTHING`, probeCostFactsBackfillMigration, nowString()); err != nil {
		return wrap("record probe cost facts migration", err)
	}
	return nil
}

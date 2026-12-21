package persistence

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"
)

// ModelStandardPrice 是 models.dev 官方首方基础档标准价（USD / 百万 Token）。
// 金额保持十进制字符串；某类价格缺失时指针为 nil，真实 0 保留 "0"。
type ModelStandardPrice struct {
	CanonicalID      string  `json:"canonicalId"`
	Lab              string  `json:"lab"`
	ModelKey         string  `json:"modelKey"`
	Name             string  `json:"name"`
	OfficialProvider string  `json:"officialProvider"`
	OfficialModelID  string  `json:"officialModelId"`
	InputUSD         *string `json:"inputUsd"`
	OutputUSD        *string `json:"outputUsd"`
	CacheReadUSD     *string `json:"cacheReadUsd"`
	CacheWriteUSD    *string `json:"cacheWriteUsd"`
	Currency         string  `json:"currency"`
	UnitTokens       int64   `json:"unitTokens"`
	SourceURL        string  `json:"sourceUrl"`
	SourceETag       string  `json:"sourceEtag,omitempty"`
	FetchedAt        string  `json:"fetchedAt"`
	UpdatedAt        string  `json:"updatedAt"`
}

// ModelStandardAlias 把一个归一化后的上游模型 ID（或规范 slug）映射到规范模型。
type ModelStandardAlias struct {
	Alias       string
	CanonicalID string
}

// ModelsDevSyncState 是 models.dev 同步的持久化运行状态；不保存响应正文或凭证。
type ModelsDevSyncState struct {
	SourceURL       string `json:"sourceUrl"`
	ETag            string `json:"etag,omitempty"`
	LastAttemptAt   string `json:"lastAttemptAt,omitempty"`
	LastSuccessAt   string `json:"lastSuccessAt,omitempty"`
	LastHTTPStatus  int    `json:"lastHttpStatus"`
	LastNotModified bool   `json:"lastNotModified"`
	LastError       string `json:"lastError"`
	DurationMS      int64  `json:"durationMs"`
	CanonicalCount  int    `json:"canonicalCount"`
	StandardCount   int    `json:"standardCount"`
	AliasCount      int    `json:"aliasCount"`
	OfferCount      int    `json:"offerCount"`
}

const modelsDevStateColumns = `source_url, etag, last_attempt_at, last_success_at, last_http_status,
	last_not_modified, last_error, duration_ms, canonical_count, standard_count, alias_count, offer_count`

func (s *Store) saveModelsDevState(ctx context.Context, q interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}, st ModelsDevSyncState) error {
	_, err := q.ExecContext(ctx, `INSERT INTO modelsdev_sync_state
		(id, source_url, etag, last_attempt_at, last_success_at, last_http_status, last_not_modified,
		 last_error, duration_ms, canonical_count, standard_count, alias_count, offer_count)
		VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			source_url=excluded.source_url, etag=excluded.etag,
			last_attempt_at=excluded.last_attempt_at, last_success_at=excluded.last_success_at,
			last_http_status=excluded.last_http_status, last_not_modified=excluded.last_not_modified,
			last_error=excluded.last_error, duration_ms=excluded.duration_ms,
			canonical_count=excluded.canonical_count, standard_count=excluded.standard_count,
			alias_count=excluded.alias_count, offer_count=excluded.offer_count`,
		st.SourceURL, st.ETag, nullableString(st.LastAttemptAt), nullableString(st.LastSuccessAt),
		st.LastHTTPStatus, boolInt(st.LastNotModified), st.LastError, st.DurationMS,
		st.CanonicalCount, st.StandardCount, st.AliasCount, st.OfferCount)
	return err
}

func nullableString(v string) any {
	if strings.TrimSpace(v) == "" {
		return nil
	}
	return v
}

// SaveModelsDevAttempt 只更新同步运行状态（用于 304、网络失败等不替换目录的情况）。
// 旧的标准价目录保持不变，避免一次抓取失败把可用标准价清空。
func (s *Store) SaveModelsDevAttempt(ctx context.Context, st ModelsDevSyncState) error {
	if err := s.saveModelsDevState(ctx, s.db, st); err != nil {
		return fmt.Errorf("save models.dev sync state: %w", err)
	}
	return nil
}

// ReplaceModelStandards 在单个事务中替换标准价目录与别名索引，并写入成功状态。
// 任何一条插入失败都整体回滚，读侧不会看到半份目录。
func (s *Store) ReplaceModelStandards(ctx context.Context, st ModelsDevSyncState, rows []ModelStandardPrice, aliases []ModelStandardAlias) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin models.dev snapshot: %w", err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM model_standard_aliases`); err != nil {
		return fmt.Errorf("clear model standard aliases: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM model_standard_prices`); err != nil {
		return fmt.Errorf("clear model standards: %w", err)
	}
	for _, row := range rows {
		if _, err := tx.ExecContext(ctx, `INSERT INTO model_standard_prices
			(canonical_id, lab, model_key, name, official_provider, official_model_id,
			 input_usd, output_usd, cache_read_usd, cache_write_usd, currency, unit_tokens,
			 source_url, source_etag, fetched_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			row.CanonicalID, row.Lab, row.ModelKey, row.Name, row.OfficialProvider, row.OfficialModelID,
			nullTextPtr(row.InputUSD), nullTextPtr(row.OutputUSD), nullTextPtr(row.CacheReadUSD), nullTextPtr(row.CacheWriteUSD),
			row.Currency, row.UnitTokens, row.SourceURL, row.SourceETag, row.FetchedAt, row.UpdatedAt); err != nil {
			return fmt.Errorf("insert model standard %q: %w", row.CanonicalID, err)
		}
	}
	for _, alias := range aliases {
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO model_standard_aliases(alias, canonical_id) VALUES (?, ?)`, alias.Alias, alias.CanonicalID); err != nil {
			return fmt.Errorf("insert model standard alias: %w", err)
		}
	}
	if err := s.saveModelsDevState(ctx, tx, st); err != nil {
		return fmt.Errorf("save models.dev snapshot state: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit models.dev snapshot: %w", err)
	}
	return nil
}

func nullTextPtr(v *string) any {
	if v == nil {
		return nil
	}
	return *v
}

// GetModelsDevSyncState 返回当前同步状态；从未同步时返回空状态而不是错误。
func (s *Store) GetModelsDevSyncState(ctx context.Context) (ModelsDevSyncState, error) {
	var st ModelsDevSyncState
	var etag sql.NullString
	var attempt, success sql.NullString
	var notModified int
	err := s.db.QueryRowContext(ctx, `SELECT `+modelsDevStateColumns+` FROM modelsdev_sync_state WHERE id=1`).
		Scan(&st.SourceURL, &etag, &attempt, &success, &st.LastHTTPStatus, &notModified,
			&st.LastError, &st.DurationMS, &st.CanonicalCount, &st.StandardCount, &st.AliasCount, &st.OfferCount)
	if err == sql.ErrNoRows {
		return st, nil
	}
	if err != nil {
		return st, fmt.Errorf("read models.dev sync state: %w", err)
	}
	st.ETag, st.LastAttemptAt, st.LastSuccessAt = etag.String, attempt.String, success.String
	st.LastNotModified = intBool(notModified)
	return st, nil
}

func scanModelStandard(scanner interface {
	Scan(...any) error
}) (ModelStandardPrice, error) {
	var row ModelStandardPrice
	var input, output, read, write sql.NullString
	err := scanner.Scan(&row.CanonicalID, &row.Lab, &row.ModelKey, &row.Name, &row.OfficialProvider, &row.OfficialModelID,
		&input, &output, &read, &write, &row.Currency, &row.UnitTokens, &row.SourceURL, &row.SourceETag, &row.FetchedAt, &row.UpdatedAt)
	if err != nil {
		return row, err
	}
	row.InputUSD = textPtr(input)
	row.OutputUSD = textPtr(output)
	row.CacheReadUSD = textPtr(read)
	row.CacheWriteUSD = textPtr(write)
	return row, nil
}

func textPtr(v sql.NullString) *string {
	if !v.Valid {
		return nil
	}
	s := v.String
	return &s
}

const modelStandardColumns = `p.canonical_id, p.lab, p.model_key, p.name, p.official_provider, p.official_model_id,
	p.input_usd, p.output_usd, p.cache_read_usd, p.cache_write_usd, p.currency, p.unit_tokens,
	p.source_url, p.source_etag, p.fetched_at, p.updated_at`

// ListModelStandardPrices 返回当前已同步且有官方标准价的全部规范模型。
func (s *Store) ListModelStandardPrices(ctx context.Context) ([]ModelStandardPrice, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+modelStandardColumns+` FROM model_standard_prices p ORDER BY p.canonical_id`)
	if err != nil {
		return nil, fmt.Errorf("list model standards: %w", err)
	}
	defer rows.Close()
	out := make([]ModelStandardPrice, 0)
	for rows.Next() {
		row, err := scanModelStandard(rows)
		if err != nil {
			return nil, fmt.Errorf("scan model standard: %w", err)
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

// FindModelStandardsByAlias 返回归一化别名命中的全部规范模型；由调用方判定唯一或歧义。
func (s *Store) FindModelStandardsByAlias(ctx context.Context, alias string) ([]ModelStandardPrice, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+modelStandardColumns+` FROM model_standard_aliases a
		JOIN model_standard_prices p ON p.canonical_id=a.canonical_id
		WHERE a.alias=? ORDER BY p.canonical_id`, alias)
	if err != nil {
		return nil, fmt.Errorf("resolve model standard alias: %w", err)
	}
	defer rows.Close()
	out := make([]ModelStandardPrice, 0, 2)
	for rows.Next() {
		row, err := scanModelStandard(rows)
		if err != nil {
			return nil, fmt.Errorf("scan model standard alias: %w", err)
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

// ModelsDevNow 使用与项目其余存储一致的 UTC RFC3339Nano 格式。
func ModelsDevNow(t time.Time) string { return FormatTime(t) }

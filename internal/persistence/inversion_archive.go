package persistence

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

// 倒挂事件归档写入与只读查询（FR-BILL-050）。
//
// 写入与运行时 inversionBlocks 在同一个 SQLite 事务里完成：每次实际进入生效 blocked
// 的禁用周期插入一条事件并在写入时固化名称/判定/价格快照；释放只追加生命周期字段与
// 一条事件流水，不改写快照。读取仅访问 inversion_incidents / inversion_incident_events，
// 不关联也不依赖任何当前业务表。

// InversionArchiveSnapshotFunc 在打开新的倒挂事件时提供不可变快照 JSON。
// 返回 false 或空串时持久层写入最小来源标记，确保运行时禁用与归档事件仍保持一一对应。
type InversionArchiveSnapshotFunc func(tokenID int64, model, source string, blockedAt time.Time) (string, bool)

type inversionRef struct {
	tokenID int64
	model   string
}

func inversionRefOf(block domain.InversionBlock) inversionRef {
	return inversionRef{tokenID: block.TokenID, model: domain.NormalizeModelName(block.Model)}
}

func inversionActive(block domain.InversionBlock, now time.Time) bool {
	return block.State == domain.InversionBlockStateBlocked && block.Until.After(now)
}

type archivedIncidentRow struct {
	id             int64
	ref            inversionRef
	source         string
	blockedUntil   time.Time
	detectedAt     time.Time
	downstreamName string
	upstreamName   string
	siteName       string
	accountName    string
}

func loadActiveArchivedIncidentsTx(ctx context.Context, tx *sql.Tx, keyID int64) ([]archivedIncidentRow, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id, upstream_token_id, model, source, blocked_until, detected_at,
		downstream_key_name, upstream_token_name, site_name, account_name
		FROM inversion_incidents WHERE downstream_key_id=? AND state=? ORDER BY id`, keyID, domain.InversionIncidentStateBlocked)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []archivedIncidentRow
	for rows.Next() {
		var row archivedIncidentRow
		var blockedUntil string
		var detectedAt string
		if err := rows.Scan(&row.id, &row.ref.tokenID, &row.ref.model, &row.source, &blockedUntil, &detectedAt,
			&row.downstreamName, &row.upstreamName, &row.siteName, &row.accountName); err != nil {
			return nil, err
		}
		row.ref.model = domain.NormalizeModelName(row.ref.model)
		row.blockedUntil = parseTime(blockedUntil)
		row.detectedAt = parseTime(detectedAt)
		out = append(out, row)
	}
	return out, rows.Err()
}

func insertIncidentEventTx(ctx context.Context, tx *sql.Tx, incidentID int64, kind string, at, recordedAt time.Time, source, reason string) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO inversion_incident_events(incident_id, kind, at, recorded_at, source, reason)
		VALUES(?,?,?,?,?,?)`, incidentID, kind, FormatTime(at), FormatTime(recordedAt), source, reason)
	return err
}

// closeArchivedIncidentTx 只更新生命周期字段与追加释放流水；快照、名称、检测时间不可变。
func closeArchivedIncidentTx(ctx context.Context, tx *sql.Tx, incidentID int64, now, releasedAt time.Time, reason string, observeAfter time.Time, eventSource string) error {
	if releasedAt.IsZero() {
		releasedAt = now
	}
	var observeRaw any
	if !observeAfter.IsZero() {
		observeRaw = FormatTime(observeAfter)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE inversion_incidents
		SET state=?, released_at=?, release_reason=?, observe_after=COALESCE(?, observe_after), updated_at=?
		WHERE id=? AND state=?`,
		domain.InversionIncidentStateReleased, FormatTime(releasedAt), reason, observeRaw, FormatTime(now), incidentID, domain.InversionIncidentStateBlocked); err != nil {
		return err
	}
	return insertIncidentEventTx(ctx, tx, incidentID, "released", releasedAt, now, eventSource, reason)
}

func lookupIncidentNamesTx(ctx context.Context, tx *sql.Tx, keyID, tokenID int64) (downstreamName, upstreamName, siteName, accountName string, err error) {
	var policyRaw string
	err = tx.QueryRowContext(ctx, `SELECT policy FROM downstream_keys WHERE id=?`, keyID).Scan(&policyRaw)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", "", "", "", err
	}
	if err == nil {
		var policy domain.KeyPolicy
		if jsonErr := decodeJSON(policyRaw, &policy); jsonErr == nil {
			downstreamName = policy.Name
		}
	}
	err = tx.QueryRowContext(ctx, `SELECT t.name, COALESCE(s.name,''), COALESCE(a.name,'')
		FROM account_tokens t
		LEFT JOIN accounts a ON a.id=t.account_id
		LEFT JOIN sites s ON s.id=a.site_id
		WHERE t.id=?`, tokenID).Scan(&upstreamName, &siteName, &accountName)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return downstreamName, upstreamName, siteName, accountName, err
}

// syncInversionIncidentsTx 根据运行时状态的 before → next 迁移同步归档事件。
// 规则：运行时进入生效 blocked（首次自动命中、观察态/放行窗口后的新证据再命中、手动
// 禁用）打开新事件；运行时离开生效 blocked 关闭事件。活跃 blocked 在禁用期内保持不变
// 不产生重复事件；被新的手动禁用覆盖时旧事件以 superseded 关闭、新事件另起一条。
func syncInversionIncidentsTx(
	ctx context.Context, tx *sql.Tx, keyID int64, now time.Time,
	before, next []domain.InversionBlock, archiveFn InversionArchiveSnapshotFunc,
) error {
	beforeBy := make(map[inversionRef]domain.InversionBlock, len(before))
	for _, block := range before {
		block.Model = domain.NormalizeModelName(block.Model)
		beforeBy[inversionRefOf(block)] = block
	}
	nextBy := make(map[inversionRef]domain.InversionBlock, len(next))
	for _, block := range next {
		block.Model = domain.NormalizeModelName(block.Model)
		nextBy[inversionRefOf(block)] = block
	}
	activeRows, err := loadActiveArchivedIncidentsTx(ctx, tx, keyID)
	if err != nil {
		return err
	}
	// 1) 关闭或保留已有活跃归档事件。
	for _, inc := range activeRows {
		b, hadBefore := beforeBy[inc.ref]
		n, hasNext := nextBy[inc.ref]
		beforeActive := hadBefore && inversionActive(b, now)
		nextActive := hasNext && inversionActive(n, now)
		continuation := beforeActive && nextActive && n.Source == b.Source && n.Until.Equal(b.Until)
		if continuation {
			continue
		}
		reason := domain.InversionReleaseExpired
		releasedAt := inc.blockedUntil
		eventSource := inc.source
		if beforeActive {
			releasedAt = now
			switch {
			case nextActive:
				reason = domain.InversionReleaseSuperseded
				eventSource = n.Source
			case hasNext && n.State == domain.InversionBlockStateReleased:
				reason = domain.InversionReleaseManual
				eventSource = domain.InversionBlockSourceManual
			case hasNext && n.State == domain.InversionBlockStateObserving:
				reason = domain.InversionReleaseExpired
				releasedAt = b.Until
			default:
				reason = domain.InversionReleaseExpired
				releasedAt = b.Until
			}
		}
		if releasedAt.IsZero() {
			releasedAt = now
		}
		var observeAfter time.Time
		if hasNext && !n.ObserveAfter.IsZero() {
			observeAfter = n.ObserveAfter
		} else {
			observeAfter = releasedAt
		}
		if err := closeArchivedIncidentTx(ctx, tx, inc.id, now, releasedAt, reason, observeAfter, eventSource); err != nil {
			return err
		}
	}
	// 2) 为新的生效 blocked 打开事件（按 tokenId/model 排序，保证生成顺序稳定）。
	refs := make([]inversionRef, 0, len(nextBy))
	for ref, n := range nextBy {
		if !inversionActive(n, now) {
			continue
		}
		if b, hadBefore := beforeBy[ref]; hadBefore && inversionActive(b, now) && n.Source == b.Source && n.Until.Equal(b.Until) {
			continue // 仍是同一禁用周期（含升级前遗留、尚未归档的活跃记录，不补造历史）
		}
		refs = append(refs, ref)
	}
	sort.Slice(refs, func(i, j int) bool {
		if refs[i].tokenID != refs[j].tokenID {
			return refs[i].tokenID < refs[j].tokenID
		}
		return refs[i].model < refs[j].model
	})
	for _, ref := range refs {
		n := nextBy[ref]
		snapshot := ""
		if archiveFn != nil {
			if raw, ok := archiveFn(ref.tokenID, ref.model, n.Source, now); ok {
				snapshot = strings.TrimSpace(raw)
			}
		}
		if snapshot == "" || !json.Valid([]byte(snapshot)) {
			snapshot = fmt.Sprintf(`{"schema":1,"source":%q,"trigger":"minimal","model":%q,"capturedAt":%q}`,
				n.Source, ref.model, FormatTime(now))
		}
		downstreamName, upstreamName, siteName, accountName, err := lookupIncidentNamesTx(ctx, tx, keyID, ref.tokenID)
		if err != nil {
			return err
		}
		var previousID int64
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(id),0) FROM inversion_incidents
			WHERE downstream_key_id=? AND upstream_token_id=? AND model=?`, keyID, ref.tokenID, ref.model).Scan(&previousID); err != nil {
			return err
		}
		blockedAt := n.UpdatedAt
		if blockedAt.IsZero() {
			blockedAt = now
		}
		res, err := tx.ExecContext(ctx, `INSERT INTO inversion_incidents(
			downstream_key_id, downstream_key_name, upstream_token_id, upstream_token_name, site_name, account_name,
			model, source, state, detected_at, blocked_until, previous_incident_id, snapshot_json, created_at, updated_at)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			keyID, downstreamName, ref.tokenID, upstreamName, siteName, accountName,
			ref.model, n.Source, domain.InversionIncidentStateBlocked, FormatTime(blockedAt), FormatTime(n.Until), previousID, snapshot, FormatTime(blockedAt), FormatTime(blockedAt))
		if err != nil {
			return err
		}
		incidentID, err := res.LastInsertId()
		if err != nil {
			return err
		}
		if err := insertIncidentEventTx(ctx, tx, incidentID, "blocked", blockedAt, blockedAt, n.Source, ""); err != nil {
			return err
		}
	}
	return nil
}

// ListInversionIncidents 读取归档列表；只访问归档表，不关联任何当前业务表。
func (s *Store) ListInversionIncidents(ctx context.Context, f domain.InversionIncidentFilter) ([]domain.InversionIncident, int, error) {
	if f.Page <= 0 {
		f.Page = 1
	}
	if f.PageSize <= 0 {
		f.PageSize = 20
	}
	if f.PageSize > 100 {
		f.PageSize = 100
	}
	where := []string{"1=1"}
	args := []any{}
	if f.DownstreamKeyID > 0 {
		where = append(where, "downstream_key_id=?")
		args = append(args, f.DownstreamKeyID)
	}
	if f.UpstreamTokenID > 0 {
		where = append(where, "upstream_token_id=?")
		args = append(args, f.UpstreamTokenID)
	}
	if m := domain.NormalizeModelName(f.Model); m != "" {
		where = append(where, "model=?")
		args = append(args, m)
	}
	if f.Source != "" {
		where = append(where, "source=?")
		args = append(args, f.Source)
	}
	if f.State != "" {
		where = append(where, "state=?")
		args = append(args, f.State)
	}
	if q := strings.TrimSpace(strings.ToLower(f.Query)); q != "" {
		like := "%" + escapeLike(q) + "%"
		where = append(where, `(lower(downstream_key_name) LIKE ? ESCAPE '\' OR lower(upstream_token_name) LIKE ? ESCAPE '\' OR lower(site_name) LIKE ? ESCAPE '\' OR lower(account_name) LIKE ? ESCAPE '\' OR lower(model) LIKE ? ESCAPE '\')`)
		args = append(args, like, like, like, like, like)
	}
	if f.From != nil {
		where = append(where, "julianday(detected_at) >= julianday(?)")
		args = append(args, FormatTime(*f.From))
	}
	if f.To != nil {
		where = append(where, "julianday(detected_at) < julianday(?)")
		args = append(args, FormatTime(*f.To))
	}
	cond := strings.Join(where, " AND ")
	var total int
	if err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM inversion_incidents WHERE "+cond, args...).Scan(&total); err != nil {
		return nil, 0, wrap("count inversion incidents", err)
	}
	queryArgs := append(append([]any{}, args...), f.PageSize, (f.Page-1)*f.PageSize)
	rows, err := s.db.QueryContext(ctx, `SELECT id, downstream_key_id, downstream_key_name, upstream_token_id, upstream_token_name,
		site_name, account_name, model, source, state, detected_at, blocked_until, released_at, release_reason, observe_after,
		previous_incident_id, created_at, updated_at
		FROM inversion_incidents WHERE `+cond+` ORDER BY id DESC LIMIT ? OFFSET ?`, queryArgs...)
	if err != nil {
		return nil, 0, wrap("list inversion incidents", err)
	}
	defer rows.Close()
	out := make([]domain.InversionIncident, 0)
	for rows.Next() {
		inc, err := scanIncident(rows, false)
		if err != nil {
			return nil, 0, wrap("scan inversion incident", err)
		}
		out = append(out, inc)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, wrap("iterate inversion incidents", err)
	}
	return out, total, nil
}

func escapeLike(raw string) string {
	replacer := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return replacer.Replace(raw)
}

type incidentRowScanner interface {
	Scan(dest ...any) error
}

func scanIncident(sc incidentRowScanner, withSnapshot bool) (domain.InversionIncident, error) {
	var inc domain.InversionIncident
	var detectedAt, blockedUntil, releasedAt, observeAfter, createdAt, updatedAt string
	var snapshotRaw string
	dest := []any{&inc.ID, &inc.DownstreamKeyID, &inc.DownstreamKeyName, &inc.UpstreamTokenID, &inc.UpstreamTokenName,
		&inc.SiteName, &inc.AccountName, &inc.Model, &inc.Source, &inc.State, &detectedAt, &blockedUntil,
		&releasedAt, &inc.ReleaseReason, &observeAfter, &inc.PreviousIncidentID, &createdAt, &updatedAt}
	if withSnapshot {
		dest = append(dest, &snapshotRaw)
	}
	if err := sc.Scan(dest...); err != nil {
		return inc, err
	}
	inc.Model = domain.NormalizeModelName(inc.Model)
	inc.DetectedAt = parseTime(detectedAt)
	inc.BlockedUntil = parseTime(blockedUntil)
	if releasedAt != "" {
		if t := parseTime(releasedAt); !t.IsZero() {
			inc.ReleasedAt = &t
		}
	}
	if observeAfter != "" {
		if t := parseTime(observeAfter); !t.IsZero() {
			inc.ObserveAfter = &t
		}
	}
	if withSnapshot {
		var snapshot any
		if strings.TrimSpace(snapshotRaw) != "" && json.Unmarshal([]byte(snapshotRaw), &snapshot) == nil {
			inc.Snapshot = snapshot
		}
	}
	return inc, nil
}

// GetInversionIncident 读取单条归档事件（含冻结快照与生命周期流水）；只读归档两张表。
func (s *Store) GetInversionIncident(ctx context.Context, id int64) (domain.InversionIncident, error) {
	if id <= 0 {
		return domain.InversionIncident{}, ErrNotFound
	}
	row := s.db.QueryRowContext(ctx, `SELECT id, downstream_key_id, downstream_key_name, upstream_token_id, upstream_token_name,
		site_name, account_name, model, source, state, detected_at, blocked_until, released_at, release_reason, observe_after,
		previous_incident_id, created_at, updated_at, snapshot_json
		FROM inversion_incidents WHERE id=?`, id)
	inc, err := scanIncident(row, true)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.InversionIncident{}, ErrNotFound
	}
	if err != nil {
		return domain.InversionIncident{}, wrap("get inversion incident", err)
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id, incident_id, kind, at, recorded_at, source, reason
		FROM inversion_incident_events WHERE incident_id=? ORDER BY id`, id)
	if err != nil {
		return domain.InversionIncident{}, wrap("list inversion incident events", err)
	}
	defer rows.Close()
	inc.Events = make([]domain.InversionIncidentEvent, 0)
	for rows.Next() {
		var ev domain.InversionIncidentEvent
		var at, recordedAt string
		if err := rows.Scan(&ev.ID, &ev.IncidentID, &ev.Kind, &at, &recordedAt, &ev.Source, &ev.Reason); err != nil {
			return domain.InversionIncident{}, wrap("scan inversion incident event", err)
		}
		ev.At = parseTime(at)
		ev.RecordedAt = parseTime(recordedAt)
		inc.Events = append(inc.Events, ev)
	}
	if err := rows.Err(); err != nil {
		return domain.InversionIncident{}, wrap("iterate inversion incident events", err)
	}
	return inc, nil
}

package modelsdev

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"modelharbor/internal/persistence"
)

const (
	DefaultURL      = "https://models.dev/api.json"
	DefaultInterval = 6 * time.Hour
	DefaultTimeout  = 30 * time.Second
	DefaultMaxBytes = 32 << 20
)

// Options 是同步节拍与拉取限制；零值走安全默认。URL 仅应由可信配置提供。
type Options struct {
	URL      string
	Interval time.Duration
	Timeout  time.Duration
	MaxBytes int64
}

func (o Options) normalized() Options {
	o.URL = strings.TrimSpace(o.URL)
	if o.URL == "" {
		o.URL = DefaultURL
	}
	if o.Interval <= 0 {
		o.Interval = DefaultInterval
	}
	if o.Timeout <= 0 {
		o.Timeout = DefaultTimeout
	}
	if o.MaxBytes <= 0 {
		o.MaxBytes = DefaultMaxBytes
	}
	return o
}

// Error 带稳定分类码；不包含响应正文或任何凭证。
type Error struct {
	Code   string
	Status int
	Err    error
}

func (e *Error) Error() string {
	if e.Err != nil {
		return e.Code + ": " + e.Err.Error()
	}
	return e.Code
}

func (e *Error) Unwrap() error { return e.Err }

// Worker 拉取公开的 models.dev 目录并原子替换本地标准价快照。
// 它不依赖网关请求路径；一次拉取失败不会清空上次成功目录。
type Worker struct {
	store  *persistence.Store
	logger *slog.Logger
	opts   Options
	client *http.Client
	runMu  sync.Mutex
}

func NewWorker(store *persistence.Store, logger *slog.Logger, opts Options) *Worker {
	opts = opts.normalized()
	if logger == nil {
		logger = slog.Default()
	}
	return &Worker{
		store: store, logger: logger, opts: opts,
		client: &http.Client{
			Timeout:       opts.Timeout,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

func (w *Worker) Options() Options { return w.opts }

// Start 立即同步一次，之后按 Interval 周期同步；ctx 取消后退出。
func (w *Worker) Start(ctx context.Context) {
	_ = w.RunOnce(ctx)
	ticker := time.NewTicker(w.opts.Interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			_ = w.RunOnce(ctx)
		}
	}
}

// RunOnce 执行一次同步；同一 Worker 同时只允许一个同步在途，手动触发撞上进行中返回错误。
func (w *Worker) RunOnce(ctx context.Context) error {
	if w == nil || w.store == nil {
		return &Error{Code: "storage_unavailable"}
	}
	if !w.runMu.TryLock() {
		return &Error{Code: "sync_in_progress"}
	}
	defer w.runMu.Unlock()
	started := time.Now()
	now := started.UTC()
	nowText := persistence.ModelsDevNow(now)
	prev, err := w.store.GetModelsDevSyncState(ctx)
	if err != nil {
		return w.fail(ctx, prev, nowText, 0, started, &Error{Code: "storage_failed", Err: err})
	}
	if prev.SourceURL == "" {
		prev.SourceURL = w.opts.URL
	}
	reqCtx, cancel := context.WithTimeout(ctx, w.opts.Timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, w.opts.URL, nil)
	if err != nil {
		return w.fail(ctx, prev, nowText, 0, started, &Error{Code: "invalid_url", Err: err})
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "ModelHarbor/modelsdev-standard-sync")
	if prev.ETag != "" {
		req.Header.Set("If-None-Match", prev.ETag)
	}
	resp, err := w.client.Do(req)
	if err != nil {
		code := "network_error"
		var netErr interface{ Timeout() bool }
		if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
			code = "timeout"
		}
		return w.fail(ctx, prev, nowText, 0, started, &Error{Code: code, Err: err})
	}
	defer resp.Body.Close()
	duration := time.Since(started).Milliseconds()
	if resp.StatusCode == http.StatusNotModified {
		next := prev
		next.SourceURL = w.opts.URL
		if etag := strings.TrimSpace(resp.Header.Get("ETag")); etag != "" {
			next.ETag = etag
		}
		next.LastAttemptAt, next.LastSuccessAt = nowText, nowText
		next.LastHTTPStatus, next.LastNotModified, next.LastError, next.DurationMS = http.StatusNotModified, true, "", duration
		if err := w.store.SaveModelsDevAttempt(context.WithoutCancel(ctx), next); err != nil {
			return w.fail(ctx, prev, nowText, resp.StatusCode, started, &Error{Code: "storage_failed", Err: err})
		}
		w.logger.Info("modelsdev.sync_not_modified", "status", resp.StatusCode, "durationMs", duration, "standards", next.StandardCount)
		return nil
	}
	if resp.StatusCode != http.StatusOK {
		return w.fail(ctx, prev, nowText, resp.StatusCode, started, &Error{Code: "http_status", Status: resp.StatusCode})
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, w.opts.MaxBytes+1))
	if err != nil {
		code := "read_failed"
		var netErr interface{ Timeout() bool }
		if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
			code = "timeout"
		}
		return w.fail(ctx, prev, nowText, resp.StatusCode, started, &Error{Code: code, Err: err})
	}
	if int64(len(body)) > w.opts.MaxBytes {
		return w.fail(ctx, prev, nowText, resp.StatusCode, started, &Error{Code: "response_too_large"})
	}
	standards, aliases, stats, err := BuildCatalog(body)
	if err != nil {
		return w.fail(ctx, prev, nowText, resp.StatusCode, started, &Error{Code: "decode_failed", Err: err})
	}
	etag := strings.TrimSpace(resp.Header.Get("ETag"))
	if len(etag) > 256 {
		etag = ""
	}
	for i := range standards {
		standards[i].SourceURL, standards[i].SourceETag = w.opts.URL, etag
		standards[i].FetchedAt, standards[i].UpdatedAt = nowText, nowText
	}
	next := persistence.ModelsDevSyncState{
		SourceURL: w.opts.URL, ETag: etag, LastAttemptAt: nowText, LastSuccessAt: nowText,
		LastHTTPStatus: http.StatusOK, LastNotModified: false, LastError: "",
		DurationMS: time.Since(started).Milliseconds(), CanonicalCount: stats.CanonicalModels,
		StandardCount: stats.StandardPrices, AliasCount: len(aliases), OfferCount: stats.Offers,
	}
	if err := w.store.ReplaceModelStandards(context.WithoutCancel(ctx), next, standards, aliases); err != nil {
		return w.fail(ctx, prev, nowText, http.StatusOK, started, &Error{Code: "storage_failed", Err: err})
	}
	w.logger.Info("modelsdev.sync_succeeded", "status", http.StatusOK, "durationMs", next.DurationMS,
		"offers", next.OfferCount, "canonicalModels", next.CanonicalCount, "standardPrices", next.StandardCount,
		"aliases", next.AliasCount, "officialAmbiguous", stats.Ambiguous, "officialMissing", stats.StandardMissing)
	return nil
}

func (w *Worker) fail(ctx context.Context, prev persistence.ModelsDevSyncState, attempt string, status int, started time.Time, cause *Error) error {
	next := prev
	if next.SourceURL == "" {
		next.SourceURL = w.opts.URL
	}
	next.LastAttemptAt = attempt
	next.LastHTTPStatus = status
	next.LastNotModified = false
	next.LastError = cause.Code
	next.DurationMS = time.Since(started).Milliseconds()
	saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := w.store.SaveModelsDevAttempt(saveCtx, next); err != nil {
		w.logger.Warn("modelsdev.sync_state_save_failed", "errorCode", "storage_failed")
	}
	w.logger.Warn("modelsdev.sync_failed", "errorCode", cause.Code, "status", status, "durationMs", next.DurationMS)
	return cause
}

package gateway

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"time"

	"modelharbor/internal/domain"
)

// FR-RT-047 / NFR-SEC-016：请求失败诊断原文的受限捕获。
//
// 仅在失败场景把上游错误原文（或本地传输错误说明）保存到 proxy_attempts.data，
// 供管理员请求详情排查；上限 64 KiB，响应体读取有 2 秒超时保护。捕获内容：
//   - 绝不写入 slog/运行日志、遥测；
//   - 绝不返回给下游客户端；
//   - 绝不捕获成功响应正文、请求正文、认证头或密钥。
const (
	// errorDetailMaxBytes 是单条 errorDetail 的字节上限（64 KiB）；超出只保留开头。
	errorDetailMaxBytes = 64 << 10
	// errorDetailReadTimeout 是读取上游错误正文的最长等待；坏上游不能拖到整条路由超时。
	errorDetailReadTimeout = 2 * time.Second
)

// errorDetailCapture 是一次失败尝试要落库的诊断原文（FR-RT-047）。
// Text 为空时仍保留 Source（例如上游返回空正文）；Truncated 仅在确有截断时为 true。
type errorDetailCapture struct {
	Text      string
	Source    string
	Truncated bool
}

func (c errorDetailCapture) applyTo(data *domain.AttemptData) {
	data.ErrorDetail = c.Text
	data.ErrorDetailSource = c.Source
	data.ErrorDetailTruncated = c.Truncated
}

// withErrorDetail 返回带诊断原文的 AttemptData 副本；空正文只带来源、不写 detail。
func withErrorDetail(data domain.AttemptData, detail errorDetailCapture) domain.AttemptData {
	detail.applyTo(&data)
	return data
}

// stripAttemptErrorDetailsForSnapshot 返回尝试链快照副本，剔除 errorDetail*：
// FR-RT-047 / NFR-SEC-016 规定诊断原文只写 proxy_attempts.data，不在
// proxy_requests.data.attempts[] 中重复存储；名称/错误码/usage 等其余字段原样保留。
func stripAttemptErrorDetailsForSnapshot(attempts []domain.Attempt) []domain.Attempt {
	out := make([]domain.Attempt, len(attempts))
	for i := range attempts {
		out[i] = attempts[i]
		out[i].Data.ErrorDetail = ""
		out[i].Data.ErrorDetailSource = ""
		out[i].Data.ErrorDetailTruncated = false
	}
	return out
}

// boundedErrorDetail 把原文按字节截断到 64 KiB：不 trim、不转义、不改写，
// 超过上限时只保留前 64 KiB 并返回 truncated=true（FR-RT-047）。
func boundedErrorDetail(raw []byte) (string, bool) {
	if len(raw) > errorDetailMaxBytes {
		return string(raw[:errorDetailMaxBytes]), true
	}
	return string(raw), false
}

// readBoundedErrorDetail 读取最多 64 KiB+1 字节以判断是否截断，并带超时保护。
//
// net/http 的响应体读取跟随请求上下文，无法单独为它设 deadline；这里用定时器 +
// 关闭响应体来解除阻塞（http.Response.Body 的 Close 可取消并发 Read）。超时或读失败
// 都不返回部分正文，由调用方写本地说明（upstream_body_read_error）。
func readBoundedErrorDetail(body io.ReadCloser, timeout time.Duration) (string, bool, error) {
	if body == nil {
		return "", false, errors.New("上游响应体为空")
	}
	if timeout <= 0 {
		timeout = errorDetailReadTimeout
	}
	type readResult struct {
		data []byte
		err  error
	}
	done := make(chan readResult, 1)
	go func() {
		data, err := io.ReadAll(io.LimitReader(body, int64(errorDetailMaxBytes)+1))
		done <- readResult{data: data, err: err}
	}()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case res := <-done:
		if res.err != nil {
			return "", false, res.err
		}
		detail, truncated := boundedErrorDetail(res.data)
		return detail, truncated, nil
	case <-timer.C:
		// 关闭响应体以唤醒仍阻塞在 Read 的 goroutine；done 带缓冲，goroutine 不会泄漏。
		_ = body.Close()
		return "", false, fmt.Errorf("读取上游错误正文超时（%s）", timeout)
	}
}

// captureHTTPErrorBody 读取上游响应体并生成失败诊断原文（FR-RT-047 / NFR-SEC-016）。
// 上游非 2xx 与"2xx 但非 SSE"共用：最多保留 64 KiB；读取最多等 2 秒；读失败/超时
// 时只记录本地说明并标 upstream_body_read_error。调用返回时响应体已关闭。
func captureHTTPErrorBody(resp *http.Response) errorDetailCapture {
	return captureHTTPErrorBodyWithTimeout(resp, errorDetailReadTimeout)
}

func captureHTTPErrorBodyWithTimeout(resp *http.Response, timeout time.Duration) errorDetailCapture {
	if resp == nil || resp.Body == nil {
		return errorDetailCapture{
			Text:   "上游响应体为空",
			Source: domain.ErrorDetailSourceBodyReadError,
		}
	}
	defer resp.Body.Close()
	detail, truncated, err := readBoundedErrorDetail(resp.Body, timeout)
	if err != nil {
		return errorDetailCapture{Text: localErrorDetail(err), Source: domain.ErrorDetailSourceBodyReadError}
	}
	return errorDetailCapture{Text: detail, Source: domain.ErrorDetailSourceHTTPBody, Truncated: truncated}
}

// errorDetailURLPattern 匹配完整 URL；传输错误说明里出现时用 [url] 脱敏，
// 降低原文把完整上游地址带进管理员详情的风险（NFR-SEC-016）。
var errorDetailURLPattern = regexp.MustCompile(`https?://[^\s"'<>]+`)

// errorDetailCause 取错误链中最内层的本地说明：*url.Error 的 Err 字段不含完整 URL，
// 用它替代 url.Error.Error()（后者会带上完整请求地址）。
func errorDetailCause(err error) string {
	if err == nil {
		return ""
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) && urlErr.Err != nil {
		return urlErr.Err.Error()
	}
	return err.Error()
}

func sanitizeErrorDetailURLs(text string) string {
	return errorDetailURLPattern.ReplaceAllString(text, "[url]")
}

// localErrorDetail 把本地读取/传输错误转成 detail：脱敏 URL 并同样限制 64 KiB。
func localErrorDetail(err error) string {
	if err == nil {
		return ""
	}
	text := sanitizeErrorDetailURLs(errorDetailCause(err))
	detail, _ := boundedErrorDetail([]byte(text))
	return detail
}

// transportErrorCapture 生成 Forward 传输错误的诊断原文（source=transport_error）。
// 只取内层 cause 并脱敏 URL；客户端主动取消的分支不调用它（不记原文）。
func transportErrorCapture(err error) errorDetailCapture {
	capture := errorDetailCapture{Source: domain.ErrorDetailSourceTransport}
	if err == nil {
		return capture
	}
	text := sanitizeErrorDetailURLs(errorDetailCause(err))
	capture.Text, capture.Truncated = boundedErrorDetail([]byte(text))
	return capture
}

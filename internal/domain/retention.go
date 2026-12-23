package domain

// Request-log retention defaults and validation bounds (MH-SPEC-09 NFR-REL-009).
const (
	RequestLogRetentionDaysDefault = 30
	RequestLogRetentionDaysMin     = 1
	RequestLogRetentionDaysMax     = 3650
)

// RequestLogRetentionSettings is the admin-editable request-log retention value.
// Only the detailed request/attempt rows are in scope; financial tables are not.
type RequestLogRetentionSettings struct {
	RequestLogRetentionDays int `json:"requestLogRetentionDays"`
}

func DefaultRequestLogRetentionSettings() RequestLogRetentionSettings {
	return RequestLogRetentionSettings{RequestLogRetentionDays: RequestLogRetentionDaysDefault}
}

// NormalizeRequestLogRetentionDays maps a zero/invalid fallback (for example a test
// config literal) to the documented default. API/env validation rejects bad input
// before it reaches this helper.
func NormalizeRequestLogRetentionDays(days int) int {
	if days < RequestLogRetentionDaysMin || days > RequestLogRetentionDaysMax {
		return RequestLogRetentionDaysDefault
	}
	return days
}

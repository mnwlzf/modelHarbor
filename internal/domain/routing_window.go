package domain

import "time"

// RoutingWindow 是路由塔台 / 池谱快照的流量统计窗口（FR-UI-034 / DEC-044）。
// 仅约束 proxy_requests / proxy_attempts 的流量统计；站点、账号、Key、目录、探测证据
// 仍是当前供给与当前有效状态，不随时间窗口截断。
type RoutingWindow string

const (
	RoutingWindow7d  RoutingWindow = "7d"
	RoutingWindow30d RoutingWindow = "30d"
	RoutingWindowAll RoutingWindow = "all"

	// DefaultRoutingWindow 是未传 window 时的默认窗口：近 7 天，避免全库扫描拖慢首屏。
	DefaultRoutingWindow = RoutingWindow7d
)

// ParseRoutingWindow 解析并校验查询参数 window；空值回退默认窗口，未知值返回 false。
func ParseRoutingWindow(raw string) (RoutingWindow, bool) {
	switch RoutingWindow(raw) {
	case "", RoutingWindow7d:
		return RoutingWindow7d, true
	case RoutingWindow30d:
		return RoutingWindow30d, true
	case RoutingWindowAll:
		return RoutingWindowAll, true
	default:
		return "", false
	}
}

// Start 返回有界窗口的包含式起点 cutoff（UTC），all 返回 (zero, false)。
func (w RoutingWindow) Start(now time.Time) (time.Time, bool) {
	switch w {
	case RoutingWindowAll:
		return time.Time{}, false
	case RoutingWindow30d:
		return now.UTC().Add(-30 * 24 * time.Hour), true
	case RoutingWindow7d:
		return now.UTC().Add(-7 * 24 * time.Hour), true
	default:
		return now.UTC().Add(-7 * 24 * time.Hour), true
	}
}

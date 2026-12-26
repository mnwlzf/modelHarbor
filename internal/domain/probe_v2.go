package domain

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

// ProbePriorityTarget 是运营指定的重点清单行（FR-POOL-050/052），
// 文本配置格式为每行 `tokenId|model|protocol`。
type ProbePriorityTarget struct {
	TokenID  int64
	Model    string
	Protocol string
}

// ParseProbePriorityTargets 解析并校验重点清单；空行忽略，重复项保留首次。
// 任何非法行都返回错误，由管理 API 明确拒绝而不是静默丢弃。
func ParseProbePriorityTargets(raw string) ([]ProbePriorityTarget, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	seen := make(map[string]bool)
	out := make([]ProbePriorityTarget, 0)
	for idx, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if len(line) > ProbeSchedulingTargetMaxLength {
			return nil, fmt.Errorf("priorityTargets line %d exceeds %d chars", idx+1, ProbeSchedulingTargetMaxLength)
		}
		parts := strings.Split(line, "|")
		if len(parts) != 3 {
			return nil, fmt.Errorf("priorityTargets line %d must be tokenId|model|protocol", idx+1)
		}
		tokenID, err := strconv.ParseInt(strings.TrimSpace(parts[0]), 10, 64)
		model := strings.TrimSpace(parts[1])
		protocol := strings.TrimSpace(parts[2])
		if err != nil || tokenID <= 0 || model == "" || protocol == "" {
			return nil, fmt.Errorf("priorityTargets line %d must be tokenId|model|protocol with positive tokenId and non-empty model/protocol", idx+1)
		}
		key := fmt.Sprintf("%d\x00%s\x00%s", tokenID, model, protocol)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, ProbePriorityTarget{TokenID: tokenID, Model: model, Protocol: protocol})
		if len(out) > ProbeSchedulingTargetsMaxLines {
			return nil, fmt.Errorf("priorityTargets exceeds %d entries", ProbeSchedulingTargetsMaxLines)
		}
	}
	return out, nil
}

// ProbeStaggerWindow 返回错峰可用窗口 W = max(0, validity/3 - R)（FR-POOL-052）。
// 基础复核起点是有效期 2/3 处（文本 24h 即 +16h），R 是留给失败重试的安全余量。
func ProbeStaggerWindow(validity time.Duration, safetyMinutes int) time.Duration {
	if validity <= 0 {
		return 0
	}
	w := validity/3 - time.Duration(safetyMinutes)*time.Minute
	if w < 0 {
		return 0
	}
	return w
}

// ProbeClampStaggerOffset 把 offset 收敛到 [0, W) 秒。W=0 时返回 0。
func ProbeClampStaggerOffset(offsetSeconds int, validity time.Duration, safetyMinutes int) int {
	if offsetSeconds < 0 {
		offsetSeconds = 0
	}
	w := ProbeStaggerWindow(validity, safetyMinutes)
	limit := int(w / time.Second)
	if limit <= 0 {
		return 0
	}
	if offsetSeconds >= limit {
		offsetSeconds = limit - 1
	}
	return offsetSeconds
}

// ProbeReviewStart 计算通过时刻 testedAt 对应的下一次开始检查时间：
// testedAt + validity - validity/3 + offset。不改有效期本身。
func ProbeReviewStart(testedAt time.Time, validity time.Duration, offsetSeconds, safetyMinutes int) time.Time {
	offsetSeconds = ProbeClampStaggerOffset(offsetSeconds, validity, safetyMinutes)
	return testedAt.Add(validity - validity/3 + time.Duration(offsetSeconds)*time.Second)
}

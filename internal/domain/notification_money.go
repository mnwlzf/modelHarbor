package domain

import (
	"fmt"
	"math"
	"math/big"
	"regexp"
	"strconv"
	"strings"
)

// 金额只用于十进制比较和字符串展示，绝不通过 float 保存阈值或执行路由/计费计算。
var usdDecimalPattern = regexp.MustCompile(`^[0-9]{1,12}(\.[0-9]{1,6})?$`)

// NormalizeUSDThreshold validates an API decimal amount and normalizes it to six places.
func NormalizeUSDThreshold(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if !usdDecimalPattern.MatchString(raw) {
		return "", fmt.Errorf("金额须为非负十进制字符串，最多 6 位小数")
	}
	value, ok := new(big.Rat).SetString(raw)
	if !ok {
		return "", fmt.Errorf("金额不是合法十进制数")
	}
	scaled := new(big.Rat).Mul(value, big.NewRat(1_000_000, 1))
	if !scaled.IsInt() {
		return "", fmt.Errorf("金额最多 6 位小数")
	}
	micro := scaled.Num().Int64()
	if micro < 0 || micro > 999_999_999_999_000_000 {
		return "", fmt.Errorf("金额超出范围")
	}
	return formatMicro(micro), nil
}

func formatMicro(micro int64) string {
	negative := micro < 0
	if negative {
		micro = -micro
	}
	integer := micro / 1_000_000
	fraction := micro % 1_000_000
	text := fmt.Sprintf("%d.%06d", integer, fraction)
	if negative {
		return "-" + text
	}
	return text
}

// FormatSnapshotBalanceUSD rounds the already-received upstream float balance to
// the existing six-decimal USD display precision. Missing/non-finite values are unknown.
func FormatSnapshotBalanceUSD(value *float64) *string {
	if value == nil || math.IsNaN(*value) || math.IsInf(*value, 0) {
		return nil
	}
	text := strconv.FormatFloat(*value, 'f', 6, 64)
	// Values outside the threshold range remain explicit instead of silently becoming zero.
	result := text
	return &result
}

// CompareUSD compares two normalized non-negative decimal strings.
func CompareUSD(a, b string) (int, error) {
	left, ok := new(big.Rat).SetString(strings.TrimSpace(a))
	if !ok {
		return 0, fmt.Errorf("invalid decimal amount")
	}
	right, ok := new(big.Rat).SetString(strings.TrimSpace(b))
	if !ok {
		return 0, fmt.Errorf("invalid decimal amount")
	}
	return left.Cmp(right), nil
}

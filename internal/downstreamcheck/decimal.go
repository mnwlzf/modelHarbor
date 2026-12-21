package downstreamcheck

import (
	"math"
	"math/big"
	"strconv"
	"strings"

	"modelharbor/internal/domain"
)

// 金额/倍率小工具（FR-BILL-040）：一律精确十进制有理数，禁止用 float 承载金额。
// 浮点倍率（来自策略/快照的 float64）只按最短十进制表示转成字符串后再进 big.Rat。

var (
	ratOne     = big.NewRat(1, 1)
	ratHundred = big.NewRat(100, 1)
	ratMillion = big.NewRat(1000000, 1)
)

// floatRateRat 把浮点倍率按最短十进制字符串转成精确有理数；NaN/Inf 视为未知。
func floatRateRat(v float64) (*big.Rat, bool) {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return nil, false
	}
	text := strconv.FormatFloat(v, 'f', -1, 64)
	r, ok := new(big.Rat).SetString(text)
	if !ok {
		return nil, false
	}
	return r, true
}

// parseRat 解析十进制字符串；nil/非法 → (nil, false)。
func parseRat(raw *string) (*big.Rat, bool) {
	if raw == nil {
		return nil, false
	}
	text := strings.TrimSpace(*raw)
	if text == "" {
		return nil, false
	}
	r, ok := new(big.Rat).SetString(text)
	if !ok {
		return nil, false
	}
	return r, true
}

// ratText 输出精确十进制字符串：最多 18 位小数、裁剪尾零、负零归一为 "0"
// （与项目金额输出 domain.CostText 同口径）。
func ratText(r *big.Rat) string {
	if r == nil {
		return ""
	}
	return domain.CostText(r)
}

// ratPtr 是 ratText 的指针版本；nil 保持 nil（未知不补 0）。
func ratPtr(r *big.Rat) *string {
	if r == nil {
		return nil
	}
	s := ratText(r)
	return &s
}

// strPtr 返回字符串指针副本。
func strPtr(s string) *string { return &s }

// cloneStr 复制字符串指针；nil 保持 nil。
func cloneStr(p *string) *string {
	if p == nil {
		return nil
	}
	s := *p
	return &s
}

// subRat 返回 a − b（新值，不改写入参）。
func subRat(a, b *big.Rat) *big.Rat { return new(big.Rat).Sub(a, b) }

// mulRat 返回 a × b（新值）。
func mulRat(a, b *big.Rat) *big.Rat { return new(big.Rat).Mul(a, b) }

// percentOf 返回 part ÷ whole × 100；whole ≤ 0 → nil。
func percentOf(part, whole *big.Rat) *big.Rat {
	if part == nil || whole == nil || whole.Sign() <= 0 {
		return nil
	}
	return new(big.Rat).Quo(new(big.Rat).Mul(part, ratHundred), whole)
}

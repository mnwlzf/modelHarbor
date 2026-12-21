// Package modelsdev 定时同步 models.dev 的模型标准价目录，并提供标准价锚点计算。
//
// 口径（不是仅针对当前几个模型写死）：
//   - models.dev/api.json 同时包含各 Provider 的报价；每个模型条目带 canonical_model_id；
//   - 标准价取“官方首方基础档”：provider id 与 canonical_model_id 的 lab 前缀相同，
//     例如 openai/gpt-6.3-astra 取 openai Provider，deepseek/deepseek-v4.1-flash-1214
//     取 deepseek Provider。第三方聚合商的低价/折扣不冒充官方标准价；
//   - 只同步官方首方条目的 input / output / cache_read / cache_write；多档 tiers 不覆盖基础档；
//   - 别名来自全部 Provider 条目的原始模型 ID，用于把上游 ID 通用匹配到规范模型。
package modelsdev

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math/big"
	"sort"
	"strings"

	"modelharbor/internal/persistence"
)

const (
	Currency   = "USD"
	UnitTokens = 1_000_000
)

type apiModel struct {
	ID               string   `json:"id"`
	Name             string   `json:"name"`
	CanonicalModelID string   `json:"canonical_model_id"`
	Cost             *apiCost `json:"cost"`
}

type apiCost struct {
	Input      *json.Number `json:"input"`
	Output     *json.Number `json:"output"`
	CacheRead  *json.Number `json:"cache_read"`
	CacheWrite *json.Number `json:"cache_write"`
}

type apiProvider struct {
	ID     string              `json:"id"`
	Name   string              `json:"name"`
	Models map[string]apiModel `json:"models"`
}

type catalogOffer struct {
	provider string
	modelID  string
	name     string
	cost     *apiCost
}

// CatalogStats 是一次解析的覆盖情况；用于同步状态与日志，不包含任何上游凭证。
type CatalogStats struct {
	Providers       int
	CanonicalModels int
	StandardPrices  int
	StandardMissing int
	Ambiguous       int
	Aliases         int
	Offers          int
}

// BuildCatalog 解析 models.dev/api.json。输入非法时整体失败，不落半份标准价。
func BuildCatalog(payload []byte) ([]persistence.ModelStandardPrice, []persistence.ModelStandardAlias, CatalogStats, error) {
	var stats CatalogStats
	decoder := json.NewDecoder(bytes.NewReader(payload))
	decoder.UseNumber()
	var providers map[string]apiProvider
	if err := decoder.Decode(&providers); err != nil {
		return nil, nil, stats, fmt.Errorf("decode models.dev catalog: %w", err)
	}
	if len(providers) == 0 {
		return nil, nil, stats, fmt.Errorf("models.dev catalog has no providers")
	}
	stats.Providers = len(providers)
	groups := make(map[string][]catalogOffer)
	for providerKey, provider := range providers {
		pid := strings.TrimSpace(provider.ID)
		if pid == "" {
			pid = providerKey
		}
		for modelKey, model := range provider.Models {
			stats.Offers++
			canonical := strings.TrimSpace(model.CanonicalModelID)
			if canonical == "" {
				continue
			}
			modelID := strings.TrimSpace(modelKey)
			if modelID == "" {
				modelID = strings.TrimSpace(model.ID)
			}
			groups[canonical] = append(groups[canonical], catalogOffer{
				provider: strings.ToLower(pid),
				modelID:  modelID,
				name:     strings.TrimSpace(model.Name),
				cost:     model.Cost,
			})
		}
	}
	stats.CanonicalModels = len(groups)
	canonicals := make([]string, 0, len(groups))
	for canonical := range groups {
		canonicals = append(canonicals, canonical)
	}
	sort.Strings(canonicals)

	standards := make([]persistence.ModelStandardPrice, 0, len(canonicals))
	aliases := make([]persistence.ModelStandardAlias, 0, len(canonicals)*4)
	seenAlias := make(map[string]struct{})
	for _, canonical := range canonicals {
		lab, modelKey := splitCanonical(canonical)
		offers := groups[canonical]
		official := make([]catalogOffer, 0, 2)
		for _, offer := range offers {
			if offer.cost != nil && offer.provider == lab && lab != "" {
				official = append(official, offer)
			}
		}
		if len(official) == 0 {
			stats.StandardMissing++
			continue
		}
		chosen, ok, err := chooseOfficial(lab, modelKey, official)
		if err != nil {
			return nil, nil, stats, fmt.Errorf("standard price %q: %w", canonical, err)
		}
		if !ok {
			stats.Ambiguous++
			continue
		}
		row := persistence.ModelStandardPrice{
			CanonicalID: canonical, Lab: lab, ModelKey: modelKey, Name: chosen.name,
			OfficialProvider: chosen.provider, OfficialModelID: chosen.modelID,
			Currency: Currency, UnitTokens: UnitTokens,
		}
		if row.Name == "" {
			row.Name = chosen.modelID
		}
		if row.InputUSD, err = normalizeCost(chosen.cost.Input); err != nil {
			return nil, nil, stats, fmt.Errorf("standard price %q input: %w", canonical, err)
		}
		if row.OutputUSD, err = normalizeCost(chosen.cost.Output); err != nil {
			return nil, nil, stats, fmt.Errorf("standard price %q output: %w", canonical, err)
		}
		if row.CacheReadUSD, err = normalizeCost(chosen.cost.CacheRead); err != nil {
			return nil, nil, stats, fmt.Errorf("standard price %q cache_read: %w", canonical, err)
		}
		if row.CacheWriteUSD, err = normalizeCost(chosen.cost.CacheWrite); err != nil {
			return nil, nil, stats, fmt.Errorf("standard price %q cache_write: %w", canonical, err)
		}
		standards = append(standards, row)
		stats.StandardPrices++

		rawAliases := []string{canonical, modelKey}
		for _, offer := range offers {
			rawAliases = append(rawAliases, offer.modelID)
		}
		for _, raw := range rawAliases {
			alias := NormalizeModelID(raw)
			if alias == "" {
				continue
			}
			key := canonical + "\x00" + alias
			if _, exists := seenAlias[key]; exists {
				continue
			}
			seenAlias[key] = struct{}{}
			aliases = append(aliases, persistence.ModelStandardAlias{Alias: alias, CanonicalID: canonical})
			stats.Aliases++
		}
	}
	return standards, aliases, stats, nil
}

func splitCanonical(canonical string) (string, string) {
	lab, slug, found := strings.Cut(canonical, "/")
	if !found {
		return "", canonical
	}
	return strings.ToLower(strings.TrimSpace(lab)), strings.TrimSpace(slug)
}

// chooseOfficial 只接受官方首方报价。多个官方别名同价时优先规范 slug；若官方报价本身冲突，
// 只有能唯一命中规范 slug 才采用，否则视为歧义跳过（宁可不可比，不猜一个“正确标准价”）。
func chooseOfficial(lab, slug string, official []catalogOffer) (catalogOffer, bool, error) {
	if len(official) == 1 {
		return official[0], true, nil
	}
	type priced struct {
		offer catalogOffer
		sig   string
	}
	items := make([]priced, 0, len(official))
	sigs := make(map[string]struct{})
	normalizedSlug := NormalizeModelID(slug)
	for _, offer := range official {
		sig, err := costSignature(offer.cost)
		if err != nil {
			return catalogOffer{}, false, err
		}
		items = append(items, priced{offer: offer, sig: sig})
		sigs[sig] = struct{}{}
	}
	sort.Slice(items, func(i, j int) bool {
		return NormalizeModelID(items[i].offer.modelID) < NormalizeModelID(items[j].offer.modelID)
	})
	if len(sigs) == 1 {
		for _, item := range items {
			if NormalizeModelID(item.offer.modelID) == normalizedSlug {
				return item.offer, true, nil
			}
		}
		return items[0].offer, true, nil
	}
	var exact []catalogOffer
	for _, item := range items {
		if NormalizeModelID(item.offer.modelID) == normalizedSlug {
			exact = append(exact, item.offer)
		}
	}
	if len(exact) == 1 {
		return exact[0], true, nil
	}
	return catalogOffer{}, false, nil
}

func costSignature(cost *apiCost) (string, error) {
	parts := make([]string, 0, 4)
	for _, field := range []*json.Number{cost.Input, cost.Output, cost.CacheRead, cost.CacheWrite} {
		v, err := normalizeCost(field)
		if err != nil {
			return "", err
		}
		if v == nil {
			parts = append(parts, "null")
		} else {
			parts = append(parts, *v)
		}
	}
	return strings.Join(parts, "|"), nil
}

func normalizeCost(value *json.Number) (*string, error) {
	if value == nil {
		return nil, nil
	}
	raw := strings.TrimSpace(value.String())
	if raw == "" {
		return nil, nil
	}
	rat, ok := new(big.Rat).SetString(raw)
	if !ok {
		return nil, fmt.Errorf("invalid decimal %q", raw)
	}
	if rat.Sign() < 0 {
		return nil, fmt.Errorf("negative price %q", raw)
	}
	text := trimDecimal(rat.FloatString(18))
	return &text, nil
}

func trimDecimal(text string) string {
	if strings.Contains(text, ".") {
		text = strings.TrimRight(text, "0")
		text = strings.TrimRight(text, ".")
	}
	if text == "" || text == "-0" {
		return "0"
	}
	return text
}

// NormalizeModelID 是别名匹配的统一归一化：去首尾空白、转小写。
func NormalizeModelID(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

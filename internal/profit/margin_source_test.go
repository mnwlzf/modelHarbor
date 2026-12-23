package profit

import (
	"encoding/json"
	"strings"
	"testing"

	"modelharbor/internal/domain"
)

// FR-BILL-045: Sub2API 正常删除分组是软删除，usage_logs.group_id 仍保留。
// 盈亏目录必须继续返回已删除/停用分组，金额和规则才能保持可读、可管理。
func TestProfitDirectoryGroupsKeepDeletedRows(t *testing.T) {
	for _, want := range []string{
		"FROM public.groups",
		"(deleted_at IS NOT NULL)",
		"ORDER BY id LIMIT $1",
	} {
		if !strings.Contains(profitDirectoryGroupsQuery, want) {
			t.Errorf("profit directory groups query must contain %q", want)
		}
	}
	for _, unwanted := range []string{"deleted_at IS NULL", "status='active'", "status = 'active'"} {
		if strings.Contains(profitDirectoryGroupsQuery, unwanted) {
			t.Errorf("profit directory groups query must not filter out historical groups with %q", unwanted)
		}
	}
}

// 删除下游分组只写 groups.deleted_at；收入查询不能因为分组已删除而丢弃流水或名称。
func TestMarginRevenueQueryKeepsSoftDeletedGroupRows(t *testing.T) {
	if !strings.Contains(marginRevenueQuery, "LEFT JOIN public.groups AS g ON g.id = spend.group_id") {
		t.Fatal("margin revenue query must keep the group left join")
	}
	for _, unwanted := range []string{"g.deleted_at", "g.status", "g.deleted"} {
		if strings.Contains(marginRevenueQuery, unwanted) {
			t.Errorf("margin revenue query must not filter by live group state: found %q", unwanted)
		}
	}
}

func TestProfitDirectoryGroupCarriesDeletedFlag(t *testing.T) {
	raw, err := json.Marshal(domain.ProfitDirectoryGroup{ID: "9", Name: "老分组", Deleted: true})
	if err != nil {
		t.Fatal(err)
	}
	var view map[string]any
	if err := json.Unmarshal(raw, &view); err != nil {
		t.Fatal(err)
	}
	if view["deleted"] != true {
		t.Fatalf("directory group JSON deleted = %v, want true (body=%s)", view["deleted"], raw)
	}
}

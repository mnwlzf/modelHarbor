package modelpool

import (
	"context"
	"time"

	"modelharbor/internal/persistence"
)

// noteTransportFailure 实现 FR-POOL-054 的账号级传输错误隔离：
//   - 单账号超时/连接/5xx/2xx 空响应只把该账号暂停 transportGateBackoff（1 分钟），
//     不直接设置站点 gate；
//   - 同站点最近 1 分钟有至少两个不同账号发生传输类错误，才设置站点短 gate。
//
// 账号级拒绝（401/402/429）仍由调用方单独设账号退避，不走这里。
func noteTransportFailure(ctx context.Context, store *persistence.Store, siteID, accountID int64,
	at time.Time, errorCode string) error {
	if err := store.ExtendAccountBackoff(ctx, accountID, at.Add(transportGateBackoff), errorCode); err != nil {
		return err
	}
	if err := store.AddTransportFailure(ctx, siteID, accountID, at, errorCode); err != nil {
		return err
	}
	count, err := store.CountTransportFailureAccounts(ctx, siteID, at.Add(-transportGateBackoff))
	if err != nil {
		return err
	}
	if count >= 2 {
		return store.SetGate(ctx, siteOriginKey(siteID), at.Add(transportGateBackoff))
	}
	return nil
}

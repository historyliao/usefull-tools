// Package netwatch 用极轻量的 TCP 探测判断网络是否断开/恢复，
// 供 supervisor 在网络恢复时立即重连失败的隧道。
package netwatch

import (
	"context"
	"net"
	"time"
)

// 探测目标全部是公网 IP 的 DNS 端口：刻意不用域名，
// 因为断网时 DNS 本身就不可用，会误导判断。
var probeAddrs = []string{
	"8.8.8.8:53",
	"1.1.1.1:53",
	"223.5.5.5:53",
}

// probe 并发探测所有目标，任意一个能建立 TCP 连接即视为网络可用。
func probe(timeout time.Duration) bool {
	type result struct{ ok bool }
	ch := make(chan result, len(probeAddrs))
	for _, addr := range probeAddrs {
		go func(a string) {
			conn, err := net.DialTimeout("tcp", a, timeout)
			if err == nil {
				_ = conn.Close()
			}
			ch <- result{ok: err == nil}
		}(addr)
	}
	deadline := time.After(timeout + 500*time.Millisecond)
	for range probeAddrs {
		select {
		case r := <-ch:
			if r.ok {
				return true
			}
		case <-deadline:
			return false
		}
	}
	return false
}

// Run 周期性探测网络；探测到「断 → 恢复」的跳变时调用一次 onUp。
// 首次探测只确定初始状态，不触发回调。ctx 结束时返回。
func Run(ctx context.Context, interval time.Duration, onUp func()) {
	if interval <= 0 {
		interval = 10 * time.Second
	}
	if onUp == nil {
		return
	}
	up := probe(2 * time.Second)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			nowUp := probe(2 * time.Second)
			if nowUp && !up {
				onUp()
			}
			up = nowUp
		}
	}
}

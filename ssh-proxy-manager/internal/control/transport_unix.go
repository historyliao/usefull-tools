//go:build !windows

package control

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"time"
)

const SocketName = "control.sock"

func endpointPath(dir string) string {
	return filepath.Join(dir, SocketName)
}

// SocketPath 保留给旧调用方（测试/脚本）使用；Windows 上没有 unix socket。
func SocketPath(dir string) string {
	return endpointPath(dir)
}

// listenEndpoint 监听 Unix domain socket（0600，仅当前用户）。
func listenEndpoint(dir string) (net.Listener, string, string, func(), error) {
	path := endpointPath(dir)
	if len(path) > 100 {
		return nil, "", "", nil, fmt.Errorf("控制通道路径过长（unix socket 上限 104 字节）: %s", path)
	}
	if conn, _, err := dialEndpoint(dir, 300*time.Millisecond); err == nil {
		_ = conn.Close()
		return nil, "", "", nil, fmt.Errorf("控制通道 %s 已被占用", path)
	}
	_ = os.Remove(path)
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, "", "", nil, err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		_ = listener.Close()
		return nil, "", "", nil, err
	}
	cleanup := func() {
		_ = listener.Close()
		_ = os.Remove(path)
	}
	return listener, path, "", cleanup, nil
}

func dialEndpoint(dir string, timeout time.Duration) (net.Conn, string, error) {
	conn, err := net.DialTimeout("unix", endpointPath(dir), timeout)
	if err != nil {
		return nil, "", err
	}
	return conn, "", nil
}

//go:build windows

package control

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"time"
)

// Windows 10 的 AF_UNIX 支持依赖版本，这里用回环 TCP + 随机 token。
// 端点信息写在 control.json（用户目录下，默认 ACL 只有本人可读）。
const EndpointName = "control.json"

type endpoint struct {
	Addr  string `json:"addr"`
	Token string `json:"token"`
	PID   int    `json:"pid"`
}

func endpointPath(dir string) string {
	return filepath.Join(dir, EndpointName)
}

func listenEndpoint(dir string) (net.Listener, string, string, func(), error) {
	if conn, _, err := dialEndpoint(dir, 300*time.Millisecond); err == nil {
		_ = conn.Close()
		return nil, "", "", nil, fmt.Errorf("控制通道 %s 已被占用", endpointPath(dir))
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, "", "", nil, err
	}
	token, err := randomToken()
	if err != nil {
		_ = listener.Close()
		return nil, "", "", nil, err
	}
	path := endpointPath(dir)
	data, err := json.Marshal(endpoint{Addr: listener.Addr().String(), Token: token, PID: os.Getpid()})
	if err != nil {
		_ = listener.Close()
		return nil, "", "", nil, err
	}
	if err := os.WriteFile(path, append(data, '\n'), 0o600); err != nil {
		_ = listener.Close()
		return nil, "", "", nil, err
	}
	cleanup := func() {
		_ = listener.Close()
		_ = os.Remove(path)
	}
	return listener, listener.Addr().String(), token, cleanup, nil
}

func dialEndpoint(dir string, timeout time.Duration) (net.Conn, string, error) {
	path := endpointPath(dir)
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, "", err
	}
	var ep endpoint
	if err := json.Unmarshal(data, &ep); err != nil {
		return nil, "", fmt.Errorf("解析 %s 失败: %w", path, err)
	}
	if ep.Addr == "" {
		return nil, "", fmt.Errorf("%s 中没有控制通道地址", path)
	}
	conn, err := net.DialTimeout("tcp", ep.Addr, timeout)
	if err != nil {
		return nil, "", err
	}
	return conn, ep.Token, nil
}

func randomToken() (string, error) {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf[:]), nil
}

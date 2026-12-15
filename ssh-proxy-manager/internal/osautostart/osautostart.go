// Package osautostart 管理随系统登录自动启动（开机自动恢复隧道）：
// Windows 写 HKCU Run 键，macOS 写 LaunchAgent，Linux 写 XDG autostart。
package osautostart

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
)

const (
	// Name 是注册项/服务名，各平台一致。
	Name = "SSH Proxy Manager"
	// label 用于 macOS LaunchAgent / Linux desktop 文件名。
	label = "com.historyliao.ssh-proxy-manager"
)

// silentArgs 让开机拉起的内核不自动打开浏览器：
// 重启后静默恢复隧道，用户双击 exe 时才会打开界面。
const silentArgs = "--no-open"

func commandFor(path string) string {
	if runtime.GOOS == "windows" {
		return `"` + path + `" ` + silentArgs
	}
	return path + " " + silentArgs
}

// executablePath 返回应当写进自启动配置的可执行文件路径。
// macOS 上优先用 /Applications 里的正式安装路径，避免指向临时构建目录。
func executablePath() (string, error) {
	if runtime.GOOS == "darwin" {
		app := "/Applications/SSH Proxy Manager.app/Contents/MacOS/SSHProxyManager"
		if _, err := os.Stat(app); err == nil {
			return app, nil
		}
	}
	exe, err := os.Executable()
	if err != nil {
		return "", fmt.Errorf("无法确定程序路径: %w", err)
	}
	return filepath.Abs(exe)
}

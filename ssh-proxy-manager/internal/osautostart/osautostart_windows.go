//go:build windows

package osautostart

import (
	"fmt"

	"golang.org/x/sys/windows/registry"
)

const runKey = `Software\Microsoft\Windows\CurrentVersion\Run`

// Enabled 检查当前用户是否已注册开机自启。
func Enabled() bool {
	key, err := registry.OpenKey(registry.CURRENT_USER, runKey, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer key.Close()
	val, _, err := key.GetStringValue(Name)
	if err != nil {
		return false
	}
	return val != ""
}

// Enable 写入 HKCU Run 键（不需要管理员权限），登录后自动拉起内核。
func Enable() error {
	path, err := executablePath()
	if err != nil {
		return err
	}
	key, err := registry.OpenKey(registry.CURRENT_USER, runKey, registry.SET_VALUE)
	if err != nil {
		return fmt.Errorf("打开注册表失败: %w", err)
	}
	defer key.Close()
	return key.SetStringValue(Name, commandFor(path))
}

// Disable 删除 Run 键里的注册项。
func Disable() error {
	key, err := registry.OpenKey(registry.CURRENT_USER, runKey, registry.SET_VALUE)
	if err != nil {
		if err == registry.ErrNotExist {
			return nil
		}
		return fmt.Errorf("打开注册表失败: %w", err)
	}
	defer key.Close()
	if err := key.DeleteValue(Name); err != nil && err != registry.ErrNotExist {
		return err
	}
	return nil
}

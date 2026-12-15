//go:build windows && gui

package main

import (
	"golang.org/x/sys/windows"
)

const guiMode = true

// notifyError 在没有控制台时用弹窗告知致命错误。
func notifyError(msg string) {
	text, err := windows.UTF16PtrFromString(msg)
	if err != nil {
		return
	}
	title, _ := windows.UTF16PtrFromString("SSH Proxy Manager")
	_, _ = windows.MessageBox(0, text, title, windows.MB_OK|windows.MB_ICONERROR)
}

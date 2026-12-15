//go:build windows

package main

import "golang.org/x/sys/windows"

// Windows 10 的 conhost 默认用本地代码页（中文系统是 936），
// 直接输出 UTF-8 会乱码；打开 VT 处理才能让 TUI 的 ANSI 颜色生效。
func init() {
	kernel32 := windows.NewLazySystemDLL("kernel32.dll")
	_, _, _ = kernel32.NewProc("SetConsoleOutputCP").Call(65001)
	_, _, _ = kernel32.NewProc("SetConsoleCP").Call(65001)
	if h, err := windows.GetStdHandle(windows.STD_OUTPUT_HANDLE); err == nil {
		var mode uint32
		if err := windows.GetConsoleMode(h, &mode); err == nil {
			_ = windows.SetConsoleMode(h, mode|windows.ENABLE_VIRTUAL_TERMINAL_PROCESSING)
		}
	}
}

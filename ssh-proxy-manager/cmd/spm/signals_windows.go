//go:build windows

package main

import "os"

func daemonSignals() []os.Signal {
	// Windows 没有 Unix 的 SIGHUP/SIGTERM；关控制台会被系统直接结束进程，
	// 隧道由 Job Object 兜底收走。
	return []os.Signal{os.Interrupt}
}

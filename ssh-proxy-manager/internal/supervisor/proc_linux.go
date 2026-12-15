//go:build linux

package supervisor

import (
	"os"
	"strconv"
	"strings"
)

// startTimeOf 读 /proc/<pid>/stat 的 starttime（自开机以来的时钟滴答数），
// 对同一个 pid 复用场景足以区分新旧进程。
func startTimeOf(pid int) string {
	if pid <= 0 {
		return ""
	}
	data, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return ""
	}
	// 第 22 个字段；进程名里可能有空格，先从右括号之后开始数。
	text := string(data)
	idx := strings.LastIndex(text, ")")
	if idx < 0 {
		return ""
	}
	fields := strings.Fields(text[idx+1:])
	// fields[0] 是第 3 个字段 state，starttime 是第 22 个字段 => fields[19]
	if len(fields) < 20 {
		return ""
	}
	return fields[19]
}

func cmdlineOf(pid int) string {
	if pid <= 0 {
		return ""
	}
	data, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/cmdline")
	if err != nil {
		return ""
	}
	parts := strings.Split(strings.TrimRight(string(data), "\x00"), "\x00")
	return strings.TrimSpace(strings.Join(parts, " "))
}

//go:build darwin

package supervisor

import (
	"fmt"
	"os/exec"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

// startTimeOf 用 sysctl 拿进程创建时间，不依赖外部 ps（沙箱里也能用）。
func startTimeOf(pid int) string {
	if pid <= 0 {
		return ""
	}
	if kp, err := unix.SysctlKinfoProc("kern.proc.pid", pid); err == nil && kp != nil {
		t := kp.Proc.P_starttime
		if t.Sec > 0 {
			return fmt.Sprintf("%d.%06d", t.Sec, t.Usec)
		}
	}
	return psStartTime(pid)
}

// cmdlineOf 用 kinfo_proc 的短进程名；它只有 16 字节，但和 pid+创建时间
// 一起用于残留回收已经足够，也避免了 fork 一个 ps 的副作用。
func cmdlineOf(pid int) string {
	if pid <= 0 {
		return ""
	}
	if kp, err := unix.SysctlKinfoProc("kern.proc.pid", pid); err == nil && kp != nil {
		name := strings.TrimRight(string(kp.Proc.P_comm[:]), "\x00")
		if name != "" {
			return name
		}
	}
	return psCmdline(pid)
}

func psStartTime(pid int) string {
	out, err := exec.Command("/bin/ps", "-o", "lstart=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func psCmdline(pid int) string {
	out, err := exec.Command("/bin/ps", "-ww", "-o", "command=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

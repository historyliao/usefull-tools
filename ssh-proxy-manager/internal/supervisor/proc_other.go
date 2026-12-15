//go:build !windows && !darwin && !linux

package supervisor

import (
	"os/exec"
	"strconv"
	"strings"
)

func startTimeOf(pid int) string {
	if pid <= 0 {
		return ""
	}
	out, err := exec.Command("/bin/ps", "-o", "lstart=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func cmdlineOf(pid int) string {
	if pid <= 0 {
		return ""
	}
	out, err := exec.Command("/bin/ps", "-ww", "-o", "command=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

package guard

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"
)

// Options 是 __guard 内部模式的参数。
//
// guard 只做三件事：等 manager 说“可以启动”、拉起 ssh、以及在自己的
// 生命周期结束时把 ssh 收掉。它不解释 ssh 的参数。
type Options struct {
	Name       string
	StatusPath string
	GoPath     string
	ParentPID  int
	Argv       []string
	Grace      time.Duration
}

const goWaitTimeout = 20 * time.Second

func graceOf(opts Options) time.Duration {
	if opts.Grace > 0 {
		return opts.Grace
	}
	return 5 * time.Second
}

// waitForGo 等 manager 把 go 文件写出来。这样 manager 可以先给 guard
// 套好 Job Object，再让 ssh 出生，避免 ssh 落在 Job 外面。
//
// ready=false 且 aborted=false 表示等超时；aborted=true 表示 manager 已退出
// 或 guard 收到信号，此时不应当再启动 ssh。
func waitForGo(path string, timeout time.Duration, death <-chan struct{}, sig <-chan os.Signal) (ready, aborted bool) {
	if path == "" {
		return true, false
	}
	deadline := time.Now().Add(timeout)
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		if _, err := os.Stat(path); err == nil {
			return true, false
		}
		if time.Now().After(deadline) {
			return false, false
		}
		select {
		case <-death:
			return false, true
		case <-sig:
			return false, true
		case <-ticker.C:
		}
	}
}

func reportStatus(path string, pid int) {
	if path == "" {
		return
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return
	}
	_ = os.WriteFile(path, []byte(strconv.Itoa(pid)+"\n"), 0o600)
}

func exitCode(err error) int {
	if err == nil {
		return 0
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		if code := exitErr.ExitCode(); code >= 0 {
			return code
		}
	}
	return 1
}

func errorf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "guard: "+format+"\n", args...)
}

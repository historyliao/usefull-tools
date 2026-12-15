//go:build !windows

package supervisor

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
)

// platInstance 保存平台相关的进程资源。Unix 上进程组本身已经够用。
type platInstance struct{}

func newDeathPipe() (*os.File, *os.File, error) {
	return os.Pipe()
}

func configureGuardCommand(cmd *exec.Cmd, deathR *os.File) {
	if deathR != nil {
		cmd.ExtraFiles = []*os.File{deathR}
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

func attachGuard(cmd *exec.Cmd) *platInstance {
	return &platInstance{}
}

func terminateJob(p *platInstance) bool { return false }

func closeJob(p *platInstance) {}

// terminateTree 杀掉 pid 所在进程组；force 为 true 时用 SIGKILL。
func terminateTree(pid int, force bool) error {
	if pid <= 0 {
		return nil
	}
	sig := syscall.SIGTERM
	if force {
		sig = syscall.SIGKILL
	}
	return syscall.Kill(-pid, sig)
}

func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

func exitStatusOf(err error) (int, int) {
	if err == nil {
		return 0, 0
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		if status, ok := exitErr.Sys().(syscall.WaitStatus); ok && status.Signaled() {
			return -1, int(status.Signal())
		}
		if code := exitErr.ExitCode(); code >= 0 {
			return code, 0
		}
	}
	return -1, 0
}

func runtimeSignals() []os.Signal {
	return []os.Signal{syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP, syscall.SIGQUIT}
}

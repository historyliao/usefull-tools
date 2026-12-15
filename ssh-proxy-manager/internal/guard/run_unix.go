//go:build !windows

package guard

import (
	"io"
	"os"
	"os/exec"
	"os/signal"
	"syscall"
	"time"
)

const deathFD = 3

// Run 在 Unix 上同时监听 death pipe（fd 3）与信号：manager 消失或自己
// 收到 TERM/INT/HUP/QUIT 时，先 SIGTERM 后 SIGKILL 收掉 ssh 进程组。
func Run(opts Options) int {
	if len(opts.Argv) == 0 {
		errorf("缺少要执行的命令")
		return 127
	}
	grace := graceOf(opts)

	death := openPipe(deathFD)
	deathCh := make(chan struct{})
	if death != nil {
		go func() {
			_, _ = io.Copy(io.Discard, death)
			close(deathCh)
		}()
	} else {
		deathCh = nil
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP, syscall.SIGQUIT)

	ready, aborted := waitForGo(opts.GoPath, goWaitTimeout, deathCh, sigCh)
	if !ready {
		if aborted {
			return 0
		}
		errorf("等待 manager 放行超时")
		return 2
	}
	_ = os.Remove(opts.GoPath)

	cmd := exec.Command(opts.Argv[0], opts.Argv[1:]...)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		reportStatus(opts.StatusPath, 0)
		errorf("启动 %s 失败: %v", opts.Argv[0], err)
		return 127
	}
	reportStatus(opts.StatusPath, cmd.Process.Pid)

	exitCh := make(chan int, 2)
	go func() {
		exitCh <- exitCode(cmd.Wait())
	}()

	select {
	case code := <-exitCh:
		return code
	case <-deathCh:
		return terminate(cmd, grace, exitCh)
	case <-sigCh:
		return terminate(cmd, grace, exitCh)
	}
}

func terminate(cmd *exec.Cmd, grace time.Duration, exitCh <-chan int) int {
	pid := cmd.Process.Pid
	_ = syscall.Kill(-pid, syscall.SIGTERM)
	select {
	case code := <-exitCh:
		return code
	case <-time.After(grace):
	}
	_ = syscall.Kill(-pid, syscall.SIGKILL)
	select {
	case code := <-exitCh:
		return code
	case <-time.After(2 * time.Second):
		return 137
	}
}

func openPipe(fd int) *os.File {
	file := os.NewFile(uintptr(fd), "death-pipe")
	if file == nil {
		return nil
	}
	if _, err := file.Stat(); err != nil {
		return nil
	}
	return file
}

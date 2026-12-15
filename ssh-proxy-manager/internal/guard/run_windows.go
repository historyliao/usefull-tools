//go:build windows

package guard

import (
	"os"
	"os/exec"
	"os/signal"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Run 在 Windows 上负责：
//  1. 监视 manager 进程，manager 消失就杀掉 ssh；
//  2. 把 ssh 放进一个 KILL_ON_JOB_CLOSE 的 Job，guard 自己被杀也不留孤儿；
//  3. 转发 Ctrl-C。
func Run(opts Options) int {
	if len(opts.Argv) == 0 {
		errorf("缺少要执行的命令")
		return 127
	}
	grace := graceOf(opts)

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt)

	parentCh := watchParent(opts.ParentPID)
	ready, aborted := waitForGo(opts.GoPath, goWaitTimeout, parentCh, sigCh)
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
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: windows.CREATE_NO_WINDOW,
	}
	if err := cmd.Start(); err != nil {
		reportStatus(opts.StatusPath, 0)
		errorf("启动 %s 失败: %v", opts.Argv[0], err)
		return 127
	}

	job := assignJob(cmd.Process.Pid)
	if job != 0 {
		defer windows.CloseHandle(job)
	}
	reportStatus(opts.StatusPath, cmd.Process.Pid)

	exitCh := make(chan int, 2)
	go func() {
		exitCh <- exitCode(cmd.Wait())
	}()

	select {
	case code := <-exitCh:
		return code
	case <-parentCh:
		return terminate(cmd, grace, exitCh)
	case <-sigCh:
		return terminate(cmd, grace, exitCh)
	}
}

func watchParent(pid int) <-chan struct{} {
	ch := make(chan struct{})
	if pid <= 0 {
		return ch
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return ch
	}
	go func() {
		defer windows.CloseHandle(h)
		_, _ = windows.WaitForSingleObject(h, windows.INFINITE)
		close(ch)
	}()
	return ch
}

// assignJob 给 ssh 一个独立 Job：guard 无论怎么死，句柄一关 ssh 就会
// 被 Windows 收走。Job 里只有 ssh，因此不影响 manager 的其他隧道。
func assignJob(pid int) windows.Handle {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0
	}
	var info windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(
		job,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)),
		uint32(unsafe.Sizeof(info)),
	); err != nil {
		_ = windows.CloseHandle(job)
		return 0
	}
	h, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(pid))
	if err != nil {
		_ = windows.CloseHandle(job)
		return 0
	}
	defer windows.CloseHandle(h)
	if err := windows.AssignProcessToJobObject(job, h); err != nil {
		_ = windows.CloseHandle(job)
		return 0
	}
	return job
}

func terminate(cmd *exec.Cmd, grace time.Duration, exitCh <-chan int) int {
	pid := cmd.Process.Pid
	_ = terminateTree(pid, false)
	select {
	case code := <-exitCh:
		return code
	case <-time.After(grace):
	}
	_ = terminateTree(pid, true)
	select {
	case code := <-exitCh:
		return code
	case <-time.After(2 * time.Second):
		return 1
	}
}

func terminateTree(pid int, force bool) error {
	_ = force
	cmd := exec.Command("taskkill", "/PID", itoa(pid), "/T", "/F")
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: windows.CREATE_NO_WINDOW,
	}
	return cmd.Run()
}

func itoa(v int) string {
	if v == 0 {
		return "0"
	}
	var buf [12]byte
	i := len(buf)
	neg := v < 0
	if neg {
		v = -v
	}
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

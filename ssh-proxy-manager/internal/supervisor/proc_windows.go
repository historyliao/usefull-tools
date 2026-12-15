//go:build windows

package supervisor

import (
	"errors"
	"os"
	"os/exec"
	"strconv"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const stillActive = 259

// platInstance 保存一个隧道的 Job Object：manager 以任何方式退出时，
// 内核关闭句柄，Windows 会连同 guard 与 ssh 一起终止，杜绝孤儿进程。
type platInstance struct {
	job windows.Handle
}

func newDeathPipe() (*os.File, *os.File, error) {
	// Windows 用 Job Object + guard 监视父进程，不依赖 death pipe。
	return nil, nil, nil
}

func configureGuardCommand(cmd *exec.Cmd, deathR *os.File) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: windows.CREATE_NO_WINDOW,
	}
}

// attachGuard 在子进程启动后立即把 guard 放进一个新 Job。
// guard 会等 go 文件出现后才拉起 ssh，因此 ssh 一定继承这个 Job。
func attachGuard(cmd *exec.Cmd) *platInstance {
	p := &platInstance{}
	job, err := createKillOnCloseJob()
	if err != nil {
		return p
	}
	h, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid))
	if err != nil {
		_ = windows.CloseHandle(job)
		return p
	}
	defer windows.CloseHandle(h)
	if err := windows.AssignProcessToJobObject(job, h); err != nil {
		_ = windows.CloseHandle(job)
		return p
	}
	p.job = job
	return p
}

func createKillOnCloseJob() (windows.Handle, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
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
		return 0, err
	}
	return job, nil
}

func terminateJob(p *platInstance) bool {
	if p == nil || p.job == 0 {
		return false
	}
	_ = windows.TerminateJobObject(p.job, 1)
	return true
}

func closeJob(p *platInstance) {
	if p == nil || p.job == 0 {
		return
	}
	_ = windows.CloseHandle(p.job)
	p.job = 0
}

func terminateTree(pid int, force bool) error {
	if pid <= 0 {
		return nil
	}
	// Windows 没有可捕获的 SIGTERM；/F 才是可靠的终止方式。
	cmd := exec.Command("taskkill", "/PID", strconv.Itoa(pid), "/T", "/F")
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: windows.CREATE_NO_WINDOW,
	}
	return cmd.Run()
}

func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	var code uint32
	if err := windows.GetExitCodeProcess(h, &code); err != nil {
		return false
	}
	return code == stillActive
}

func startTimeOf(pid int) string {
	if pid <= 0 {
		return ""
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return ""
	}
	defer windows.CloseHandle(h)
	var creation, exit, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(h, &creation, &exit, &kernel, &user); err != nil {
		return ""
	}
	return strconv.FormatInt(creation.Nanoseconds(), 10)
}

func cmdlineOf(pid int) string {
	// Windows 下拿完整命令行需要读 PEB，代价高且跨位数不稳定；
	// 回收残留时用「pid + 进程创建时间」两项校验已经足够。
	return ""
}

func exitStatusOf(err error) (int, int) {
	if err == nil {
		return 0, 0
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		if code := exitErr.ExitCode(); code >= 0 {
			return code, 0
		}
	}
	return -1, 0
}

func runtimeSignals() []os.Signal {
	return []os.Signal{os.Interrupt}
}

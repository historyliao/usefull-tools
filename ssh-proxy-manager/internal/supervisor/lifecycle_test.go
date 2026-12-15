//go:build !windows

package supervisor_test

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/config"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/store"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/supervisor"
)

var (
	buildOnce sync.Once
	spmPath   string
	buildErr  error
)

func buildSPM(t *testing.T) string {
	t.Helper()
	buildOnce.Do(func() {
		dir, err := os.MkdirTemp("", "spm-bin")
		if err != nil {
			buildErr = err
			return
		}
		spmPath = filepath.Join(dir, "spm")
		cmd := exec.Command("go", "build", "-o", spmPath, "./cmd/spm")
		cmd.Dir = "../.."
		if out, err := cmd.CombinedOutput(); err != nil {
			buildErr = fmt.Errorf("构建 spm 失败: %v: %s", err, out)
		}
	})
	if buildErr != nil {
		t.Fatal(buildErr)
	}
	return spmPath
}

func fakeSSH(t *testing.T, dir string) string {
	t.Helper()
	path := filepath.Join(dir, "fake-ssh.sh")
	script := "#!/bin/sh\nexec sleep 3600\n"
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

func newTestManager(t *testing.T, dir, sshBin string) *supervisor.Manager {
	t.Helper()
	t.Setenv("SPM_SELF", buildSPM(t))
	mgr, err := supervisor.New(
		filepath.Join(dir, "config.json"),
		filepath.Join(dir, "state.json"),
		filepath.Join(dir, "events.jsonl"),
		filepath.Join(dir, "logs"),
		sshBin,
	)
	if err != nil {
		t.Fatal(err)
	}
	return mgr
}

func sampleDefinition(name string) config.Definition {
	return config.Definition{
		Name: name,
		Target: config.Target{
			User: "lyy",
			Host: "example",
			Port: 12880,
		},
		Forwards: []config.Forward{
			{Type: "R", BindHost: "127.0.0.1", BindPort: 9000, DestHost: "192.168.179.3", DestPort: 9000},
		},
		Restart:   config.RestartOnFail,
		Backoff:   config.Backoff{Initial: 1, Max: 2, MaxAttempts: 5},
		Autostart: true,
	}
}

func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	return syscall.Kill(pid, 0) == nil
}

func waitFor(t *testing.T, timeout time.Duration, desc string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("等待超时: %s", desc)
}

func tunnelPID(t *testing.T, mgr *supervisor.Manager, name string) int {
	t.Helper()
	for _, row := range mgr.Rows() {
		if row.Definition.Name == name {
			return row.Runtime.PID
		}
	}
	return 0
}

func rewriteScript(t *testing.T, path, body string) {
	t.Helper()
	// 原子替换，避免 guard 恰好在重写过程中读到半个脚本。
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tmp, path); err != nil {
		t.Fatal(err)
	}
}

func stateOf(mgr *supervisor.Manager, name string) string {
	for _, row := range mgr.Rows() {
		if row.Definition.Name == name {
			return row.Runtime.State
		}
	}
	return ""
}

// 自动恢复：连续失败进入 failed 后，supervisor 会周期性重试；
// 条件恢复（脚本变好）后下一次重试成功，隧道回到 running。
func TestFailedProxyAutoRecovery(t *testing.T) {
	dir := t.TempDir()
	ssh := fakeSSH(t, dir)
	rewriteScript(t, ssh, "exit 1") // 一开始必然失败
	mgr := newTestManager(t, dir, ssh)
	mgr.SetRecoveryInterval(500 * time.Millisecond)
	t.Cleanup(mgr.Shutdown)

	def := sampleDefinition("recover-test")
	def.Autostart = false
	def.Backoff = config.Backoff{Initial: 1, Max: 1, MaxAttempts: 1}
	if err := mgr.AddDefinition(def); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Start(def.Name); err != nil {
		t.Fatal(err)
	}

	waitFor(t, 15*time.Second, "连续失败后进入 failed", func() bool {
		return stateOf(mgr, def.Name) == store.StateFailed
	})

	// 条件恢复：脚本改成成功的；等待恢复定时器把它拉起来。
	rewriteScript(t, ssh, "exec sleep 3600")
	waitFor(t, 15*time.Second, "failed 条目被自动恢复为 running", func() bool {
		return stateOf(mgr, def.Name) == store.StateRunning && tunnelPID(t, mgr, def.Name) > 0
	})

	// 再次制造失败，验证 NotifyNetworkUp 能立即重连。
	rewriteScript(t, ssh, "exit 1")
	if err := mgr.Restart(def.Name); err != nil {
		t.Fatal(err)
	}
	waitFor(t, 15*time.Second, "再次进入 failed", func() bool {
		return stateOf(mgr, def.Name) == store.StateFailed
	})
	rewriteScript(t, ssh, "exec sleep 3600")
	mgr.NotifyNetworkUp()
	waitFor(t, 10*time.Second, "网络恢复事件立即重连", func() bool {
		return stateOf(mgr, def.Name) == store.StateRunning && tunnelPID(t, mgr, def.Name) > 0
	})
}

// 用户显式停止（stopped）的条目不会被网络恢复事件误拉起。
func TestNotifyNetworkUpSkipsUserStopped(t *testing.T) {
	dir := t.TempDir()
	ssh := fakeSSH(t, dir)
	mgr := newTestManager(t, dir, ssh)
	t.Cleanup(mgr.Shutdown)

	def := sampleDefinition("manual-stop")
	def.Autostart = false
	if err := mgr.AddDefinition(def); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Start(def.Name); err != nil {
		t.Fatal(err)
	}
	waitFor(t, 10*time.Second, "进入 running", func() bool {
		return stateOf(mgr, def.Name) == store.StateRunning
	})
	if err := mgr.Stop(def.Name); err != nil && !strings.Contains(err.Error(), "未运行") {
		t.Fatal(err)
	}
	mgr.NotifyNetworkUp()
	time.Sleep(500 * time.Millisecond)
	if state := stateOf(mgr, def.Name); state != store.StateStopped {
		t.Fatalf("用户停止的条目不应被网络恢复拉起，状态 %s", state)
	}
}

// INV-1: manager 存活期间，隧道被打死后必须被自动拉起。
func TestTunnelRestartsAfterKill(t *testing.T) {
	dir := t.TempDir()
	mgr := newTestManager(t, dir, fakeSSH(t, dir))
	if err := mgr.AddDefinition(sampleDefinition("restart-me")); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Start("restart-me"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(mgr.Shutdown)

	first := tunnelPID(t, mgr, "restart-me")
	if first <= 0 {
		t.Fatalf("隧道未启动，pid=%d", first)
	}
	if err := syscall.Kill(first, syscall.SIGKILL); err != nil {
		t.Fatal(err)
	}

	waitFor(t, 15*time.Second, "隧道被拉起", func() bool {
		pid := tunnelPID(t, mgr, "restart-me")
		return pid > 0 && pid != first && processAlive(pid)
	})

	for _, row := range mgr.Rows() {
		if row.Definition.Name == "restart-me" && row.Runtime.Restarts < 1 {
			t.Fatalf("重启计数未增加: %+v", row.Runtime)
		}
	}
}

// INV-2: manager 被 SIGKILL 后，隧道必须随之消失（靠 death pipe 兜底）。
func TestManagerKillRemovesTunnels(t *testing.T) {
	dir := t.TempDir()
	bin := buildSPM(t)
	ssh := fakeSSH(t, dir)

	run := exec.Command(bin, "create", "--name", "kill-test", "--ssh", "lyy@example:12880", "-R", "127.0.0.1:9000:192.168.179.3:9000")
	run.Env = append(os.Environ(), "SPM_DIR="+dir)
	if out, err := run.CombinedOutput(); err != nil {
		t.Fatalf("create 失败: %v: %s", err, out)
	}

	supervisor := exec.Command(bin, "run")
	supervisor.Env = append(os.Environ(), "SPM_DIR="+dir, "SPM_SSH_BIN="+ssh)
	if err := supervisor.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if supervisor.Process != nil {
			_ = supervisor.Process.Kill()
		}
	}()

	pid := 0
	waitFor(t, 15*time.Second, "隧道启动", func() bool {
		pid = findTunnelPID(t, dir, "kill-test")
		return pid > 0
	})

	if err := syscall.Kill(supervisor.Process.Pid, syscall.SIGKILL); err != nil {
		t.Fatal(err)
	}
	_, _ = supervisor.Process.Wait()

	waitFor(t, 15*time.Second, "隧道随 manager 一起消失", func() bool {
		return !processAlive(pid)
	})
}

// INV-2: 正常信号路径（SIGTERM）同样要收走隧道。
func TestManagerSigtermRemovesTunnels(t *testing.T) {
	dir := t.TempDir()
	bin := buildSPM(t)
	ssh := fakeSSH(t, dir)

	run := exec.Command(bin, "create", "--name", "term-test", "--ssh", "lyy@example:12880", "-R", "127.0.0.1:9001:192.168.179.3:9000")
	run.Env = append(os.Environ(), "SPM_DIR="+dir)
	if out, err := run.CombinedOutput(); err != nil {
		t.Fatalf("create 失败: %v: %s", err, out)
	}

	sup := exec.Command(bin, "run")
	sup.Env = append(os.Environ(), "SPM_DIR="+dir, "SPM_SSH_BIN="+ssh)
	if err := sup.Start(); err != nil {
		t.Fatal(err)
	}

	pid := 0
	waitFor(t, 15*time.Second, "隧道启动", func() bool {
		pid = findTunnelPID(t, dir, "term-test")
		return pid > 0
	})

	if err := syscall.Kill(sup.Process.Pid, syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	_, _ = sup.Process.Wait()

	waitFor(t, 15*time.Second, "隧道随 SIGTERM 消失", func() bool {
		return !processAlive(pid)
	})
}

func findTunnelPID(t *testing.T, dir, name string) int {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(dir, "state.json"))
	if err != nil {
		return 0
	}
	marker := `"` + name + `"`
	idx := strings.Index(string(data), marker)
	if idx < 0 {
		return 0
	}
	rest := string(data)[idx:]
	pidIdx := strings.Index(rest, `"pid":`)
	if pidIdx < 0 {
		return 0
	}
	rest = rest[pidIdx+len(`"pid":`):]
	end := strings.IndexAny(rest, ",\n}")
	if end < 0 {
		return 0
	}
	pid, err := strconv.Atoi(strings.TrimSpace(rest[:end]))
	if err != nil {
		return 0
	}
	return pid
}

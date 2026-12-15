package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/config"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/control"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/guard"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/logging"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/netwatch"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/store"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/supervisor"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/tui"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/webui"
)

const version = "0.4.0"

type paths struct {
	dir    string
	cfg    string
	state  string
	events string
	logs   string
	lock   string
}

func resolvePaths(dir string) paths {
	if dir == "" {
		dir = os.Getenv("SPM_DIR")
	}
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			home = "."
		}
		dir = filepath.Join(home, ".ssh-proxy-manager")
	}
	if strings.HasPrefix(dir, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			dir = filepath.Join(home, strings.TrimPrefix(dir, "~/"))
		}
	} else if strings.HasPrefix(dir, `~\`) {
		if home, err := os.UserHomeDir(); err == nil {
			dir = filepath.Join(home, strings.TrimPrefix(dir, `~\`))
		}
	}
	return paths{
		dir:    dir,
		cfg:    filepath.Join(dir, "config.json"),
		state:  filepath.Join(dir, "state.json"),
		events: filepath.Join(dir, "events.jsonl"),
		logs:   filepath.Join(dir, "logs"),
		lock:   filepath.Join(dir, "lock"),
	}
}

func sshBin() string {
	if bin := os.Getenv("SPM_SSH_BIN"); bin != "" {
		return bin
	}
	return "ssh"
}

func warnMissingSSH() {
	if _, err := exec.LookPath(sshBin()); err != nil {
		fmt.Fprintf(os.Stderr, "警告: PATH 里找不到 %q，隧道会启动失败。\n", sshBin())
		if runtime.GOOS == "windows" {
			fmt.Fprintln(os.Stderr, "Windows 10 请在「设置 → 应用 → 可选功能」里安装 OpenSSH 客户端，或用环境变量 SPM_SSH_BIN 指向 ssh.exe。")
		}
	}
}

func main() {
	if guiMode && len(os.Args) < 2 {
		// GUI 子系统构建（无控制台）默认直接进界面。
		os.Args = append(os.Args, "ui")
	}
	if len(os.Args) < 2 {
		os.Exit(runTUI(""))
	}
	switch os.Args[1] {
	case "tui":
		os.Exit(runTUI(flagDir(os.Args[2:])))
	case "run":
		os.Exit(cmdRun(os.Args[2:]))
	case "ui":
		os.Exit(cmdUI(os.Args[2:]))
	case "web":
		os.Exit(cmdWeb(os.Args[2:]))
	case "shutdown":
		os.Exit(cmdShutdown(os.Args[2:]))
	case "start", "stop", "restart":
		os.Exit(cmdControl(os.Args[1], os.Args[2:]))
	case "create", "add":
		os.Exit(cmdCreate(os.Args[2:]))
	case "list", "ls":
		os.Exit(cmdList(os.Args[2:]))
	case "delete", "rm", "remove":
		os.Exit(cmdDelete(os.Args[2:]))
	case "target":
		os.Exit(cmdTarget(os.Args[2:]))
	case "logs":
		os.Exit(cmdLogs(os.Args[2:]))
	case "__guard":
		os.Exit(cmdGuard(os.Args[2:]))
	case "version", "--version", "-v":
		fmt.Printf("spm %s\n", version)
	case "help", "--help", "-h":
		usage()
	default:
		fmt.Fprintf(os.Stderr, "未知子命令: %s\n\n", os.Args[1])
		usage()
		os.Exit(2)
	}
}

func usage() {
	fmt.Print(`spm - ssh 隧道管理器（manager 进程就是界面本体，退出即收走所有隧道）

用法:
  spm                              打开 TUI（终端界面）
  spm run                          无界面 supervisor，界面 App 与脚本都靠它托管隧道
  spm ui                           macOS 打开 App；Windows/Linux 打开浏览器界面
  spm web [--no-open] [--port N]   启动本地界面（内核 + 浏览器工作台）
  spm shutdown                     让运行中的 manager 收走全部隧道并退出
  spm create --name N --ssh U@H[:P] -R bind:port:dest:port ...
  spm list [--json]                查看定义与运行态
  spm delete <name>                删除定义
  spm target list                  查看可复用的 SSH 目标
  spm target add --name N --ssh U@H[:P]   新建 SSH 目标
  spm target edit --name N [--ssh ...]    修改 SSH 目标
  spm target remove <name>         删除 SSH 目标（仍被引用时会拒绝）
  spm start|stop|restart <name>    通过控制通道操作运行中的 manager
  spm logs <name> [-f]             查看隧道日志

通用参数:
  --dir <path>                     状态目录，默认 ~/.ssh-proxy-manager

run 专属参数:
  --watch-stdin                    stdin 关闭（界面进程退出）时一并退出并收走隧道

环境变量:
  SPM_DIR            状态目录
  SPM_SSH_BIN        替换 ssh 可执行文件（测试用）
  SPM_APP            界面 App 路径（spm ui 使用）
`)
}

func flagDir(args []string) string {
	for i := 0; i < len(args); i++ {
		switch {
		case args[i] == "--dir" && i+1 < len(args):
			return args[i+1]
		case strings.HasPrefix(args[i], "--dir="):
			return strings.TrimPrefix(args[i], "--dir=")
		}
	}
	return ""
}

func exitWithError(err error) int {
	fmt.Fprintf(os.Stderr, "错误: %v\n", err)
	if guiMode {
		notifyError(err.Error())
	}
	return 1
}

func newManager(p paths) (*supervisor.Manager, error) {
	return supervisor.New(p.cfg, p.state, p.events, p.logs, sshBin())
}

func cmdGuard(args []string) int {
	name := ""
	statusPath := ""
	goPath := ""
	parentPID := 0
	var argv []string
	for i := 0; i < len(args); i++ {
		switch {
		case args[i] == "--name" && i+1 < len(args):
			name = args[i+1]
			i++
		case args[i] == "--status-file" && i+1 < len(args):
			statusPath = args[i+1]
			i++
		case args[i] == "--go-file" && i+1 < len(args):
			goPath = args[i+1]
			i++
		case args[i] == "--parent-pid" && i+1 < len(args):
			parentPID, _ = strconv.Atoi(args[i+1])
			i++
		case args[i] == "--":
			argv = args[i+1:]
			i = len(args)
		}
	}
	if len(argv) == 0 {
		fmt.Fprintln(os.Stderr, "guard: 缺少 -- 之后的命令")
		return 2
	}
	return guard.Run(guard.Options{
		Name:       name,
		StatusPath: statusPath,
		GoPath:     goPath,
		ParentPID:  parentPID,
		Argv:       argv,
	})
}

type multiFlag []string

func (m *multiFlag) String() string { return strings.Join(*m, ",") }

func (m *multiFlag) Set(value string) error {
	*m = append(*m, value)
	return nil
}

func cmdCreate(args []string) int {
	fs := flag.NewFlagSet("create", flag.ExitOnError)
	dir := fs.String("dir", "", "状态目录")
	name := fs.String("name", "", "隧道名称")
	sshTarget := fs.String("ssh", "", "目标，形如 user@host:port")
	targetRef := fs.String("target-ref", "", "复用已保存的 SSH 目标（spm target list 查看）")
	identity := fs.String("identity", "", "私钥路径")
	restart := fs.String("restart", config.RestartOnFail, "重启策略: always/on-failure/never")
	autostart := fs.Bool("autostart", true, "manager 启动时自动拉起")
	var forwards, forwardR, forwardL, forwardD, extraArgs multiFlag
	fs.Var(&forwards, "forward", "转发规则，如 \"R 127.0.0.1:9000:192.168.179.3:9000\"（可重复）")
	fs.Var(&forwardR, "R", "反向转发 bind:port:dest:port（可重复）")
	fs.Var(&forwardL, "L", "本地转发 bind:port:dest:port（可重复）")
	fs.Var(&forwardD, "D", "动态 SOCKS 转发 bind:port（可重复）")
	fs.Var(&extraArgs, "extra-arg", "透传给 ssh 的额外参数（可重复，每次一个参数）")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *name == "" || (*sshTarget == "" && *targetRef == "") {
		fmt.Fprintln(os.Stderr, "错误: --name 必填，且 --ssh 与 --target-ref 至少给一个")
		return 2
	}
	if *sshTarget != "" && *targetRef != "" {
		return exitWithError(fmt.Errorf("--ssh 与 --target-ref 只能给一个"))
	}

	def := config.Definition{
		Name:      *name,
		Restart:   *restart,
		Backoff:   config.DefaultBackoff(),
		Autostart: *autostart,
	}
	if *targetRef != "" {
		def.TargetRef = *targetRef
	} else {
		target, err := config.ParseTarget(*sshTarget)
		if err != nil {
			return exitWithError(err)
		}
		target.Identity = *identity
		target.ExtraArgs = []string(extraArgs)
		def.Target = target
	}
	for _, expr := range forwards {
		f, err := config.ParseForwardExpr(expr)
		if err != nil {
			return exitWithError(err)
		}
		def.Forwards = append(def.Forwards, f)
	}
	for _, spec := range forwardR {
		f, err := config.ParseForward("R", spec)
		if err != nil {
			return exitWithError(err)
		}
		def.Forwards = append(def.Forwards, f)
	}
	for _, spec := range forwardL {
		f, err := config.ParseForward("L", spec)
		if err != nil {
			return exitWithError(err)
		}
		def.Forwards = append(def.Forwards, f)
	}
	for _, spec := range forwardD {
		f, err := config.ParseForward("D", spec)
		if err != nil {
			return exitWithError(err)
		}
		def.Forwards = append(def.Forwards, f)
	}

	mgr, err := newManager(resolvePaths(*dir))
	if err != nil {
		return exitWithError(err)
	}
	if err := mgr.AddDefinition(def); err != nil {
		return exitWithError(err)
	}
	targetLabel := def.Target.Address()
	if def.TargetRef != "" {
		targetLabel = "复用 SSH 目标 " + def.TargetRef
	}
	fmt.Printf("已写入定义 %s（%s，%s）。启动请运行 spm，隧道生命周期跟随 manager。\n", def.Name, targetLabel, def.ForwardsDisplay())
	return 0
}

func cmdTarget(args []string) int {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "用法: spm target <list|add|edit|remove> ...")
		return 2
	}
	switch args[0] {
	case "list", "ls":
		return cmdTargetList(args[1:])
	case "add":
		return cmdTargetSave(args[1:], false)
	case "edit", "update":
		return cmdTargetSave(args[1:], true)
	case "remove", "rm", "delete":
		return cmdTargetRemove(args[1:])
	default:
		fmt.Fprintf(os.Stderr, "未知子命令: spm target %s\n", args[0])
		return 2
	}
}

func cmdTargetList(args []string) int {
	fs := flag.NewFlagSet("target list", flag.ExitOnError)
	dir := fs.String("dir", "", "状态目录")
	asJSON := fs.Bool("json", false, "以 JSON 输出")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	p := resolvePaths(*dir)
	cfg, err := config.Load(p.cfg)
	if err != nil {
		return exitWithError(err)
	}
	targets := append([]config.SSHTarget(nil), cfg.Targets...)
	sort.Slice(targets, func(i, j int) bool { return targets[i].Name < targets[j].Name })
	if *asJSON {
		data, err := json.MarshalIndent(targets, "", "  ")
		if err != nil {
			return exitWithError(err)
		}
		fmt.Println(string(data))
		return 0
	}
	if len(targets) == 0 {
		fmt.Println("暂无 SSH 目标，用 spm target add --name N --ssh user@host[:port] 新建。")
		return 0
	}
	fmt.Printf("%-20s %-28s %-22s %s\n", "NAME", "SSH", "IDENTITY", "USED BY")
	for _, t := range targets {
		identity := t.Identity
		if identity == "" {
			identity = "-"
		}
		used := "-"
		if usage := cfg.TargetUsage(t.Name); len(usage) > 0 {
			used = strings.Join(usage, ",")
		}
		fmt.Printf("%-20s %-28s %-22s %s\n", t.Name, t.Address(), identity, used)
	}
	return 0
}

func cmdTargetSave(args []string, editing bool) int {
	fs := flag.NewFlagSet("target", flag.ExitOnError)
	dir := fs.String("dir", "", "状态目录")
	name := fs.String("name", "", "目标名称")
	sshTarget := fs.String("ssh", "", "目标，形如 user@host:port")
	identity := fs.String("identity", "", "私钥路径")
	var extraArgs multiFlag
	fs.Var(&extraArgs, "extra-arg", "透传给 ssh 的额外参数（可重复，每次一个参数）")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *name == "" {
		fmt.Fprintln(os.Stderr, "错误: --name 必填")
		return 2
	}
	p := resolvePaths(*dir)
	cfg, err := config.Load(p.cfg)
	if err != nil {
		return exitWithError(err)
	}
	existing, found := cfg.FindTarget(*name)
	if editing && !found {
		return exitWithError(fmt.Errorf("SSH 目标 %q 不存在", *name))
	}
	if !editing && found {
		return exitWithError(fmt.Errorf("SSH 目标 %q 已存在", *name))
	}

	target := config.SSHTarget{Name: *name}
	provided := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { provided[f.Name] = true })
	if editing {
		target = existing
	}
	if provided["ssh"] {
		parsed, err := config.ParseTarget(*sshTarget)
		if err != nil {
			return exitWithError(err)
		}
		target.User, target.Host, target.Port = parsed.User, parsed.Host, parsed.Port
	}
	if provided["identity"] {
		target.Identity = *identity
	}
	if provided["extra-arg"] {
		target.ExtraArgs = []string(extraArgs)
	}
	if !editing && !provided["ssh"] {
		fmt.Fprintln(os.Stderr, "错误: 新建目标需要 --ssh")
		return 2
	}

	mgr, err := newManager(p)
	if err != nil {
		return exitWithError(err)
	}
	if editing {
		err = mgr.UpdateTarget(target)
	} else {
		err = mgr.AddTarget(target)
	}
	if err != nil {
		return exitWithError(err)
	}
	fmt.Printf("已%s SSH 目标 %s（%s）\n", map[bool]string{true: "更新", false: "新建"}[editing], target.Name, target.Address())
	return 0
}

func cmdTargetRemove(args []string) int {
	fs := flag.NewFlagSet("target remove", flag.ExitOnError)
	dir := fs.String("dir", "", "状态目录")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	rest := fs.Args()
	if len(rest) != 1 {
		fmt.Fprintln(os.Stderr, "用法: spm target remove <name>")
		return 2
	}
	mgr, err := newManager(resolvePaths(*dir))
	if err != nil {
		return exitWithError(err)
	}
	if err := mgr.DeleteTarget(rest[0]); err != nil {
		return exitWithError(err)
	}
	fmt.Printf("已删除 SSH 目标 %s\n", rest[0])
	return 0
}

func cmdList(args []string) int {
	fs := flag.NewFlagSet("list", flag.ExitOnError)
	dir := fs.String("dir", "", "状态目录")
	asJSON := fs.Bool("json", false, "以 JSON 输出")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	p := resolvePaths(*dir)
	rows, err := supervisor.LoadRows(p.cfg, p.state)
	if err != nil {
		return exitWithError(err)
	}
	cfg, err := config.Load(p.cfg)
	if err != nil {
		return exitWithError(err)
	}
	if *asJSON {
		type item struct {
			Name       string            `json:"name"`
			Direction  string            `json:"direction"`
			Target     string            `json:"target"`
			Forwards   []string          `json:"forwards"`
			State      string            `json:"state"`
			PID        int               `json:"pid,omitempty"`
			Restarts   int               `json:"restarts"`
			LastError  string            `json:"last_error,omitempty"`
			Definition config.Definition `json:"definition"`
		}
		items := make([]item, 0, len(rows))
		for _, row := range rows {
			forwards := make([]string, 0, len(row.Definition.Forwards))
			for _, f := range row.Definition.Forwards {
				forwards = append(forwards, f.Display())
			}
			items = append(items, item{
				Name:       row.Definition.Name,
				Direction:  row.Definition.Direction,
				Target:     cfg.TargetLabel(row.Definition),
				Forwards:   forwards,
				State:      row.Runtime.State,
				PID:        row.Runtime.PID,
				Restarts:   row.Runtime.Restarts,
				LastError:  row.Runtime.LastError,
				Definition: row.Definition,
			})
		}
		data, err := json.MarshalIndent(items, "", "  ")
		if err != nil {
			return exitWithError(err)
		}
		fmt.Println(string(data))
		return 0
	}
	if len(rows) == 0 {
		fmt.Println("暂无隧道定义，运行 spm 进入 TUI 新建。")
		return 0
	}
	fmt.Printf("%-20s %-6s %-26s %-38s %-11s %-7s %-5s %s\n", "NAME", "方向", "TARGET", "FORWARDS", "STATE", "PID", "RST", "LAST ERROR")
	for _, row := range rows {
		fmt.Printf("%-20s %-6s %-26s %-38s %-11s %-7d %-5d %s\n",
			row.Definition.Name,
			row.Definition.DirectionLabel(),
			cfg.TargetLabel(row.Definition),
			truncate(row.Definition.ForwardsDisplay(), 38),
			row.Runtime.State,
			row.Runtime.PID,
			row.Runtime.Restarts,
			truncate(row.Runtime.LastError, 40),
		)
	}
	return 0
}

func cmdDelete(args []string) int {
	fs := flag.NewFlagSet("delete", flag.ExitOnError)
	dir := fs.String("dir", "", "状态目录")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	rest := fs.Args()
	if len(rest) != 1 {
		fmt.Fprintln(os.Stderr, "用法: spm delete <name>")
		return 2
	}
	mgr, err := newManager(resolvePaths(*dir))
	if err != nil {
		return exitWithError(err)
	}
	if err := mgr.DeleteDefinition(rest[0]); err != nil {
		return exitWithError(err)
	}
	fmt.Printf("已删除定义 %s。\n", rest[0])
	return 0
}

func cmdLogs(args []string) int {
	fs := flag.NewFlagSet("logs", flag.ExitOnError)
	dir := fs.String("dir", "", "状态目录")
	follow := fs.Bool("f", false, "持续输出")
	lines := fs.Int("n", 200, "输出末尾行数")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	rest := fs.Args()
	if len(rest) != 1 {
		fmt.Fprintln(os.Stderr, "用法: spm logs <name> [-f]")
		return 2
	}
	p := resolvePaths(*dir)
	path := logging.Path(p.logs, rest[0])
	if *follow {
		ctx, stop := signal.NotifyContext(context.Background(), daemonSignals()...)
		defer stop()
		return exitWithError(logging.Follow(ctx, path, os.Stdout))
	}
	tail, err := logging.Tail(path, *lines)
	if err != nil {
		return exitWithError(err)
	}
	for _, line := range tail {
		fmt.Println(line)
	}
	return 0
}

func cmdRun(args []string) int {
	fs := flag.NewFlagSet("run", flag.ExitOnError)
	dir := fs.String("dir", "", "状态目录")
	watchStdin := fs.Bool("watch-stdin", false, "stdin 关闭时一并退出并收走所有隧道")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	return runHeadless(*dir, *watchStdin)
}

// startNetWatch 监视网络状态，断网恢复后立即让 supervisor 重连 failed 的隧道。
// 返回的 cancel 在主循环退出时调用，避免 goroutine 泄漏。
func startNetWatch(mgr *supervisor.Manager) (cancel func()) {
	ctx, cancel := context.WithCancel(context.Background())
	go netwatch.Run(ctx, 10*time.Second, mgr.NotifyNetworkUp)
	return cancel
}

func runHeadless(dir string, watchStdin bool) int {
	p := resolvePaths(dir)
	warnMissingSSH()
	lock, err := store.AcquireLock(p.lock)
	if err != nil {
		return exitWithError(err)
	}
	defer lock.Release()

	mgr, err := newManager(p)
	if err != nil {
		return exitWithError(err)
	}
	mgr.SetEmitter(func(ev store.Event) {
		fmt.Printf("%s [%s] %s %s\n", ev.Time.Format("15:04:05"), ev.Kind, ev.Name, ev.Message)
	})
	if cleaned := mgr.Reconcile(); len(cleaned) > 0 {
		fmt.Printf("已回收上一轮残留: %s\n", strings.Join(cleaned, ", "))
	}
	for _, err := range mgr.StartAutostart() {
		fmt.Fprintf(os.Stderr, "启动失败: %v\n", err)
	}

	srv, err := control.Serve(p.dir, mgr, version)
	if err != nil {
		return exitWithError(err)
	}
	defer srv.Close()
	stopNetWatch := startNetWatch(mgr)
	defer stopNetWatch()

	ctx, stop := signal.NotifyContext(context.Background(), daemonSignals()...)
	defer stop()
	if watchStdin {
		go func() {
			_, _ = io.Copy(io.Discard, os.Stdin)
			fmt.Println("stdin 已关闭（父进程退出），开始收走所有隧道")
			stop()
		}()
	}
	fmt.Println("supervisor 已启动，Ctrl-C 退出（退出会关闭所有隧道）")
	fmt.Printf("控制通道: %s\n", srv.Path())
	go watchConfigChanges(ctx, mgr)
	select {
	case <-ctx.Done():
	case <-srv.ShutdownRequested():
	}
	fmt.Println("正在关闭所有隧道…")
	mgr.Shutdown()
	fmt.Println("已全部关闭")
	return 0
}

func runTUI(dir string) int {
	p := resolvePaths(dir)
	warnMissingSSH()
	lock, err := store.AcquireLock(p.lock)
	if err != nil {
		return exitWithError(err)
	}
	defer lock.Release()

	mgr, err := newManager(p)
	if err != nil {
		return exitWithError(err)
	}
	reclaimed := mgr.Reconcile()
	if len(reclaimed) > 0 {
		fmt.Printf("已回收上一轮残留: %s\n", strings.Join(reclaimed, ", "))
	}
	for _, err := range mgr.StartAutostart() {
		fmt.Fprintf(os.Stderr, "自动启动失败: %v\n", err)
	}
	srv, err := control.Serve(p.dir, mgr, version)
	if err != nil {
		return exitWithError(err)
	}
	defer srv.Close()
	defer mgr.Shutdown()
	stopNetWatch := startNetWatch(mgr)
	defer stopNetWatch()
	return tui.Run(tui.Options{
		Manager:  mgr,
		LogDir:   p.logs,
		StateDir: p.dir,
		Version:  version,
		Shutdown: srv.ShutdownRequested(),
	})
}

func cmdControl(action string, args []string) int {
	fs := flag.NewFlagSet(action, flag.ExitOnError)
	dir := fs.String("dir", "", "状态目录")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	rest := fs.Args()
	if len(rest) != 1 {
		fmt.Fprintf(os.Stderr, "用法: spm %s <name>\n", action)
		return 2
	}
	p := resolvePaths(*dir)
	resp, err := control.Call(p.dir, control.Request{Cmd: action, Name: rest[0]})
	if err != nil {
		return exitWithError(err)
	}
	fmt.Println(resp.Message)
	return 0
}

func cmdUI(args []string) int {
	if runtime.GOOS != "darwin" {
		return cmdWeb(args)
	}
	path := appPath()
	if path == "" {
		fmt.Fprintln(os.Stderr, "错误: 找不到 SSH Proxy Manager.app，先执行 ssh-proxy-manager/build.sh 构建，或用 SPM_APP 指定路径")
		return 1
	}
	if err := exec.Command("open", path).Run(); err != nil {
		return exitWithError(err)
	}
	fmt.Printf("已打开 %s\n", path)
	return 0
}

func cmdShutdown(args []string) int {
	fs := flag.NewFlagSet("shutdown", flag.ExitOnError)
	dir := fs.String("dir", "", "状态目录")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	p := resolvePaths(*dir)
	resp, err := control.Call(p.dir, control.Request{Cmd: "shutdown"})
	if err != nil {
		return exitWithError(err)
	}
	if resp.Message != "" {
		fmt.Println(resp.Message)
	}
	return 0
}

// cmdWeb 是 Windows / Linux 上的图形界面：内核 + 本地 HTTP 界面，浏览器只是显示器。
func cmdWeb(args []string) int {
	fs := flag.NewFlagSet("web", flag.ExitOnError)
	dir := fs.String("dir", "", "状态目录")
	noOpen := fs.Bool("no-open", false, "不自动打开浏览器")
	port := fs.Int("port", webui.DefaultPort, "界面端口（被占用时自动顺延）")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	p := resolvePaths(*dir)
	warnMissingSSH()

	lock, err := store.AcquireLock(p.lock)
	if err != nil {
		// 已经有界面在跑：直接把它打开，不重复启动内核。
		if ep, readErr := webui.ReadEndpoint(p.dir); readErr == nil && webui.Healthy(ep.URL) {
			if !*noOpen {
				_ = openURL(ep.URL)
			}
			fmt.Printf("界面已在运行: %s\n", ep.URL)
			return 0
		}
		return exitWithError(err)
	}
	defer lock.Release()

	mgr, err := newManager(p)
	if err != nil {
		return exitWithError(err)
	}
	defer mgr.Shutdown()

	if cleaned := mgr.Reconcile(); len(cleaned) > 0 {
		fmt.Printf("已回收上一轮残留: %s\n", strings.Join(cleaned, ", "))
	}
	for _, err := range mgr.StartAutostart() {
		fmt.Fprintf(os.Stderr, "启动失败: %v\n", err)
	}

	srv, err := control.Serve(p.dir, mgr, version)
	if err != nil {
		return exitWithError(err)
	}
	defer srv.Close()

	web, err := webui.Serve(p.dir, mgr, version, *port)
	if err != nil {
		return exitWithError(err)
	}
	defer web.Close()
	stopNetWatch := startNetWatch(mgr)
	defer stopNetWatch()

	if !*noOpen {
		if err := openURL(web.URL()); err != nil {
			fmt.Fprintf(os.Stderr, "无法自动打开浏览器: %v\n", err)
			if guiMode {
				notifyError("无法自动打开浏览器，请手动访问：\n" + web.URL())
			}
		}
	}
	fmt.Printf("界面已启动: %s\n", web.URL())
	fmt.Println("保持这个窗口运行。退出方式：界面右上角「退出」、Ctrl-C，或直接关闭这个窗口（隧道会被一并收走）。")

	ctx, stop := signal.NotifyContext(context.Background(), daemonSignals()...)
	defer stop()
	go watchConfigChanges(ctx, mgr)
	select {
	case <-ctx.Done():
	case <-web.Done():
	case <-srv.ShutdownRequested():
	}
	fmt.Println("正在关闭所有隧道…")
	web.Close()
	srv.Close()
	mgr.Shutdown()
	fmt.Println("已全部关闭")
	return 0
}

// watchConfigChanges 让长期运行的 manager 收敛外部对 config.json 的改动
// （例如另一个终端执行 spm create/delete），界面与 run 共用。
func watchConfigChanges(ctx context.Context, mgr *supervisor.Manager) {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			added, removed, changed := mgr.ReloadDefinitions()
			for _, name := range added {
				fmt.Printf("配置同步: 新增 %s（未自动启动）\n", name)
			}
			for _, name := range changed {
				fmt.Printf("配置同步: %s 定义已更新\n", name)
			}
			for _, name := range removed {
				fmt.Printf("配置同步: %s 已从配置移除并停止\n", name)
			}
		}
	}
}

func openURL(url string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", url)
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	return cmd.Start()
}

func appPath() string {
	if path := os.Getenv("SPM_APP"); path != "" {
		return path
	}
	candidates := []string{"/Applications/SSH Proxy Manager.app"}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		candidates = append(candidates,
			filepath.Join(dir, "build", "SSH Proxy Manager.app"),
			filepath.Join(dir, "..", "build", "SSH Proxy Manager.app"),
			filepath.Join(dir, "..", "..", "build", "SSH Proxy Manager.app"),
		)
	}
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
	}
	return ""
}

func truncate(s string, limit int) string {
	if limit <= 0 || len(s) <= limit {
		return s
	}
	if limit < 2 {
		return s[:limit]
	}
	return s[:limit-1] + "…"
}

package control

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/config"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/logging"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/osautostart"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/store"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/supervisor"
)

const callTimeout = 60 * time.Second

// EndpointPath 返回控制通道端点路径（Unix 是 socket，Windows 是端点描述文件），用于展示与排障。
func EndpointPath(dir string) string {
	return endpointPath(dir)
}

type Request struct {
	Cmd        string             `json:"cmd"`
	Name       string             `json:"name,omitempty"`
	Lines      int                `json:"lines,omitempty"`
	Definition *config.Definition `json:"definition,omitempty"`
	Target     *config.SSHTarget  `json:"target,omitempty"`
	Token      string             `json:"token,omitempty"`
}

type Row struct {
	Definition      config.Definition `json:"definition"`
	Runtime         store.Runtime     `json:"runtime"`
	TargetLabel     string            `json:"target_label,omitempty"`
	DirectionLabel  string            `json:"direction_label,omitempty"`
	ForwardsDisplay string            `json:"forwards_display,omitempty"`
}

type Response struct {
	OK          bool               `json:"ok"`
	Error       string             `json:"error,omitempty"`
	Message     string             `json:"message,omitempty"`
	Version     string             `json:"version,omitempty"`
	ManagerPID  int                `json:"manager_pid,omitempty"`
	OSAutostart bool               `json:"os_autostart,omitempty"`
	Rows        []Row              `json:"rows,omitempty"`
	Targets     []config.SSHTarget `json:"targets,omitempty"`
	Logs        []string           `json:"logs,omitempty"`
}

type Server struct {
	path      string
	token     string
	listener  net.Listener
	mgr       *supervisor.Manager
	version   string
	closed    chan struct{}
	shutdown  chan struct{}
	shutOnce  sync.Once
	closeOnce sync.Once
	cleanup   func()
}

// Serve 在 dir 下监听控制通道；manager 进程退出时由 Close 清理端点。
func Serve(dir string, mgr *supervisor.Manager, version string) (*Server, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	listener, path, token, cleanup, err := listenEndpoint(dir)
	if err != nil {
		return nil, err
	}
	srv := &Server{
		path:     path,
		token:    token,
		listener: listener,
		mgr:      mgr,
		version:  version,
		closed:   make(chan struct{}),
		shutdown: make(chan struct{}),
		cleanup:  cleanup,
	}
	go srv.loop()
	return srv, nil
}

func (s *Server) Path() string {
	return s.path
}

// ShutdownRequested 在收到 shutdown 命令、内核开始收摊时关闭，
// 供 spm web / spm run 的主循环退出（命令本身不依赖调用方还活着）。
func (s *Server) ShutdownRequested() <-chan struct{} {
	return s.shutdown
}

func (s *Server) Close() {
	s.closeOnce.Do(func() {
		close(s.closed)
		_ = s.listener.Close()
		if s.cleanup != nil {
			s.cleanup()
		}
	})
}

func (s *Server) loop() {
	for {
		conn, err := s.listener.Accept()
		if err != nil {
			select {
			case <-s.closed:
				return
			default:
			}
			continue
		}
		go func() {
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(callTimeout))
			var req Request
			if err := json.NewDecoder(conn).Decode(&req); err != nil {
				_ = json.NewEncoder(conn).Encode(Response{Error: fmt.Sprintf("请求解析失败: %v", err)})
				return
			}
			if s.token != "" && req.Token != s.token {
				_ = json.NewEncoder(conn).Encode(Response{Error: "控制通道凭证不匹配"})
				return
			}
			resp := s.handle(req)
			_ = json.NewEncoder(conn).Encode(resp)
			if strings.EqualFold(strings.TrimSpace(req.Cmd), "shutdown") && resp.OK {
				s.shutOnce.Do(func() { close(s.shutdown) })
			}
		}()
	}
}

func (s *Server) handle(req Request) Response {
	return Dispatch(s.mgr, s.version, req)
}

// Dispatch 是控制通道与本地 HTTP 界面共用的命令分发入口。
func Dispatch(mgr *supervisor.Manager, version string, req Request) Response {
	cmd := strings.ToLower(strings.TrimSpace(req.Cmd))
	switch cmd {
	case "ping":
		return Response{OK: true, Version: version, ManagerPID: os.Getpid()}
	case "list", "snapshot":
		rows := buildRows(mgr)
		if cmd == "snapshot" {
			return Response{
				OK:          true,
				Version:     version,
				ManagerPID:  os.Getpid(),
				OSAutostart: osautostart.Enabled(),
				Rows:        rows,
				Targets:     mgr.Targets(),
			}
		}
		return Response{OK: true, OSAutostart: osautostart.Enabled(), Rows: rows}
	case "logs":
		if req.Name == "" {
			return Response{Error: "缺少 name"}
		}
		lines := req.Lines
		if lines <= 0 {
			lines = 200
		}
		tail, err := logging.Tail(mgr.LogPath(req.Name), lines)
		if err != nil {
			return Response{Error: err.Error()}
		}
		return Response{OK: true, Logs: tail}
	case "start", "stop", "restart", "delete":
		if req.Name == "" {
			return Response{Error: "缺少 name"}
		}
		if err := operate(mgr, cmd, req.Name); err != nil {
			return Response{Error: err.Error()}
		}
		return Response{OK: true, Message: fmt.Sprintf("%s 已%s", req.Name, actionLabel(cmd))}
	case "add", "update":
		if req.Definition == nil {
			return Response{Error: "缺少 definition"}
		}
		var err error
		if cmd == "add" {
			err = mgr.AddDefinition(*req.Definition)
		} else {
			err = mgr.UpdateDefinition(*req.Definition)
		}
		if err != nil {
			return Response{Error: err.Error()}
		}
		return Response{OK: true, Message: fmt.Sprintf("%s 已保存", req.Definition.Name)}
	case "targets":
		return Response{OK: true, Targets: mgr.Targets()}
	case "target-add", "target-update":
		if req.Target == nil {
			return Response{Error: "缺少 target"}
		}
		var err error
		if cmd == "target-add" {
			err = mgr.AddTarget(*req.Target)
		} else {
			err = mgr.UpdateTarget(*req.Target)
		}
		if err != nil {
			return Response{Error: err.Error()}
		}
		return Response{OK: true, Message: fmt.Sprintf("SSH 目标 %s 已保存", req.Target.Name)}
	case "target-delete":
		if req.Name == "" {
			return Response{Error: "缺少 name"}
		}
		if err := mgr.DeleteTarget(req.Name); err != nil {
			return Response{Error: err.Error()}
		}
		return Response{OK: true, Message: fmt.Sprintf("SSH 目标 %s 已删除", req.Name)}
	case "shutdown":
		go mgr.Shutdown()
		return Response{OK: true, Message: "manager 正在退出"}
	case "os-autostart-on":
		if err := osautostart.Enable(); err != nil {
			return Response{Error: err.Error()}
		}
		return Response{OK: true, Message: "已开启开机自动恢复（登录后自动启动并重连隧道）", OSAutostart: true}
	case "os-autostart-off":
		if err := osautostart.Disable(); err != nil {
			return Response{Error: err.Error()}
		}
		return Response{OK: true, Message: "已关闭开机自动恢复", OSAutostart: false}
	default:
		return Response{Error: fmt.Sprintf("未知命令 %q", req.Cmd)}
	}
}

func buildRows(mgr *supervisor.Manager) []Row {
	rows := make([]Row, 0)
	for _, row := range mgr.Rows() {
		rows = append(rows, Row{
			Definition:      row.Definition,
			Runtime:         row.Runtime,
			TargetLabel:     mgr.TargetLabel(row.Definition),
			DirectionLabel:  row.Definition.DirectionLabel(),
			ForwardsDisplay: row.Definition.ForwardsDisplay(),
		})
	}
	return rows
}

func operate(mgr *supervisor.Manager, cmd, name string) error {
	switch cmd {
	case "start":
		return mgr.Start(name)
	case "stop":
		return mgr.Stop(name)
	case "restart":
		return mgr.Restart(name)
	default:
		return mgr.DeleteDefinition(name)
	}
}

func actionLabel(cmd string) string {
	switch cmd {
	case "start":
		return "启动"
	case "stop":
		return "停止"
	case "restart":
		return "重启"
	default:
		return "删除"
	}
}

func Call(dir string, req Request) (Response, error) {
	conn, token, err := dialEndpoint(dir, 3*time.Second)
	if err != nil {
		return Response{}, fmt.Errorf("manager 未运行（控制通道 %s 不可用）", endpointPath(dir))
	}
	defer conn.Close()
	req.Token = token
	_ = conn.SetDeadline(time.Now().Add(callTimeout))
	if err := json.NewEncoder(conn).Encode(req); err != nil {
		return Response{}, err
	}
	var resp Response
	if err := json.NewDecoder(conn).Decode(&resp); err != nil {
		return Response{}, err
	}
	if !resp.OK {
		if resp.Error == "" {
			resp.Error = "操作失败"
		}
		return resp, errors.New(resp.Error)
	}
	return resp, nil
}

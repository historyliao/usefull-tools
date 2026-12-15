package webui

import (
	"crypto/rand"
	"embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/control"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/supervisor"
)

//go:embed static
var assets embed.FS

const (
	EndpointName  = "ui.json"
	DefaultPort   = 17890
	portScanLimit = 20
)

// Endpoint 是写进 ui.json 的发现信息，供再次启动时直接打开已有界面。
type Endpoint struct {
	URL     string `json:"url"`
	Addr    string `json:"addr"`
	Token   string `json:"token"`
	PID     int    `json:"pid"`
	Version string `json:"version"`
}

type Server struct {
	http      *http.Server
	ln        net.Listener
	token     string
	url       string
	path      string
	version   string
	mgr       *supervisor.Manager
	done      chan struct{}
	once      sync.Once
	closeOnce sync.Once
}

// Serve 在 127.0.0.1 上启动本地界面（仅本机可访问）。
func Serve(dir string, mgr *supervisor.Manager, version string, preferredPort int) (*Server, error) {
	ln, err := listen(preferredPort)
	if err != nil {
		return nil, err
	}
	token, err := randomToken()
	if err != nil {
		_ = ln.Close()
		return nil, err
	}
	s := &Server{
		ln:      ln,
		token:   token,
		url:     fmt.Sprintf("http://%s/?t=%s", ln.Addr().String(), token),
		path:    filepath.Join(dir, EndpointName),
		version: version,
		mgr:     mgr,
		done:    make(chan struct{}),
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/", s.handleIndex)
	mux.HandleFunc("/static/", s.handleStatic)
	mux.HandleFunc("/api", s.handleAPI)
	mux.HandleFunc("/healthz", s.handleHealth)
	s.http = &http.Server{
		Handler:           securityHeaders(mux),
		ReadHeaderTimeout: 5 * time.Second,
	}
	ep := Endpoint{
		URL:     s.url,
		Addr:    ln.Addr().String(),
		Token:   token,
		PID:     os.Getpid(),
		Version: version,
	}
	data, err := json.MarshalIndent(ep, "", "  ")
	if err != nil {
		_ = ln.Close()
		return nil, err
	}
	if err := os.WriteFile(s.path, append(data, '\n'), 0o600); err != nil {
		_ = ln.Close()
		return nil, err
	}
	go func() {
		_ = s.http.Serve(ln)
	}()
	return s, nil
}

func (s *Server) URL() string           { return s.url }
func (s *Server) Done() <-chan struct{} { return s.done }

func (s *Server) Close() {
	s.closeOnce.Do(func() {
		_ = s.http.Close()
		_ = os.Remove(s.path)
	})
}

func (s *Server) triggerDone() {
	go func() {
		// 给 HTTP 响应留一点时间落到浏览器，再通知主进程收摊。
		time.Sleep(250 * time.Millisecond)
		s.once.Do(func() { close(s.done) })
	}()
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = w.Write([]byte("ok"))
}

func (s *Server) handleIndex(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	if r.URL.Query().Get("t") != s.token {
		http.Error(w, "缺少或错误的访问凭证。请从终端里显示的 URL 打开，或重新运行 spm ui。", http.StatusForbidden)
		return
	}
	data, err := assets.ReadFile("static/index.html")
	if err != nil {
		http.Error(w, "界面资源缺失", http.StatusInternalServerError)
		return
	}
	page := strings.Replace(string(data), "__SPM_TOKEN__", s.token, 1)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(page))
}

func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/")
	data, err := assets.ReadFile(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	switch {
	case strings.HasSuffix(name, ".js"):
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	case strings.HasSuffix(name, ".css"):
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
	case strings.HasSuffix(name, ".svg"):
		w.Header().Set("Content-Type", "image/svg+xml")
	default:
		w.Header().Set("Content-Type", "application/octet-stream")
	}
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(data)
}

func (s *Server) handleAPI(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if r.Header.Get("X-SPM-Token") != s.token {
		writeJSON(w, http.StatusUnauthorized, control.Response{Error: "访问凭证不匹配"})
		return
	}
	if origin := r.Header.Get("Origin"); origin != "" && origin != "http://"+r.Host {
		writeJSON(w, http.StatusForbidden, control.Response{Error: "跨源请求被拒绝"})
		return
	}
	var req control.Request
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, control.Response{Error: "请求解析失败: " + err.Error()})
		return
	}
	resp := control.Dispatch(s.mgr, s.version, req)
	status := http.StatusOK
	if !resp.OK {
		status = http.StatusBadRequest
	}
	writeJSON(w, status, resp)
	if strings.EqualFold(req.Cmd, "shutdown") && resp.OK {
		s.triggerDone()
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-SPM-UI", "1")
		w.Header().Set("Content-Security-Policy",
			"default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; "+
				"connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
		next.ServeHTTP(w, r)
	})
}

func listen(preferredPort int) (net.Listener, error) {
	if preferredPort > 0 {
		for p := preferredPort; p < preferredPort+portScanLimit; p++ {
			if ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", p)); err == nil {
				return ln, nil
			}
		}
	}
	return net.Listen("tcp", "127.0.0.1:0")
}

func randomToken() (string, error) {
	var buf [18]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf[:]), nil
}

// ReadEndpoint 读取上一次运行留下的界面地址。
func ReadEndpoint(dir string) (Endpoint, error) {
	var ep Endpoint
	data, err := os.ReadFile(filepath.Join(dir, EndpointName))
	if err != nil {
		return ep, err
	}
	if err := json.Unmarshal(data, &ep); err != nil {
		return ep, err
	}
	return ep, nil
}

// Healthy 探测地址上的界面是否还在运行。
func Healthy(url string) bool {
	client := &http.Client{Timeout: 800 * time.Millisecond}
	resp, err := client.Get(url)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	return resp.StatusCode == http.StatusOK && resp.Header.Get("X-SPM-UI") == "1"
}

package webui

import (
	"encoding/json"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/control"
	"github.com/historyliao/usefull-tools/ssh-proxy-manager/internal/supervisor"
)

func newTestServer(t *testing.T) *Server {
	t.Helper()
	dir := t.TempDir()
	mgr, err := supervisor.New(
		filepath.Join(dir, "config.json"),
		filepath.Join(dir, "state.json"),
		filepath.Join(dir, "events.jsonl"),
		filepath.Join(dir, "logs"),
		"ssh",
	)
	if err != nil {
		t.Fatal(err)
	}
	srv, err := Serve(dir, mgr, "test-version", 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		srv.Close()
		mgr.Shutdown()
	})
	return srv
}

func TestIndexAndStaticRequireToken(t *testing.T) {
	srv := newTestServer(t)
	u, err := url.Parse(srv.URL())
	if err != nil {
		t.Fatal(err)
	}
	base := "http://" + u.Host

	resp, err := http.Get(base + "/")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("无 token 访问首页应返回 403，实际 %d", resp.StatusCode)
	}

	resp, err = http.Get(srv.URL())
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("带 token 访问首页应返回 200，实际 %d", resp.StatusCode)
	}
	if ct := resp.Header.Get("X-Frame-Options"); ct != "DENY" {
		t.Fatalf("缺少防 iframe 头: %q", ct)
	}

	resp2, err := http.Get(base + "/static/app.js")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("静态资源应可访问，实际 %d", resp2.StatusCode)
	}
}

func TestAPIAuthOriginAndSnapshot(t *testing.T) {
	srv := newTestServer(t)
	u, err := url.Parse(srv.URL())
	if err != nil {
		t.Fatal(err)
	}
	base := "http://" + u.Host
	token := u.Query().Get("t")

	post := func(body, origin, tok string) *http.Response {
		t.Helper()
		req, err := http.NewRequest(http.MethodPost, base+"/api", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		if tok != "" {
			req.Header.Set("X-SPM-Token", tok)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}

	resp := post(`{"cmd":"snapshot"}`, "", "")
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("无 token 调 API 应 401，实际 %d", resp.StatusCode)
	}

	resp = post(`{"cmd":"snapshot"}`, "http://evil.example", token)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("跨源调 API 应 403，实际 %d", resp.StatusCode)
	}

	resp = post(`{"cmd":"snapshot"}`, "", token)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("正常调 API 应 200，实际 %d", resp.StatusCode)
	}
	var out control.Response
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if !out.OK || out.Version != "test-version" || out.ManagerPID == 0 {
		t.Fatalf("snapshot 返回异常: %+v", out)
	}

	ep, err := ReadEndpoint(filepath.Dir(srv.path))
	if err != nil {
		t.Fatal(err)
	}
	if ep.Token != token || ep.URL != srv.URL() {
		t.Fatalf("ui.json 内容不一致: %+v", ep)
	}
}

func TestShutdownSignalsDone(t *testing.T) {
	srv := newTestServer(t)
	u, _ := url.Parse(srv.URL())
	token := u.Query().Get("t")
	req, err := http.NewRequest(http.MethodPost, "http://"+u.Host+"/api", strings.NewReader(`{"cmd":"shutdown"}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-SPM-Token", token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	select {
	case <-srv.Done():
	case <-time.After(3 * time.Second):
		t.Fatal("shutdown 后 Done 未关闭")
	}
}

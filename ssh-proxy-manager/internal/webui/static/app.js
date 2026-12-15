/* global fetch, document, window, setInterval, clearInterval */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const token = document.querySelector('meta[name="spm-token"]').content;
  const STATE_LABEL = {
    running: "运行中",
    stopped: "已停止",
    starting: "启动中",
    stopping: "停止中",
    restarting: "重连中",
    failed: "失败 · 自动恢复",
  };
  const REPO_HINT = "远端端口 → 本机服务：端口开在 SSH 服务器上，真正的服务在你本机。";
  const FWD_HINT = "本机端口 → 远端服务：端口开在本机，目标的连接由远端 sshd 发起。";

  const S = {
    rows: [],
    targets: [],
    version: "",
    pid: 0,
    online: null,
    selected: null,
    logName: null,
    follow: true,
    filter: "",
    editing: null,
    direction: "reverse",
    targetRef: "",
    forwards: [],
    custom: { user: "", host: "", port: 22, identity: "" },
    targetEditing: null,
    exiting: false,
    refreshing: false,
    osAutostart: false,
  };

  async function api(req) {
    const res = await fetch("/api", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-SPM-Token": token },
      body: JSON.stringify(req),
    });
    let data;
    try {
      data = await res.json();
    } catch {
      throw new Error("内核返回了无法解析的响应");
    }
    if (!data || !data.ok) {
      throw new Error((data && data.error) || `请求失败（HTTP ${res.status}）`);
    }
    return data;
  }

  function toast(message, kind) {
    const box = $("toasts");
    const item = document.createElement("div");
    item.className = "toast " + (kind || "ok");
    item.textContent = message;
    box.appendChild(item);
    window.setTimeout(() => item.remove(), 4200);
  }

  function setOnline(on, message) {
    S.online = on;
    const kernel = $("kernel");
    kernel.classList.toggle("online", on);
    kernel.classList.toggle("offline", !on);
    if (on) {
      const pid = S.pid ? ` · pid ${S.pid}` : "";
      $("kernel-text").textContent = `内核运行中 · v${S.version || "?"}${pid}`;
    } else {
      $("kernel-text").textContent = message ? `内核未连接：${message}` : "内核未连接";
    }
  }

  async function refresh() {
    if (S.refreshing || S.exiting) return;
    S.refreshing = true;
    try {
      const data = await api({ cmd: "snapshot" });
      S.rows = data.rows || [];
      S.targets = data.targets || [];
      S.version = data.version || "";
      S.pid = data.manager_pid || 0;
      S.osAutostart = !!data.os_autostart;
      if (S.selected && !S.rows.some((row) => row.definition.name === S.selected)) {
        S.selected = null;
        S.logName = null;
      }
      if (!S.selected && S.rows.length) {
        S.selected = S.rows[0].definition.name;
        S.logName = S.selected;
      }
      setOnline(true);
      updateAutostartBtn();
      render();
      if (S.follow && S.logName) await refreshLogs();
    } catch (err) {
      setOnline(false, err.message);
    } finally {
      S.refreshing = false;
    }
  }

  function updateAutostartBtn() {
    const btn = $("btn-autostart");
    btn.textContent = S.osAutostart ? "开机自启：开" : "开机自启：关";
    btn.classList.toggle("on", S.osAutostart);
    btn.title = S.osAutostart
      ? "已开启：登录 Windows 后自动启动并重连隧道。点击关闭。"
      : "开启后，Windows 登录时会自动启动内核并恢复隧道。";
  }

  async function toggleAutostart() {
    const turnOn = !S.osAutostart;
    try {
      const data = await api({ cmd: turnOn ? "os-autostart-on" : "os-autostart-off" });
      S.osAutostart = typeof data.os_autostart === "boolean" ? data.os_autostart : turnOn;
      updateAutostartBtn();
      toast(data.message || "完成");
    } catch (err) {
      toast(err.message, "error");
    }
  }

  function rowByName(name) {
    return S.rows.find((row) => row.definition.name === name) || null;
  }

  function selectRow(name, scroll) {
    S.selected = name;
    S.logName = name;
    render();
    if (scroll) refreshLogs();
  }

  function render() {
    const q = S.filter.trim().toLowerCase();
    const visible = S.rows.filter((row) => {
      if (!q) return true;
      const hay = [
        row.definition.name,
        row.target_label,
        row.forwards_display,
        row.direction_label,
        row.runtime.state,
        row.runtime.last_error,
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });

    $("groups").textContent = "";
    const empty = $("empty");
    empty.hidden = S.rows.length > 0;
    if (S.rows.length === 0) {
      renderDetail();
      return;
    }
    if (!visible.length) {
      const none = document.createElement("div");
      none.className = "panel no-match";
      none.textContent = "没有匹配的条目。";
      $("groups").appendChild(none);
    }
    appendGroup("reverse", "反向代理", visible.filter((r) => r.definition.direction !== "forward"));
    appendGroup("forward", "正向代理", visible.filter((r) => r.definition.direction === "forward"));
    renderDetail();
  }

  function appendGroup(direction, title, rows) {
    if (!rows.length) return;
    const group = document.createElement("section");
    group.className = "group";

    const head = document.createElement("div");
    head.className = "group-head";
    const h = document.createElement("h2");
    h.textContent = title;
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = `${rows.length} 条 · ${direction === "reverse" ? "远端监听" : "本机监听"}`;
    head.append(h, count);

    const panel = document.createElement("div");
    panel.className = "panel";
    const table = document.createElement("table");
    table.innerHTML =
      "<colgroup>" +
      '<col class="col-name"><col class="col-target"><col class="col-forward">' +
      '<col class="col-state"><col class="col-pid"><col class="col-restarts"><col class="col-actions">' +
      "</colgroup>" +
      "<thead><tr><th>名称</th><th>SSH 目标</th><th>转发</th><th>状态</th><th>PID</th><th>重启</th><th></th></tr></thead>";
    const tbody = document.createElement("tbody");

    for (const row of rows) {
      const def = row.definition;
      const rt = row.runtime;
      const tr = document.createElement("tr");
      tr.className = "row" + (def.name === S.selected ? " selected" : "") + (rt.state === "failed" ? " failed" : "");
      tr.dataset.name = def.name;

      const nameTd = document.createElement("td");
      const nameBox = document.createElement("div");
      nameBox.className = "name-cell";
      const strong = document.createElement("strong");
      strong.textContent = def.name;
      const small = document.createElement("small");
      small.className = "faint";
      small.textContent = def.autostart ? "autostart" : "手动启动";
      nameBox.append(strong, small);
      nameTd.appendChild(nameBox);

      const targetTd = document.createElement("td");
      targetTd.className = "mono";
      targetTd.textContent = row.target_label || "—";
      targetTd.title = row.target_label || "";

      const fwdTd = document.createElement("td");
      fwdTd.className = "mono faint";
      fwdTd.textContent = row.forwards_display || "—";
      fwdTd.title = row.forwards_display || "";

      const stateTd = document.createElement("td");
      stateTd.appendChild(stateBadge(rt.state));

      const pidTd = document.createElement("td");
      pidTd.className = "mono faint";
      pidTd.textContent = rt.pid ? String(rt.pid) : "—";

      const restartTd = document.createElement("td");
      restartTd.className = "mono faint";
      restartTd.textContent = String(rt.restarts || 0);

      const actionTd = document.createElement("td");
      const actions = document.createElement("div");
      actions.className = "row-actions";
      const active = ["running", "starting", "stopping", "restarting"].includes(rt.state);
      actions.appendChild(actionButton(active ? "stop" : "start", active ? "■" : "▶", active ? "停止" : "启动", def.name));
      actions.appendChild(actionButton("restart", "↻", "重启", def.name));
      actions.appendChild(actionButton("edit", "✎", "编辑", def.name));
      actions.appendChild(actionButton("delete", "✕", "删除", def.name));
      actionTd.appendChild(actions);

      tr.append(nameTd, targetTd, fwdTd, stateTd, pidTd, restartTd, actionTd);
      tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    panel.appendChild(table);
    group.append(head, panel);
    $("groups").appendChild(group);
  }

  function actionButton(action, glyph, title, name) {
    const btn = document.createElement("button");
    btn.className = "icon-btn " + action;
    btn.type = "button";
    btn.dataset.act = action;
    btn.dataset.name = name;
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.textContent = glyph;
    return btn;
  }

  function stateBadge(state) {
    const span = document.createElement("span");
    span.className = "state " + (state || "stopped");
    span.textContent = STATE_LABEL[state] || state || "未知";
    return span;
  }

  function renderDetail() {
    const row = rowByName(S.selected);
    const nameEl = $("detail-name");
    const stateEl = $("detail-state");
    const body = $("detail-body");

    body.textContent = "";
    if (!row) {
      nameEl.textContent = "未选择";
      stateEl.className = "state stopped";
      stateEl.textContent = "—";
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = "选择左侧的一条代理查看详情与日志。";
      body.appendChild(p);
      $("log").textContent = "（选择一条代理查看日志）";
      return;
    }

    const def = row.definition;
    const rt = row.runtime;
    nameEl.textContent = def.name;
    stateEl.className = "state " + (rt.state || "stopped");
    stateEl.textContent = STATE_LABEL[rt.state] || rt.state || "未知";

    const dl = document.createElement("dl");
    dl.className = "meta";
    addMeta(dl, "方向", def.direction === "forward" ? "正向代理 · -L / -D" : "反向代理 · -R");
    addMeta(dl, "SSH 目标", row.target_label || "—", true);
    addMeta(dl, "转发", null, false, forwardChips(def.forwards || []));
    addMeta(dl, "PID", rt.pid ? String(rt.pid) : "—");
    addMeta(dl, "重启次数", String(rt.restarts || 0));
    addMeta(dl, "重启策略", restartLabel(def.restart));
    addMeta(dl, "自动启动", def.autostart ? "是" : "否");
    if (validTime(rt.last_exit_at)) {
      const code = rt.last_exit_code == null ? "?" : rt.last_exit_code;
      addMeta(dl, "最近退出", `${code} · ${fmtTime(rt.last_exit_at)}`);
    }
    if (rt.last_error) addMeta(dl, "最近错误", rt.last_error, false, null, "error");
    body.appendChild(dl);

    const actions = document.createElement("div");
    actions.className = "detail-actions";
    const active = ["running", "starting", "stopping", "restarting"].includes(rt.state);
    actions.appendChild(textButton(active ? "停止" : "启动", () => doOp(active ? "stop" : "start", def.name), active ? "ghost" : "primary"));
    actions.appendChild(textButton("重启", () => doOp("restart", def.name)));
    actions.appendChild(textButton("编辑", () => openProxyModal(def)));
    actions.appendChild(textButton("删除", () => doOp("delete", def.name), "danger"));
    body.appendChild(actions);
  }

  function addMeta(dl, key, value, mono, node, cls) {
    const dt = document.createElement("dt");
    dt.textContent = key;
    const dd = document.createElement("dd");
    if (cls) dd.className = cls;
    if (mono) dd.className = (dd.className + " mono").trim();
    if (node) dd.appendChild(node);
    else dd.textContent = value == null ? "—" : value;
    dl.append(dt, dd);
  }

  function forwardChips(forwards) {
    const box = document.createElement("div");
    box.className = "forward-chips";
    if (!forwards.length) {
      box.textContent = "—";
      return box;
    }
    for (const f of forwards) {
      const chip = document.createElement("span");
      chip.className = "chip";
      const kind = document.createElement("b");
      kind.textContent = "-" + f.type;
      chip.append(kind, document.createTextNode(f.type === "D" ? `${f.bind_host}:${f.bind_port}` : `${f.bind_host}:${f.bind_port} → ${f.dest_host}:${f.dest_port}`));
      box.appendChild(chip);
    }
    return box;
  }

  function textButton(label, onClick, variant) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn small" + (variant ? " " + variant : "");
    btn.textContent = label;
    btn.addEventListener("click", onClick);
    return btn;
  }

  function restartLabel(value) {
    return { always: "总是重试", "on-failure": "失败时重试", never: "从不重试" }[value] || value || "—";
  }

  function fmtTime(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("zh-CN", { hour12: false });
  }

  function validTime(iso) {
    if (!iso) return false;
    const d = new Date(iso);
    return !Number.isNaN(d.getTime()) && d.getUTCFullYear() > 1970;
  }

  async function refreshLogs() {
    if (!S.logName) return;
    const name = S.logName;
    try {
      const data = await api({ cmd: "logs", name, lines: 400 });
      if (S.logName !== name) return;
      const pre = $("log");
      const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 24;
      const lines = data.logs || [];
      pre.textContent = lines.length ? lines.join("\n") : "（暂无日志）";
      if (atBottom) pre.scrollTop = pre.scrollHeight;
    } catch (err) {
      if (S.logName === name) $("log").textContent = `读取日志失败：${err.message}`;
    }
  }

  async function doOp(action, name) {
    if (action === "delete") {
      if (!window.confirm(`删除「${name}」？会先停掉隧道，日志文件保留。`)) return;
    }
    try {
      const data = await api({ cmd: action, name });
      toast(data.message || "完成");
      if (action === "delete" && S.selected === name) {
        S.selected = null;
        S.logName = null;
      }
      await refresh();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function startAll() {
    const targets = S.rows.filter((r) => ["stopped", "failed"].includes(r.runtime.state));
    if (!targets.length) {
      toast("没有需要启动的条目");
      return;
    }
    for (const row of targets) {
      try {
        await api({ cmd: "start", name: row.definition.name });
      } catch (err) {
        toast(`${row.definition.name}: ${err.message}`, "error");
      }
    }
    await refresh();
  }

  async function stopAll() {
    const targets = S.rows.filter((r) => ["running", "starting", "restarting"].includes(r.runtime.state));
    if (!targets.length) {
      toast("没有正在运行的条目");
      return;
    }
    if (!window.confirm(`停止全部 ${targets.length} 条隧道？`)) return;
    for (const row of targets) {
      try {
        await api({ cmd: "stop", name: row.definition.name });
      } catch (err) {
        toast(`${row.definition.name}: ${err.message}`, "error");
      }
    }
    await refresh();
  }

  /* ---------- 代理表单 ---------- */

  function defaultForward(type) {
    return { type: type || "R", bind_host: "127.0.0.1", bind_port: 9200, dest_host: "127.0.0.1", dest_port: 9200 };
  }

  function openProxyModal(def) {
    S.editing = def ? def.name : null;
    S.direction = def ? def.direction || "reverse" : "reverse";
    S.forwards = def && def.forwards && def.forwards.length ? def.forwards.map((f) => ({ ...f })) : [defaultForward(S.direction === "forward" ? "L" : "R")];
    S.targetRef = def ? def.target_ref || "" : S.targets.length ? S.targets[0].name : "";
    S.custom = {
      user: (def && def.target && def.target.user) || "",
      host: (def && def.target && def.target.host) || "",
      port: (def && def.target && def.target.port) || 22,
      identity: (def && def.target && def.target.identity) || "",
    };
    $("proxy-title").textContent = def ? `编辑代理 · ${def.name}` : "新建代理";
    $("f-name").value = def ? def.name : "";
    $("f-name").disabled = !!def;
    $("f-user").value = S.custom.user;
    $("f-host").value = S.custom.host;
    $("f-port").value = S.custom.port;
    $("f-identity").value = S.custom.identity;
    $("f-restart").value = (def && def.restart) || "on-failure";
    $("f-autostart").checked = def ? !!def.autostart : true;
    $("proxy-error").hidden = true;
    buildTargetOptions();
    syncDirectionUI();
    renderForwards();
    updatePreview();
    show("proxy-modal");
    window.setTimeout(() => $("f-name").focus(), 30);
  }

  function buildTargetOptions() {
    const sel = $("f-target");
    sel.textContent = "";
    const custom = document.createElement("option");
    custom.value = "";
    custom.textContent = "自定义 / 手动填写";
    sel.appendChild(custom);
    for (const t of S.targets) {
      const opt = document.createElement("option");
      opt.value = t.name;
      opt.textContent = `${t.name} · ${targetAddress(t)}`;
      sel.appendChild(opt);
    }
    if (S.targetRef && !S.targets.some((t) => t.name === S.targetRef)) S.targetRef = "";
    sel.value = S.targetRef;
    toggleTargetFields();
  }

  function targetAddress(t) {
    const host = t.port && Number(t.port) !== 22 ? `${t.host}:${t.port}` : t.host;
    return t.user ? `${t.user}@${host}` : host;
  }

  function toggleTargetFields() {
    const custom = !S.targetRef;
    $("f-custom").hidden = !custom;
    $("f-identity-wrap").hidden = !custom;
  }

  function syncDirectionUI() {
    for (const btn of $("f-direction").querySelectorAll("button")) {
      btn.classList.toggle("active", btn.dataset.dir === S.direction);
    }
    $("f-direction-hint").textContent = S.direction === "reverse" ? REPO_HINT : FWD_HINT;
    updatePreview();
    updateForwardHead();
  }

  function updateForwardHead() {
    const head = $("forward-head");
    head.children[4].textContent = S.direction === "reverse" ? "本机目标" : "远端目标";
    head.children[2].textContent = S.direction === "reverse" ? "远端端口" : "本机端口";
    head.children[5].textContent = "目标端口";
  }

  function renderForwards() {
    const list = $("forward-list");
    list.textContent = "";
    S.forwards.forEach((f, index) => list.appendChild(forwardRow(f, index)));
    updatePreview();
  }

  function forwardRow(f, index) {
    const row = document.createElement("div");
    row.className = "forward-row" + (f.type === "D" ? " is-d" : "");
    row.dataset.index = String(index);

    const type = document.createElement("select");
    type.className = "fm-type";
    const types = S.direction === "reverse" ? ["R"] : ["L", "D"];
    for (const t of types) {
      const opt = document.createElement("option");
      opt.value = t;
      opt.textContent = "-" + t;
      type.appendChild(opt);
    }
    type.value = f.type;
    if (type.value !== f.type) {
      f.type = type.value;
    }
    type.disabled = S.direction === "reverse";

    const bindHost = input("fm-bind-host", f.bind_host || "127.0.0.1", "监听地址");
    const bindPort = portInput("fm-bind-port", f.bind_port);
    const arrow = document.createElement("span");
    arrow.className = "arrow";
    arrow.textContent = "→";
    const destHost = input("fm-dest-host dest", f.dest_host || "127.0.0.1", "目标地址");
    const destPort = portInput("fm-dest-port dest", f.dest_port);
    const del = document.createElement("button");
    del.type = "button";
    del.className = "del";
    del.title = "删除这条转发";
    del.textContent = "✕";
    del.addEventListener("click", () => {
      syncForwardsFromDOM();
      S.forwards.splice(index, 1);
      if (!S.forwards.length) S.forwards.push(defaultForward(S.direction === "forward" ? "L" : "R"));
      renderForwards();
    });

    type.addEventListener("change", () => {
      syncForwardsFromDOM();
      S.forwards[index].type = type.value;
      renderForwards();
    });
    for (const el of [bindHost, bindPort, destHost, destPort]) {
      el.addEventListener("input", () => {
        syncForwardsFromDOM();
        updatePreview();
      });
    }

    row.append(type, bindHost, bindPort, arrow, destHost, destPort, del);
    return row;
  }

  function input(cls, value, placeholder) {
    const el = document.createElement("input");
    el.className = cls;
    el.value = value;
    el.placeholder = placeholder;
    el.autocomplete = "off";
    el.spellcheck = false;
    return el;
  }

  function portInput(cls, value) {
    const el = input(cls, value || "", "端口");
    el.type = "number";
    el.min = "1";
    el.max = "65535";
    return el;
  }

  function syncForwardsFromDOM() {
    const rows = $("forward-list").querySelectorAll(".forward-row");
    const next = [];
    rows.forEach((row) => {
      const type = S.direction === "reverse" ? "R" : row.querySelector(".fm-type").value;
      next.push({
        type,
        bind_host: row.querySelector(".fm-bind-host").value.trim() || "127.0.0.1",
        bind_port: number(row.querySelector(".fm-bind-port").value),
        dest_host: type === "D" ? "" : row.querySelector(".fm-dest-host").value.trim(),
        dest_port: type === "D" ? 0 : number(row.querySelector(".fm-dest-port").value),
      });
    });
    S.forwards = next;
  }

  function number(value) {
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) ? n : 0;
  }

  function currentTarget() {
    if (S.targetRef) {
      const t = S.targets.find((x) => x.name === S.targetRef);
      if (t) return { user: t.user, host: t.host, port: t.port || 22, identity: t.identity || "" };
    }
    return {
      user: $("f-user").value.trim(),
      host: $("f-host").value.trim(),
      port: number($("f-port").value) || 22,
      identity: $("f-identity").value.trim(),
    };
  }

  function updatePreview() {
    const target = currentTarget();
    const parts = ["ssh", "-N", "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", "-o", "TCPKeepAlive=yes"];
    if (target.port && target.port !== 22) parts.push("-p", String(target.port));
    if (target.identity) parts.push("-i", target.identity);
    for (const f of S.forwards) {
      if (!f.bind_port) continue;
      if (f.type === "D") parts.push("-D", `${f.bind_host || "127.0.0.1"}:${f.bind_port}`);
      else parts.push("-" + f.type, `${f.bind_host || "127.0.0.1"}:${f.bind_port}:${f.dest_host}:${f.dest_port}`);
    }
    const dest = target.host ? (target.user ? `${target.user}@${target.host}` : target.host) : "user@host";
    parts.push(dest);
    $("f-preview").textContent = parts.join(" ");
  }

  async function saveProxy() {
    syncForwardsFromDOM();
    const name = $("f-name").value.trim();
    const errEl = $("proxy-error");
    errEl.hidden = true;
    const fail = (msg) => {
      errEl.textContent = msg;
      errEl.hidden = false;
      errEl.scrollIntoView({ block: "nearest" });
      return;
    };
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
      return fail("名称只能包含字母、数字、点、下划线和连字符，且不能以符号开头。");
    }
    if (!S.forwards.length) return fail("至少需要一条转发规则。");
    for (const [i, f] of S.forwards.entries()) {
      if (!f.bind_port || f.bind_port < 1 || f.bind_port > 65535) return fail(`第 ${i + 1} 条转发的监听端口不合法。`);
      if (f.type !== "D") {
        if (!f.dest_host) return fail(`第 ${i + 1} 条转发缺少目标主机。`);
        if (!f.dest_port || f.dest_port < 1 || f.dest_port > 65535) return fail(`第 ${i + 1} 条转发的目标端口不合法。`);
      }
    }
    const target = currentTarget();
    if (!S.targetRef && !target.host) return fail("请填写 SSH 主机，或选择一条已保存的 SSH 目标。");
    if (!S.targetRef && target.port && (target.port < 1 || target.port > 65535)) return fail("SSH 端口不合法。");

    const def = {
      name,
      direction: S.direction,
      forwards: S.forwards,
      restart: $("f-restart").value,
      backoff: { initial: 1, max: 60, max_attempts: 5 },
      autostart: $("f-autostart").checked,
    };
    if (S.targetRef) {
      def.target_ref = S.targetRef;
      def.target = { user: "", host: "", port: 22 };
    } else {
      def.target = target;
    }
    try {
      const data = await api({ cmd: S.editing ? "update" : "add", definition: def });
      hide("proxy-modal");
      toast(data.message || "已保存");
      S.selected = name;
      S.logName = name;
      await refresh();
    } catch (err) {
      fail(err.message);
    }
  }

  /* ---------- SSH 目标 ---------- */

  function openTargets() {
    resetTargetForm();
    renderTargetList();
    show("targets-modal");
  }

  function renderTargetList() {
    const box = $("target-list");
    box.textContent = "";
    if (!S.targets.length) {
      const p = document.createElement("p");
      p.className = "target-empty";
      p.textContent = "还没有保存的 SSH 目标。";
      box.appendChild(p);
      return;
    }
    const panel = document.createElement("div");
    panel.className = "panel";
    const table = document.createElement("table");
    table.innerHTML = "<thead><tr><th>名称</th><th>SSH</th><th>私钥</th><th></th></tr></thead>";
    const tbody = document.createElement("tbody");
    for (const t of S.targets) {
      const tr = document.createElement("tr");
      const name = document.createElement("td");
      name.textContent = t.name;
      const addr = document.createElement("td");
      addr.className = "mono";
      addr.textContent = targetAddress(t);
      const identity = document.createElement("td");
      identity.className = "mono faint";
      identity.textContent = t.identity || "—";
      const ops = document.createElement("td");
      const wrap = document.createElement("div");
      wrap.className = "row-actions";
      const edit = document.createElement("button");
      edit.className = "icon-btn";
      edit.type = "button";
      edit.textContent = "✎";
      edit.title = "编辑";
      edit.addEventListener("click", () => editTarget(t));
      const del = document.createElement("button");
      del.className = "icon-btn stop";
      del.type = "button";
      del.textContent = "✕";
      del.title = "删除";
      del.addEventListener("click", () => deleteTarget(t.name));
      wrap.append(edit, del);
      ops.appendChild(wrap);
      tr.append(name, addr, identity, ops);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    panel.appendChild(table);
    box.appendChild(panel);
  }

  function editTarget(t) {
    S.targetEditing = t.name;
    $("target-form-title").textContent = `编辑目标 · ${t.name}`;
    $("t-name").value = t.name;
    $("t-name").disabled = true;
    $("t-user").value = t.user || "";
    $("t-host").value = t.host || "";
    $("t-port").value = t.port || 22;
    $("t-identity").value = t.identity || "";
    $("btn-save-target").textContent = "更新目标";
    $("target-error").hidden = true;
  }

  function resetTargetForm() {
    S.targetEditing = null;
    $("target-form-title").textContent = "新建目标";
    $("t-name").value = "";
    $("t-name").disabled = false;
    $("t-user").value = "";
    $("t-host").value = "";
    $("t-port").value = "22";
    $("t-identity").value = "";
    $("btn-save-target").textContent = "保存目标";
    $("target-error").hidden = true;
  }

  async function saveTarget() {
    const target = {
      name: $("t-name").value.trim(),
      user: $("t-user").value.trim(),
      host: $("t-host").value.trim(),
      port: number($("t-port").value) || 22,
      identity: $("t-identity").value.trim(),
    };
    const errEl = $("target-error");
    errEl.hidden = true;
    if (!target.name) {
      errEl.textContent = "目标名称必填。";
      errEl.hidden = false;
      return;
    }
    if (!target.host) {
      errEl.textContent = "主机必填。";
      errEl.hidden = false;
      return;
    }
    try {
      const data = await api({ cmd: S.targetEditing ? "target-update" : "target-add", target });
      toast(data.message || "已保存");
      resetTargetForm();
      await refresh();
      renderTargetList();
      buildTargetOptions();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    }
  }

  async function deleteTarget(name) {
    if (!window.confirm(`删除 SSH 目标「${name}」？仍被代理引用时会被拒绝。`)) return;
    try {
      const data = await api({ cmd: "target-delete", name });
      toast(data.message || "已删除");
      await refresh();
      renderTargetList();
      buildTargetOptions();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  /* ---------- 弹窗 / 事件 ---------- */

  function show(id) {
    $(id).hidden = false;
    document.body.classList.add("modal-open");
  }

  function hide(id) {
    $(id).hidden = true;
    if (document.querySelectorAll(".overlay:not([hidden])").length === 0) {
      document.body.classList.remove("modal-open");
    }
  }

  function exitApp() {
    if (!window.confirm("退出会立即断开所有隧道（远端监听端口也会随之释放）。确定退出？")) return;
    S.exiting = true;
    api({ cmd: "shutdown" })
      .then(() => {
        $("kernel").classList.remove("online");
        $("kernel").classList.add("offline");
        $("kernel-text").textContent = "已退出，可以关闭此页面";
        toast("已退出，所有隧道已收走。", "ok");
      })
      .catch((err) => {
        S.exiting = false;
        toast(err.message, "error");
      });
  }

  function bindEvents() {
    $("filter").addEventListener("input", (e) => {
      S.filter = e.target.value;
      render();
    });
    $("groups").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-act]");
      if (btn) {
        e.stopPropagation();
        const action = btn.dataset.act;
        const name = btn.dataset.name;
        if (action === "edit") {
          const row = rowByName(name);
          if (row) openProxyModal(row.definition);
          return;
        }
        doOp(action, name);
        return;
      }
      const tr = e.target.closest("tr.row");
      if (tr && tr.dataset.name) selectRow(tr.dataset.name, true);
    });

    $("btn-new").addEventListener("click", () => openProxyModal(null));
    $("btn-empty-new").addEventListener("click", () => openProxyModal(null));
    $("btn-start-all").addEventListener("click", startAll);
    $("btn-stop-all").addEventListener("click", stopAll);
    $("btn-targets").addEventListener("click", openTargets);
    $("btn-autostart").addEventListener("click", toggleAutostart);
    $("btn-exit").addEventListener("click", exitApp);
    $("btn-save-proxy").addEventListener("click", saveProxy);
    $("btn-add-forward").addEventListener("click", () => {
      syncForwardsFromDOM();
      const used = new Set(S.forwards.map((f) => f.bind_port));
      let port = 9200;
      while (used.has(port)) port++;
      S.forwards.push({
        type: S.direction === "forward" ? "L" : "R",
        bind_host: "127.0.0.1",
        bind_port: port,
        dest_host: "127.0.0.1",
        dest_port: port,
      });
      renderForwards();
    });
    $("btn-save-target").addEventListener("click", saveTarget);
    $("btn-reset-target").addEventListener("click", resetTargetForm);
    $("log-follow").addEventListener("change", (e) => {
      S.follow = e.target.checked;
      if (S.follow) refreshLogs();
    });
    $("log-refresh").addEventListener("click", refreshLogs);

    $("f-direction").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-dir]");
      if (!btn || btn.dataset.dir === S.direction) return;
      syncForwardsFromDOM();
      S.direction = btn.dataset.dir;
      for (const f of S.forwards) {
        if (S.direction === "reverse") {
          f.type = "R";
        } else if (f.type === "R") {
          f.type = "L";
        }
      }
      syncDirectionUI();
      renderForwards();
    });
    $("f-target").addEventListener("change", (e) => {
      S.targetRef = e.target.value;
      toggleTargetFields();
      updatePreview();
    });
    for (const id of ["f-user", "f-host", "f-port", "f-identity"]) {
      $(id).addEventListener("input", updatePreview);
    }

    for (const btn of document.querySelectorAll("[data-close]")) {
      btn.addEventListener("click", () => hide(btn.dataset.close));
    }
    for (const overlay of document.querySelectorAll(".overlay")) {
      overlay.addEventListener("mousedown", (e) => {
        if (e.target === overlay) hide(overlay.id);
      });
    }
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        for (const overlay of document.querySelectorAll(".overlay:not([hidden])")) hide(overlay.id);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n") {
        e.preventDefault();
        openProxyModal(null);
      }
    });
  }

  bindEvents();
  $("log-follow").checked = true;
  refresh();
  setInterval(() => {
    if (!S.exiting) refresh();
  }, 1600);
})();

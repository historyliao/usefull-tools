// 真 Chrome 端到端验证：加载未打包扩展 → 用 CDP 模拟点击工具栏按钮 →
// 在真实弹窗里操作 → 检查页面标题、Chrome 标签标题、刷新/跳转和会话存储。
//
// 需要 Chrome 150+（标签栏右键菜单的 tab context；Extensions.triggerAction 也才有）。
// 测试使用临时用户目录和本地页面，不会碰日常 Chrome 配置。
//
//   npm run test:e2e
//   CHROME_BIN=/path/to/chrome npm run test:e2e
//   受限环境可加 CHROME_NO_SANDBOX=1（沙箱内测试 Chrome 时使用）。
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const EXTENSION_PATH = fileURLToPath(new URL("../src", import.meta.url));
const CHROME =
  process.env.CHROME_BIN ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : process.platform === "win32"
      ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
      : "google-chrome");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PAGES = {
  "/a": { title: "页面 A", heading: "这是页面 A 的正文" },
  "/b": { title: "页面 B", heading: "这是页面 B 的正文" },
  "/close-me": { title: "待关闭页面", heading: "用于验证关闭标签页后的清理" },
  "/slow": { title: "慢页面", heading: "故意延迟返回的页面", delayMs: 1500 },
};

const server = createServer((request, response) => {
  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  if (pathname === "/favicon.svg") {
    const icon = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#FFF0E7"/><path d="M9 11.5h14M9 16.5h9.5M9 21.5h6" fill="none" stroke="#D46343" stroke-width="2.4" stroke-linecap="round"/></svg>',
    );
    response.writeHead(200, { "content-type": "image/svg+xml", "content-length": icon.length });
    response.end(icon);
    return;
  }
  const page = PAGES[pathname];
  if (!page) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("not found");
    return;
  }
  const sendPage = () => {
    const body = Buffer.from(
      `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" /><title>${page.title}</title>
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  </head>
  <body><main><h1>${page.heading}</h1><p>Tab Renamer e2e fixture</p></main></body>
</html>`,
      "utf8",
    );
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-length": body.length,
      "cache-control": "no-store",
    });
    response.end(body);
  };
  if (page.delayMs) setTimeout(sendPage, page.delayMs);
  else sendPage();
});
await new Promise((resolve) => server.listen(0, resolve));
const httpPort = server.address().port;
const originA = `http://127.0.0.1:${httpPort}`;
const originB = `http://localhost:${httpPort}`;

const profile = await mkdtemp(join(tmpdir(), "tab-renamer-e2e."));
let chrome;
let chromeStderr = "";
let browser;
let extensionId;
let popup = null;
let activePage = null;
let activeTabTargetId = null;
let serviceWorker = null;
const connections = new Set();
let checks = 0;

class CdpConnection {
  constructor(webSocket, label) {
    this.webSocket = webSocket;
    this.label = label;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.closed = false;

    webSocket.addEventListener("message", (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.id) {
        const handler = this.pending.get(message.id);
        if (!handler) return;
        this.pending.delete(message.id);
        if (message.error) {
          handler.reject(
            new Error(`${this.label} ${handler.method}: ${message.error.message ?? JSON.stringify(message.error)}`),
          );
        } else {
          handler.resolve(message.result);
        }
        return;
      }
      this.events.push(message);
    });
    webSocket.addEventListener("close", () => {
      this.closed = true;
      for (const handler of this.pending.values()) {
        handler.reject(new Error(`${this.label} 连接已关闭（等待 ${handler.method}）`));
      }
      this.pending.clear();
    });
    webSocket.addEventListener("error", () => {
      // "close" carries the actionable failure for callers awaiting a command.
    });
  }

  static async connect(url, label, timeoutMs = 10_000) {
    const socket = new WebSocket(url);
    const connection = new CdpConnection(socket, label);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`连接 ${label} 超时`));
      }, timeoutMs);
      socket.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      socket.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error(`连接 ${label} 失败`));
        },
        { once: true },
      );
    });
    return connection;
  }

  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error(`${this.label} 连接已关闭（发送 ${method}）`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.webSocket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, { userGesture = false } = {}) {
    const reply = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture,
    });
    if (reply.exceptionDetails) {
      throw new Error(
        `${this.label} 执行脚本失败：${
          reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text
        }`,
      );
    }
    return reply.result?.value;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.webSocket.close();
  }
}

function check(label, condition, details) {
  if (condition) {
    checks++;
    console.log(`✓ ${label}`);
    return;
  }
  console.log(`✗ ${label}${details === undefined ? "" : ` — ${JSON.stringify(details).slice(0, 700)}`}`);
  throw new Error(`检查失败：${label}`);
}

async function waitFor(probe, label, timeoutMs = 10_000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await probe();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${label}${lastError ? `（${lastError.message}）` : ""}`);
}

async function listTargets() {
  const reply = await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`);
  return await reply.json();
}

let devtoolsPort;

async function waitForDevToolsPort() {
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 150; i++) {
    if (chrome.exitCode !== null) {
      throw new Error(`Chrome 提前退出（code=${chrome.exitCode}）\n${chromeStderr.slice(-3000)}`);
    }
    try {
      const [port] = (await readFile(portFile, "utf8")).split("\n");
      if (port) return Number(port);
    } catch {
      // Chrome has not written the port file yet.
    }
    await sleep(150);
  }
  throw new Error(`Chrome 没有写出 DevToolsActivePort\n${chromeStderr.slice(-3000)}`);
}

async function connectTarget(targetId, label, isPage = false) {
  const entry = await waitFor(
    async () => (await listTargets()).find((target) => target.id === targetId),
    `${label} 的调试目标出现`,
  );
  const connection = await CdpConnection.connect(entry.webSocketDebuggerUrl, label);
  connection.targetId = targetId;
  connections.add(connection);
  if (isPage) {
    await connection.send("Page.enable");
    await connection.send("Runtime.enable");
  } else {
    await connection.send("Runtime.enable").catch(() => {});
  }
  return connection;
}

function attachedTabTargets() {
  return browser.events.filter(
    (event) =>
      event.method === "Target.attachedToTarget" && event.params.targetInfo.type === "tab",
  );
}

async function createTab(url) {
  const known = new Set(attachedTabTargets().map((event) => event.params.targetInfo.targetId));
  const { targetId } = await browser.send("Target.createTarget", { url });
  const tabEvent = await waitFor(() => {
    return browser.events.find(
      (event) =>
        event.method === "Target.attachedToTarget" &&
        event.params.targetInfo.type === "tab" &&
        !known.has(event.params.targetInfo.targetId) &&
        event.params.targetInfo.embedderData?.tabActive === true,
    );
  }, `新标签页的 tab target（${url}）`);

  const page = await connectTarget(targetId, `page ${new URL(url).pathname}`, true);
  page.tabTargetId = tabEvent.params.targetInfo.targetId;
  activePage = page;
  activeTabTargetId = page.tabTargetId;
  await activateActivePage();
  return page;
}

async function activateActivePage() {
  if (!activePage) throw new Error("没有活动页面");
  try {
    const { windowId } = await activePage.send("Browser.getWindowForTarget");
    await activePage.send("Browser.setWindowBounds", {
      windowId,
      bounds: { windowState: "normal" },
    });
  } catch {
    // A window that is already normal can reject redundant bounds changes.
  }
  await browser.send("Target.activateTarget", { targetId: activePage.targetId });
  await activePage.send("Page.bringToFront").catch(() => {});
  await sleep(120);
}

async function findPopupTarget() {
  return (await listTargets()).find(
    (target) =>
      target.type === "page" && target.url === `chrome-extension://${extensionId}/popup.html`,
  );
}

const READ_POPUP = `(() => {
  const byId = (id) => document.getElementById(id);
  const app = byId("app");
  return {
    readyState: document.readyState,
    mode: app?.dataset.mode ?? null,
    busy: app?.getAttribute("aria-busy") ?? null,
    currentLabel: document.querySelector(".section-label")?.textContent ?? "",
    originalTitle: byId("originalTitle")?.textContent ?? "",
    badgeHidden: byId("renamedBadge")?.hidden ?? true,
    noticeHidden: byId("notice")?.hidden ?? true,
    notice: byId("noticeText")?.textContent ?? "",
    value: byId("titleInput")?.value ?? "",
    inputDisabled: byId("titleInput")?.disabled ?? true,
    inputInvalid: byId("titleInput")?.getAttribute("aria-invalid") ?? "",
    counter: byId("counter")?.textContent ?? "",
    hint: byId("inputHint")?.textContent ?? "",
    saveDisabled: byId("saveButton")?.disabled ?? true,
    saveLabel: byId("saveButtonText")?.textContent ?? "",
    resetDisabled: byId("resetButton")?.disabled ?? true,
    resetLabel: byId("resetButton")?.textContent ?? "",
    clearHidden: byId("clearButton")?.hidden ?? true,
    status: byId("actionStatus")?.textContent ?? "",
    tone: byId("actionStatus")?.dataset.tone ?? "",
    active: document.activeElement?.id ?? "",
    faviconShown: !(byId("favicon")?.hidden ?? true),
    faviconFallbackHidden: byId("faviconFallback")?.hasAttribute("hidden") ?? true,
    faviconFallbackDisplay: getComputedStyle(byId("faviconFallback")).display,
    faviconDisplay: getComputedStyle(byId("favicon")).display,
    viewport: { width: window.innerWidth, height: window.innerHeight },
  };
})()`;

async function readPopup() {
  if (!popup || popup.closed) throw new Error("弹窗没有打开");
  return await popup.evaluate(READ_POPUP);
}

async function openPopup() {
  if (popup && !popup.closed && (await findPopupTarget())) return popup;
  if (popup) {
    popup.close();
    connections.delete(popup);
    popup = null;
  }

  const stale = await findPopupTarget();
  if (stale) {
    await browser.send("Target.closeTarget", { targetId: stale.id }).catch(() => {});
    await waitFor(async () => !(await findPopupTarget()), "旧弹窗关闭", 3000);
  }

  await activateActivePage();
  const opened = await browser.send("Extensions.triggerAction", {
    id: extensionId,
    targetId: activeTabTargetId,
  });
  // The action command returns {} both for popup-producing and non-popup
  // actions; the target appearing is the actual confirmation.
  void opened;

  const entry = await waitFor(findPopupTarget, "点击工具栏图标后出现扩展弹窗", 5000);
  popup = await CdpConnection.connect(entry.webSocketDebuggerUrl, "popup");
  popup.targetId = entry.id;
  connections.add(popup);
  await popup.send("Runtime.enable").catch(() => {});

  try {
    await waitFor(async () => {
      try {
        const state = await readPopup();
        // An image (for example a slow site favicon) can keep readyState at
        // "interactive" after the module has already rendered the popup.
        return state.readyState !== "loading" && state.mode !== "loading" ? state : null;
      } catch {
        return null;
      }
    }, "扩展弹窗完成初始化", 6000);
  } catch (error) {
    const debugState = await readPopup().catch((readError) => ({ readError: readError.message }));
    console.error("弹窗初始化失败时的界面状态：", JSON.stringify(debugState));
    throw error;
  }
  return popup;
}

async function closePopup() {
  if (!popup) return;
  const connection = popup;
  popup = null;
  await browser.send("Target.closeTarget", { targetId: connection.targetId }).catch(() => {});
  connection.close();
  connections.delete(connection);
  await waitFor(async () => !(await findPopupTarget()), "扩展弹窗关闭", 3000).catch(() => {});
  await sleep(80);
}

async function clickPopupButton(id) {
  await popup.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`, {
    userGesture: true,
  });
}

async function waitForAction(statusPrefix, tone) {
  return await waitFor(async () => {
    const state = await readPopup();
    return state.busy === "false" && state.status.startsWith(statusPrefix) && state.tone === tone
      ? state
      : null;
  }, `弹窗状态「${statusPrefix}」`);
}

async function setPopupInput(value) {
  await popup.evaluate(`(() => {
    const input = document.getElementById("titleInput");
    input.focus();
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
}

async function getTabInfo() {
  return await popup.evaluate(
    `chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => ({
      id: tab?.id,
      title: tab?.title,
      url: tab?.url,
      status: tab?.status,
    }))`,
  );
}

async function connectServiceWorker() {
  const entry = await waitFor(
    async () =>
      (await listTargets()).find(
        (target) =>
          target.type === "service_worker" &&
          target.url === `chrome-extension://${extensionId}/background.js`,
      ),
    "扩展 service worker 启动",
    5000,
  );
  serviceWorker = await CdpConnection.connect(entry.webSocketDebuggerUrl, "service worker");
  connections.add(serviceWorker);
  await serviceWorker.send("Runtime.enable").catch(() => {});
  return serviceWorker;
}

async function getStorage() {
  if (!serviceWorker || serviceWorker.closed) await connectServiceWorker();
  try {
    return (await serviceWorker.evaluate("chrome.storage.session.get(null)")) ?? {};
  } catch (error) {
    if (!serviceWorker.closed) throw error;
    await connectServiceWorker();
    return (await serviceWorker.evaluate("chrome.storage.session.get(null)")) ?? {};
  }
}

function titleRecords(storage) {
  return Object.fromEntries(
    Object.entries(storage).filter(([key]) => key.startsWith("tab-title:")),
  );
}

async function pageTitle(page = activePage) {
  return await page.evaluate("document.title");
}

async function waitForPageTitle(expected, label, timeoutMs = 8000) {
  return await waitFor(
    async () => ((await pageTitle()) === expected ? true : null),
    label,
    timeoutMs,
  );
}

async function waitForLoad(action, label) {
  const cursor = activePage.events.length;
  const result = await action();
  if (result?.errorText) throw new Error(`${label}：${result.errorText}`);
  await waitFor(
    () => activePage.events.slice(cursor).find((event) => event.method === "Page.loadEventFired"),
    `${label} 的 Page.loadEventFired`,
    15_000,
  );
}

async function tabTargetTitle() {
  return (await listTargets()).find((target) => target.id === activePage.targetId)?.title;
}

try {
  const chromeArgs = [
    `--user-data-dir=${profile}`,
    "--enable-unsafe-extension-debugging",
    `--load-extension=${EXTENSION_PATH}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-debugging-port=0",
    "about:blank",
  ];
  if (process.env.CHROME_NO_SANDBOX === "1") chromeArgs.push("--no-sandbox");
  chrome = spawn(CHROME, chromeArgs, { stdio: ["ignore", "ignore", "pipe"] });
  chrome.on("error", (error) => {
    chromeStderr += `\n${error.message}`;
  });
  chrome.stderr.on("data", (chunk) => {
    chromeStderr = (chromeStderr + chunk).slice(-16_000);
  });
  process.on("exit", () => chrome?.kill("SIGKILL"));

  devtoolsPort = await waitForDevToolsPort();
  const version = await (await fetch(`http://127.0.0.1:${devtoolsPort}/json/version`)).json();
  browser = await CdpConnection.connect(version.webSocketDebuggerUrl, "browser");
  connections.add(browser);
  await browser.send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
    filter: [{ type: "page", exclude: true }, {}],
  });

  let loaded;
  try {
    loaded = await browser.send("Extensions.loadUnpacked", { path: EXTENSION_PATH });
  } catch (error) {
    throw new Error(
      `Extensions.loadUnpacked 不可用：${error.message}。端到端测试需要 Chrome 150+，可通过 CHROME_BIN 指定。`,
    );
  }
  extensionId = loaded.id;
  console.log(`Chrome ${version.Browser} · 扩展 ${extensionId}\n`);
  await connectServiceWorker();

  // 0. 右键菜单：用真实 Chrome 的 contextMenus.update 确认菜单项已由 onInstalled 创建。
  const menuRegistration = await waitFor(async () => {
    try {
      const reply = await serviceWorker.evaluate(`new Promise((resolve) => {
        chrome.contextMenus.update(
          "rename-clicked-tab",
          { title: "重命名此标签页…" },
          () => {
            resolve({
              ok: !chrome.runtime.lastError,
              error: chrome.runtime.lastError?.message ?? null,
            });
          },
        );
      })`);
      return reply?.ok ? reply : null;
    } catch {
      return null;
    }
  }, "注册标签栏右键菜单", 5000);
  check("真实 Chrome 已注册标签栏右键菜单“重命名此标签页…”", menuRegistration.ok, menuRegistration);

  // 1. 真实点击工具栏图标（Extensions.triggerAction），会像用户点击一样授予 activeTab。
  const page = await createTab(`${originA}/a`);
  await waitFor(async () => {
    const info = await page.evaluate("({ href: location.href, ready: document.readyState, title: document.title })");
    return info.href === `${originA}/a` && info.ready === "complete" ? info : null;
  }, "测试页 A 加载完成");
  await openPopup();
  let state = await readPopup();
  let tabInfo = await getTabInfo();
  check(
    "点击工具栏图标打开真实弹窗，并拿到 activeTab 的标题和 URL",
    state.mode === "ready" &&
      state.originalTitle === "页面 A" &&
      state.currentLabel === "当前标签页" &&
      tabInfo.title === "页面 A" &&
      tabInfo.url === `${originA}/a`,
    { state, tabInfo },
  );
  check(
    "弹窗打开后输入框自动获得焦点，空输入时按钮状态正确",
    state.active === "titleInput" &&
      state.value === "" &&
      state.counter === "0 / 80" &&
      state.saveDisabled &&
      state.resetDisabled &&
      state.badgeHidden &&
      state.inputDisabled === false,
    state,
  );
  check(
    "清单中的 368px 弹窗宽度生效，并加载了页面 favicon",
    state.viewport.width === 368 &&
      state.faviconShown &&
      state.faviconFallbackHidden &&
      state.faviconFallbackDisplay === "none" &&
      state.faviconDisplay !== "none",
    state,
  );
  const tabId = tabInfo.id;

  // 2. 输入校验：纯空白、超过 80 个字符、清空按钮。
  await setPopupInput("   ");
  state = await readPopup();
  check(
    "纯空白不能提交，计数按规范化后的文本计算",
    state.counter === "0 / 80" && state.saveDisabled && state.resetDisabled,
    state,
  );

  await setPopupInput("字".repeat(81));
  state = await readPopup();
  check(
    "超过 80 字显示错误、禁用提交并标红计数",
    state.counter === "81 / 80" &&
      state.inputInvalid === "true" &&
      state.saveDisabled &&
      state.hint.includes("超出 1 个字符") &&
      state.clearHidden === false,
    state,
  );
  await clickPopupButton("clearButton");
  state = await readPopup();
  check(
    "清空按钮清空输入并保留焦点",
    state.value === "" && state.counter === "0 / 80" && state.inputInvalid === "false" && state.active === "titleInput",
    state,
  );

  // 3. 真正向弹窗输入文字并点击保存。
  const customTitle = "工作台 · 周报";
  await popup.send("Input.insertText", { text: customTitle });
  state = await waitFor(async () => {
    const next = await readPopup();
    return next.value === customTitle ? next : null;
  }, "键盘输入进入名称输入框");
  check(
    "键盘输入后计数、按钮和清除按钮联动",
    state.counter === "8 / 80" && state.saveDisabled === false && state.clearHidden === false,
    state,
  );
  await clickPopupButton("saveButton");
  state = await waitForAction("已应用", "success");
  check(
    "保存后弹窗展示成功态：原标题、自定义徽标、恢复按钮",
    state.value === customTitle &&
      state.originalTitle === "页面 A" &&
      state.currentLabel === "页面原标题" &&
      state.badgeHidden === false &&
      state.resetDisabled === false &&
      state.saveDisabled === true,
    state,
  );
  check(
    "页面的 document.title 和 Chrome 标签标题都变成自定义名称",
    (await pageTitle()) === customTitle && (await tabTargetTitle()) === customTitle,
    { documentTitle: await pageTitle(), tabTitle: await tabTargetTitle() },
  );
  tabInfo = await getTabInfo();
  check("Chrome tabs API 也报告自定义标签标题", tabInfo.title === customTitle && tabInfo.id === tabId, tabInfo);
  check(
    "只改标题，不改网页正文",
    (await page.evaluate("document.querySelector('h1').textContent")) === "这是页面 A 的正文",
  );
  let storage = await getStorage();
  let records = titleRecords(storage);
  const storageKey = `tab-title:${tabId}`;
  check(
    "自定义名称写入 chrome.storage.session（按标签页 ID 隔离）",
    records[storageKey]?.title === customTitle &&
      records[storageKey]?.originalTitle === "页面 A" &&
      Object.keys(records).length === 1,
    records,
  );

  if (process.env.TAB_RENAMER_SCREENSHOT) {
    const shot = await popup.send("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(process.env.TAB_RENAMER_SCREENSHOT, Buffer.from(shot.data, "base64"));
  }

  // 4. 页面自己在重命名之后改标题，守卫应该立刻改回并记住页面最新的自然标题。
  const immediateTitle = await page.evaluate(`(() => {
    document.title = "页面 A · 新标题";
    return document.title;
  })()`);
  check("页面脚本确实能短暂写入自己的新标题（用于验证守卫确实生效）", immediateTitle === "页面 A · 新标题");
  await waitForPageTitle(customTitle, "页面动态改标题后被守卫改回自定义名称");
  check("页面后续自行改标题时，标签仍显示自定义名称", (await pageTitle()) === customTitle);

  // 5. 恢复原标题：回到页面最新选择的标题，而不是初始快照。
  await clickPopupButton("resetButton");
  state = await waitForAction("已恢复原标题", "success");
  check(
    "恢复后弹窗回到未自定义状态，并展示页面最新的原标题",
    state.value === "" &&
      state.originalTitle === "页面 A · 新标题" &&
      state.currentLabel === "当前标签页" &&
      state.badgeHidden &&
      state.resetDisabled &&
      state.saveDisabled &&
      state.active === "titleInput",
    state,
  );
  check("恢复后页面和 Chrome 标签显示页面最新的原标题", (await pageTitle()) === "页面 A · 新标题" && (await tabTargetTitle()) === "页面 A · 新标题");
  records = titleRecords(await getStorage());
  check("恢复后当前标签页的会话记录被清理", Object.keys(records).length === 0, records);
  await page.evaluate(`(() => { document.title = "恢复之后自然更新"; return true; })()`);
  await sleep(80);
  check("恢复后不再拦截页面正常改标题", (await pageTitle()) === "恢复之后自然更新");
  await page.evaluate(`(() => { document.title = "页面 A"; return true; })()`);
  await closePopup();

  // 6. 刷新后保留：重新加载文档后 activeTab 仍有效，后台应重新安装守卫。
  await openPopup();
  await setPopupInput("刷新后还在");
  await clickPopupButton("saveButton");
  await waitForAction("已应用", "success");
  await closePopup();
  await waitForLoad(() => activePage.send("Page.reload", { ignoreCache: true }), "刷新页面 A");
  await waitForPageTitle("刷新后还在", "刷新后重新应用自定义名称");
  check(
    "刷新页面后自定义名称仍然生效，会话记录仍在",
    (await pageTitle()) === "刷新后还在" &&
      titleRecords(await getStorage())[storageKey]?.title === "刷新后还在",
  );
  await openPopup();
  state = await readPopup();
  check(
    "刷新后再次打开弹窗，仍显示已自定义的名称",
    state.mode === "ready" &&
      state.value === "刷新后还在" &&
      state.originalTitle === "页面 A" &&
      state.badgeHidden === false &&
      state.resetDisabled === false &&
      state.active === "titleInput",
    state,
  );
  await closePopup();

  // 7. 同源跳转后保留；新文档没有旧守卫，后台在 complete 时重新注入。
  await waitForLoad(() => activePage.send("Page.navigate", { url: `${originA}/b` }), "同源跳转到页面 B");
  await waitForPageTitle("刷新后还在", "同源跳转后重新应用自定义名称");
  check(
    "同源跳转后仍保留自定义名称，并记录新页面的原标题",
    (await pageTitle()) === "刷新后还在" &&
      (await activePage.evaluate("document.querySelector('h1').textContent")) === "这是页面 B 的正文" &&
      titleRecords(await getStorage())[storageKey]?.title === "刷新后还在",
  );
  await openPopup();
  state = await readPopup();
  check(
    "同源跳转后弹窗卡片显示新页面原标题“页面 B”",
    state.mode === "ready" && state.value === "刷新后还在" && state.originalTitle === "页面 B" && state.badgeHidden === false,
    state,
  );
  await closePopup();

  // 8. 跨站跳转：activeTab 被 Chrome 撤销，旧名称应自动清除、页面恢复自然标题。
  await waitForLoad(() => activePage.send("Page.navigate", { url: `${originB}/a` }), "跨站跳转到 localhost");
  await waitFor(
    async () => Object.keys(titleRecords(await getStorage())).length === 0,
    "跨站后后台清理失效的自定义名称记录",
  );
  check(
    "跨站后不再保留旧名称，页面展示自然标题",
    (await pageTitle()) === "页面 A" && (await activePage.evaluate("location.origin")) === originB,
  );
  await openPopup();
  state = await readPopup();
  check(
    "跨站后打开弹窗是干净的未自定义状态",
    state.mode === "ready" &&
      state.value === "" &&
      state.originalTitle === "页面 A" &&
      state.currentLabel === "当前标签页" &&
      state.resetDisabled &&
      state.saveDisabled &&
      state.badgeHidden,
    state,
  );
  await closePopup();

  // 9. 关闭标签页时清理会话记录。
  const closeMe = await createTab(`${originA}/close-me`);
  await waitFor(async () => {
    const info = await closeMe.evaluate("({ href: location.href, ready: document.readyState, title: document.title })");
    return info.href === `${originA}/close-me` && info.ready === "complete" ? info : null;
  }, "待关闭标签页加载完成");
  await openPopup();
  state = await readPopup();
  check("新标签页初始标题为页面自己的标题", state.mode === "ready" && state.originalTitle === "待关闭页面", state);
  await setPopupInput("临时标签");
  await clickPopupButton("saveButton");
  await waitForAction("已应用", "success");
  check("待关闭标签页成功改名", (await pageTitle()) === "临时标签");
  await closePopup();
  await browser.send("Target.closeTarget", { targetId: closeMe.targetId });
  await waitFor(
    async () => Object.keys(titleRecords(await getStorage())).length === 0,
    "关闭标签页后清理对应会话记录",
  );
  check("关闭已改名的标签页后，其会话记录被清理", true);

  // 10. Chrome 内置页不提供注入能力，弹窗应提前解释原因并禁用表单。
  const restrictedPage = await createTab("chrome://version/");
  await waitFor(async () => {
    try {
      return await restrictedPage.evaluate("location.protocol === 'chrome:' && document.readyState === 'complete'");
    } catch {
      return false;
    }
  }, "chrome://version 打开完成");
  await openPopup();
  state = await readPopup();
  check(
    "chrome:// 内置页打开弹窗时显示受限提示并禁用输入",
    state.mode === "restricted" &&
      state.noticeHidden === false &&
      state.notice.includes("无法访问此页面") &&
      state.inputDisabled &&
      state.saveDisabled &&
      state.resetDisabled,
    state,
  );
  await closePopup();

  // 11. 页面加载中打开弹窗：先显示等待态，加载完成后自动刷新为可编辑。
  await createTab(`${originA}/slow`);
  await openPopup();
  let slowState = await readPopup();
  check(
    "页面加载中打开弹窗会显示等待态并禁用表单",
    slowState.mode === "waiting" &&
      slowState.noticeHidden === false &&
      slowState.notice.includes("页面还在加载") &&
      slowState.inputDisabled &&
      slowState.saveDisabled &&
      slowState.resetDisabled,
    slowState,
  );
  slowState = await waitFor(async () => {
    const next = await readPopup();
    return next.mode === "restricted" && next.notice.includes("请关闭并重新打开弹窗")
      ? next
      : null;
  }, "慢页面加载完成后弹窗自动重试并提示重新打开");
  check(
    "页面加载期间拿到的 activeTab 不能跨导航沿用，弹窗说明需要重新打开",
    slowState.inputDisabled === true &&
      slowState.saveDisabled === true &&
      slowState.resetDisabled === true &&
      slowState.noticeHidden === false,
    slowState,
  );
  await closePopup();
  await openPopup();
  slowState = await readPopup();
  check(
    "重新点击工具栏图标打开弹窗后，慢页面恢复为可编辑状态",
    slowState.mode === "ready" &&
      slowState.originalTitle === "慢页面" &&
      slowState.inputDisabled === false &&
      slowState.saveDisabled === true &&
      slowState.resetDisabled === true &&
      slowState.noticeHidden === true &&
      slowState.active === "titleInput" &&
      slowState.value === "",
    slowState,
  );
  await closePopup();

  // 12. 多个标签页各自独立：切换、分别保存、关闭一个不影响另一个。
  const firstTab = await createTab(`${originA}/a`);
  await waitFor(async () => {
    const info = await firstTab.evaluate("({ href: location.href, ready: document.readyState, title: document.title })");
    return info.href === `${originA}/a` && info.ready === "complete" ? info : null;
  }, "多标签页测试的页面 A 加载完成");
  await openPopup();
  state = await readPopup();
  check(
    "新开的第一个标签页是干净的未自定义状态",
    state.mode === "ready" &&
      state.originalTitle === "页面 A" &&
      state.value === "" &&
      state.badgeHidden &&
      state.resetDisabled,
    state,
  );
  await setPopupInput("第一个标签");
  await clickPopupButton("saveButton");
  await waitForAction("已应用", "success");
  await closePopup();

  const secondTab = await createTab(`${originA}/b`);
  await waitFor(async () => {
    const info = await secondTab.evaluate("({ href: location.href, ready: document.readyState, title: document.title })");
    return info.href === `${originA}/b` && info.ready === "complete" ? info : null;
  }, "多标签页测试的页面 B 加载完成");
  check("第一个标签页在后台仍保持自己的自定义名称", (await pageTitle(firstTab)) === "第一个标签");
  await openPopup();
  state = await readPopup();
  check(
    "切换到第二个标签页后弹窗显示独立状态，不继承第一个标签页的名称",
    state.mode === "ready" &&
      state.originalTitle === "页面 B" &&
      state.value === "" &&
      state.badgeHidden &&
      state.resetDisabled,
    state,
  );
  await setPopupInput("第二个标签");
  await clickPopupButton("saveButton");
  await waitForAction("已应用", "success");
  records = titleRecords(await getStorage());
  check(
    "两个标签页各自保存一条会话记录",
    Object.keys(records).length === 2 &&
      Object.values(records)
        .map((record) => record.title)
        .sort()
        .join(",") === "第一个标签,第二个标签",
    records,
  );
  check(
    "两个标签页同时显示各自的自定义名称",
    (await pageTitle(firstTab)) === "第一个标签" && (await pageTitle(secondTab)) === "第二个标签",
  );
  await closePopup();
  await browser.send("Target.closeTarget", { targetId: secondTab.targetId });
  await waitFor(async () => {
    const remaining = titleRecords(await getStorage());
    return Object.keys(remaining).length === 1 &&
      Object.values(remaining)[0].title === "第一个标签";
  }, "关闭第二个标签页只清理它自己的记录");
  check(
    "关闭第二个标签页只清理它自己的记录，第一个标签页保持自定义名称",
    Object.values(titleRecords(await getStorage()))[0]?.title === "第一个标签" &&
      (await pageTitle(firstTab)) === "第一个标签",
  );
  activePage = firstTab;
  activeTabTargetId = firstTab.tabTargetId;
  await activateActivePage();
  await openPopup();
  state = await readPopup();
  check(
    "切回第一个标签页再次打开弹窗，仍显示它自己的自定义名称",
    state.mode === "ready" &&
      state.value === "第一个标签" &&
      state.originalTitle === "页面 A" &&
      state.badgeHidden === false &&
      state.resetDisabled === false,
    state,
  );
  await closePopup();

  // 13. 标签右键菜单：点击后台标签后应先激活它，再打开现有弹窗。
  const menuTab = await createTab(`${originA}/b`);
  await waitFor(async () => {
    const info = await menuTab.evaluate("({ href: location.href, ready: document.readyState, title: document.title })");
    return info.href === `${originA}/b` && info.ready === "complete" ? info : null;
  }, "右键菜单测试的页面 B 加载完成");
  await openPopup();
  const menuTabInfo = await getTabInfo();
  await closePopup();

  activePage = firstTab;
  activeTabTargetId = firstTab.tabTargetId;
  await activateActivePage();

  // The service worker cannot use dynamic import(), so run the real handler
  // module from a temporary extension page (popup.html opened as a normal tab).
  const { targetId: runnerTargetId } = await browser.send("Target.createTarget", {
    url: `chrome-extension://${extensionId}/popup.html`,
  });
  const runner = await connectTarget(runnerTargetId, "right-click menu test runner", true);
  await waitFor(async () => {
    try {
      return await runner.evaluate(
        "document.readyState === 'complete' && !!document.getElementById('titleInput')",
      );
    } catch {
      return false;
    }
  }, "右键菜单测试的扩展页面加载完成", 5000);
  const menuHandlerResult = await runner.evaluate(`(async () => {
    const { createTabMenuClickHandler } = await import(chrome.runtime.getURL("tab-menu.js"));
    let popupCalls = 0;
    const handleClick = createTabMenuClickHandler({
      tabs: chrome.tabs,
      windows: chrome.windows,
      action: { openPopup: async () => { popupCalls += 1; } },
    });
    const clickedTab = await chrome.tabs.get(${JSON.stringify(menuTabInfo.id)});
    handleClick({ menuItemId: "rename-clicked-tab" }, clickedTab);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    return { activeTabId: active?.id, popupCalls };
  })()`);
  check(
    "标签右键菜单处理器聚焦窗口、激活被点击的后台标签，并请求打开现有弹窗",
    menuHandlerResult.activeTabId === menuTabInfo.id && menuHandlerResult.popupCalls === 1,
    menuHandlerResult,
  );
  await browser.send("Target.closeTarget", { targetId: runnerTargetId });
  runner.close();
  connections.delete(runner);
  await waitFor(
    async () => !(await listTargets()).some((target) => target.id === runnerTargetId),
    "关闭右键菜单测试用的扩展页面",
    3000,
  );
  await sleep(80);

  // 在已经激活的后台标签上，确认 chrome.action.openPopup() 本身能用。
  activePage = menuTab;
  activeTabTargetId = menuTab.tabTargetId;
  await activateActivePage();
  await serviceWorker.evaluate("chrome.action.openPopup().then(() => true)");
  const directlyOpenedPopup = await waitFor(
    findPopupTarget,
    "chrome.action.openPopup() 打开现有弹窗",
    5000,
  );
  check("激活后台标签后，chrome.action.openPopup() 成功打开现有扩展弹窗", Boolean(directlyOpenedPopup));
  await browser.send("Target.closeTarget", { targetId: directlyOpenedPopup.id });
  await waitFor(async () => !(await findPopupTarget()), "关闭 action.openPopup 打开的弹窗", 3000);
  await sleep(80);

  // 用真实工具栏触发器重新授予 activeTab，验证新激活标签的弹窗内容。
  await openPopup();
  state = await readPopup();
  check(
    "从后台标签经右键菜单激活后，现有弹窗显示该标签的独立状态",
    state.mode === "ready" &&
      state.originalTitle === "页面 B" &&
      state.value === "" &&
      state.badgeHidden &&
      state.resetDisabled,
    state,
  );
  await closePopup();

  console.log(`\n端到端全部通过（${checks} 项检查）`);
} catch (error) {
  console.error(`\n✗ 端到端失败：${error.message}`);
  if (chromeStderr) console.error(`\nChrome stderr（末尾）：\n${chromeStderr.slice(-1800)}`);
  process.exitCode = 1;
} finally {
  try {
    if (popup && browser && !browser.closed) await closePopup();
  } catch {}
  for (const connection of connections) connection.close();
  if (browser && !browser.closed) browser.close();
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  });
  if (chrome && chrome.exitCode === null) {
    chrome.kill("SIGKILL");
    await sleep(200);
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }).catch(() => {});
}

import {
  MAX_TITLE_LENGTH,
  countCharacters,
  isRestrictedUrl,
  normalizeTitle,
  validateTitle,
} from "./title-utils.js";

const DEFAULT_HINT = "刷新或同源跳转后仍会保留，跨站后自动恢复原标题。";
const RESTRICTED_NOTICE =
  "这个页面受 Chrome 保护，扩展无法修改它的标签名称。请切换到普通网页后重试。";
const UNAVAILABLE_NOTICE =
  "无法访问此页面。Chrome 内置页面、扩展商店和受保护的 PDF 不允许扩展改名；本地文件页面还需在扩展详情中开启“允许访问文件网址”。";
const WAITING_NOTICE = "页面还在加载。加载完成后会自动重试。";
const REOPEN_NOTICE = "页面加载完成。请关闭并重新打开弹窗后再改名。";
const READ_FAILURE = "无法读取当前标签页，请关闭弹窗后重新打开。";
const GENERIC_ERROR = "操作失败，请稍后重试。";

const app = document.getElementById("app");
const currentLabel = document.querySelector(".section-label");
const favicon = document.getElementById("favicon");
const faviconFallback = document.getElementById("faviconFallback");
const originalTitle = document.getElementById("originalTitle");
const renamedBadge = document.getElementById("renamedBadge");
const notice = document.getElementById("notice");
const noticeText = document.getElementById("noticeText");
const renameForm = document.getElementById("renameForm");
const titleInput = document.getElementById("titleInput");
const counter = document.getElementById("counter");
const inputHint = document.getElementById("inputHint");
const clearButton = document.getElementById("clearButton");
const saveButton = document.getElementById("saveButton");
const saveButtonText = document.getElementById("saveButtonText");
const resetButton = document.getElementById("resetButton");
const actionStatus = document.getElementById("actionStatus");

const state = {
  mode: "loading", // loading | waiting | ready | restricted | error
  busy: false,
  pendingAction: null,
  tabId: null,
  record: null,
  displayTitle: "",
};

let loadTicket = 0;
let faviconTicket = 0;

function showFaviconFallback(show) {
  // <svg> is not an HTMLElement, so its `.hidden` property does not reflect
  // to the hidden attribute. Toggle the attribute explicitly.
  faviconFallback.toggleAttribute("hidden", !show);
}

function setNotice(message, kind = "notice") {
  notice.hidden = !message;
  notice.dataset.kind = kind;
  noticeText.textContent = message ?? "";
}

function setStatus(message, tone = "") {
  actionStatus.textContent = message ?? "";
  if (tone) {
    actionStatus.dataset.tone = tone;
  } else {
    delete actionStatus.dataset.tone;
  }
}

function setFavicon(url) {
  const ticket = ++faviconTicket;
  favicon.hidden = true;
  showFaviconFallback(true);
  favicon.removeAttribute("src");

  if (typeof url !== "string" || !/^(https?|data|blob|file):/i.test(url)) return;

  favicon.onload = () => {
    if (ticket !== faviconTicket) return;
    favicon.hidden = false;
    showFaviconFallback(false);
  };
  favicon.onerror = () => {
    if (ticket !== faviconTicket) return;
    favicon.hidden = true;
    showFaviconFallback(true);
  };
  favicon.src = url;
}

function renderCard() {
  currentLabel.textContent = state.record ? "页面原标题" : "当前标签页";
  originalTitle.textContent = state.displayTitle.trim() ? state.displayTitle : "未命名页面";
  originalTitle.title = state.displayTitle;
  renamedBadge.hidden = !state.record;
}

function syncControls() {
  const interactive = state.mode === "ready" && !state.busy;
  const value = titleInput.value;
  const validation = validateTitle(value);
  const count = countCharacters(normalizeTitle(value));
  const tooLong = count > MAX_TITLE_LENGTH;
  const unchanged =
    state.record !== null && validation.ok && validation.title === state.record.title;

  app.dataset.mode = state.mode;
  app.setAttribute("aria-busy", String(state.busy || state.mode === "loading"));

  titleInput.disabled = !interactive;
  clearButton.hidden = !interactive || value.length === 0;
  saveButton.disabled = !interactive || !validation.ok || unchanged;
  resetButton.disabled = !interactive || !state.record;

  saveButtonText.textContent = state.pendingAction === "rename" ? "正在应用…" : "应用名称";
  resetButton.textContent = state.pendingAction === "reset" ? "正在恢复…" : "恢复原标题";

  counter.textContent = `${count} / ${MAX_TITLE_LENGTH}`;
  counter.classList.toggle("is-over", tooLong);
  titleInput.setAttribute("aria-invalid", tooLong ? "true" : "false");

  if (tooLong) {
    inputHint.textContent = `已超出 ${count - MAX_TITLE_LENGTH} 个字符，请精简名称。`;
    inputHint.classList.add("is-error");
  } else {
    inputHint.textContent = DEFAULT_HINT;
    inputHint.classList.remove("is-error");
  }
}

function resetView() {
  state.mode = "loading";
  state.busy = false;
  state.pendingAction = null;
  state.tabId = null;
  state.record = null;
  state.displayTitle = "";
  titleInput.value = "";
  titleInput.setAttribute("aria-invalid", "false");
  originalTitle.textContent = "正在读取当前标签页…";
  originalTitle.removeAttribute("title");
  currentLabel.textContent = "当前标签页";
  renamedBadge.hidden = true;
  setFavicon(null);
  setNotice("");
  setStatus("");
  syncControls();
}

function failView(ticket, message) {
  if (ticket !== loadTicket) return;
  state.mode = "error";
  state.busy = false;
  state.pendingAction = null;
  state.record = null;
  state.displayTitle = "";
  originalTitle.textContent = "无法读取当前标签页";
  originalTitle.removeAttribute("title");
  currentLabel.textContent = "当前标签页";
  renamedBadge.hidden = true;
  setNotice(message, "danger");
  setStatus("");
  syncControls();
}

async function loadCurrentTab({ afterLoad = false } = {}) {
  const ticket = ++loadTicket;
  resetView();

  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    failView(ticket, READ_FAILURE);
    return;
  }
  if (ticket !== loadTicket) return;
  if (!tab || !Number.isInteger(tab.id)) {
    failView(ticket, READ_FAILURE);
    return;
  }

  state.tabId = tab.id;
  state.displayTitle = typeof tab.title === "string" ? tab.title : "";
  setFavicon(tab.favIconUrl);
  renderCard();

  if (tab.status === "loading") {
    state.mode = "waiting";
    if (!state.displayTitle) originalTitle.textContent = "页面加载中…";
    setNotice(WAITING_NOTICE);
    syncControls();
    return;
  }

  if (typeof tab.url !== "string" || !tab.url) {
    // On browser-owned pages activeTab intentionally withholds tab.url (and
    // tab.title). Treat a missing URL as inaccessible rather than offering a
    // form that can never succeed. If we got here after waiting for a page to
    // load, Chrome did not carry the original activeTab grant across the
    // navigation; only a fresh toolbar click can grant it for the new page.
    state.mode = "restricted";
    setNotice(afterLoad ? REOPEN_NOTICE : UNAVAILABLE_NOTICE);
    syncControls();
    return;
  }

  if (isRestrictedUrl(tab.url)) {
    state.mode = "restricted";
    setNotice(RESTRICTED_NOTICE);
    syncControls();
    return;
  }

  let reply;
  try {
    reply = await chrome.runtime.sendMessage({ type: "get-state", tabId: tab.id });
  } catch {
    failView(ticket, READ_FAILURE);
    return;
  }
  if (ticket !== loadTicket) return;
  if (!reply?.ok) {
    failView(ticket, reply?.error ?? READ_FAILURE);
    return;
  }

  state.record = reply.state ?? null;
  state.mode = "ready";
  if (state.record && typeof state.record.originalTitle === "string") {
    state.displayTitle = state.record.originalTitle;
  }
  titleInput.value = state.record?.title ?? "";
  renderCard();
  syncControls();
  titleInput.focus({ preventScroll: true });
  if (state.record) titleInput.select();
}

async function handleSubmit(event) {
  event.preventDefault();
  if (state.mode !== "ready" || state.busy || state.tabId === null) return;

  const validation = validateTitle(titleInput.value);
  if (!validation.ok) {
    setStatus(validation.error, "error");
    titleInput.focus({ preventScroll: true });
    return;
  }
  if (state.record && validation.title === state.record.title) {
    syncControls();
    return;
  }

  const ticket = loadTicket;
  const tabId = state.tabId;
  state.busy = true;
  state.pendingAction = "rename";
  syncControls();
  setStatus("正在应用新名称…");

  try {
    const reply = await chrome.runtime.sendMessage({
      type: "rename",
      tabId,
      title: validation.title,
    });
    if (ticket !== loadTicket || state.tabId !== tabId) return;

    if (!reply?.ok || !reply.state) {
      setStatus(reply?.error ?? GENERIC_ERROR, "error");
      return;
    }

    state.record = reply.state;
    state.displayTitle = reply.state.originalTitle;
    titleInput.value = reply.state.title;
    renderCard();
    setStatus("已应用，刷新或同源跳转后仍会保留。", "success");
  } catch {
    if (ticket === loadTicket && state.tabId === tabId) {
      setStatus("无法连接到扩展后台，请关闭弹窗后重试。", "error");
    }
  } finally {
    if (ticket === loadTicket && state.tabId === tabId) {
      state.busy = false;
      state.pendingAction = null;
      syncControls();
      if (state.mode === "ready") titleInput.focus({ preventScroll: true });
    }
  }
}

async function handleReset() {
  if (state.mode !== "ready" || state.busy || state.tabId === null || !state.record) return;

  const ticket = loadTicket;
  const tabId = state.tabId;
  const previousTitle = state.displayTitle;
  state.busy = true;
  state.pendingAction = "reset";
  syncControls();
  setStatus("正在恢复原标题…");

  try {
    const reply = await chrome.runtime.sendMessage({ type: "reset", tabId });
    if (ticket !== loadTicket || state.tabId !== tabId) return;

    if (!reply?.ok) {
      setStatus(reply?.error ?? GENERIC_ERROR, "error");
      return;
    }

    state.record = null;
    state.displayTitle =
      typeof reply.restoredTitle === "string" ? reply.restoredTitle : previousTitle;
    titleInput.value = "";
    renderCard();
    setStatus("已恢复原标题。", "success");
  } catch {
    if (ticket === loadTicket && state.tabId === tabId) {
      setStatus("无法连接到扩展后台，请关闭弹窗后重试。", "error");
    }
  } finally {
    if (ticket === loadTicket && state.tabId === tabId) {
      state.busy = false;
      state.pendingAction = null;
      syncControls();
      if (state.mode === "ready") titleInput.focus({ preventScroll: true });
    }
  }
}

titleInput.addEventListener("input", () => {
  if (state.mode !== "ready" || state.busy) return;
  setStatus("");
  syncControls();
});

clearButton.addEventListener("click", () => {
  if (state.mode !== "ready" || state.busy) return;
  titleInput.value = "";
  setStatus("");
  syncControls();
  titleInput.focus({ preventScroll: true });
});

renameForm.addEventListener("submit", (event) => {
  void handleSubmit(event);
});

resetButton.addEventListener("click", () => {
  void handleReset();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (state.mode !== "waiting" || tabId !== state.tabId || changeInfo.status !== "complete") {
    return;
  }
  // Let the service worker's own onUpdated handler re-install a custom name
  // first, so get-state below observes the record it wrote.
  setTimeout(() => {
    if (state.mode === "waiting" && state.tabId === tabId) {
      void loadCurrentTab({ afterLoad: true });
    }
  }, 80);
});

void loadCurrentTab();

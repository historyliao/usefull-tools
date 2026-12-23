import {
  COLOR_OPTIONS,
  DEFAULT_COLOR_ID,
  MAX_MARK_LENGTH,
  countCharacters,
  getColorOption,
  getHost,
  isMarkableUrl,
  markStorageKey,
  normalizeMarkRecord,
  normalizeMarkText,
  validateMarkText,
} from "./mark-utils.js";

const DEFAULT_HINT = "同一主机和端口下的页面共用，不区分路径。";
const UNSUPPORTED_NOTICE =
  "这个页面不支持页面标记。请在普通的 http:// 或 https:// 网页上使用。";
const READ_FAILURE = "无法读取当前标签页，请关闭弹窗后重新打开。";
const SAVED_MESSAGE = "已保存，本网站下的页面都会显示这个标记。";
const SAVED_WHILE_LOADING = "标记已保存，页面加载完成后会显示。";
const SAVED_NOT_SHOWN = "标记已保存，但当前页面暂时无法显示；请刷新页面后查看。";

const app = document.getElementById("app");
const siteHost = document.getElementById("siteHost");
const pageTitle = document.getElementById("pageTitle");
const favicon = document.getElementById("favicon");
const faviconFallback = document.getElementById("faviconFallback");
const markedBadge = document.getElementById("markedBadge");
const notice = document.getElementById("notice");
const noticeText = document.getElementById("noticeText");
const markForm = document.getElementById("markForm");
const markInput = document.getElementById("markInput");
const counter = document.getElementById("counter");
const inputHint = document.getElementById("inputHint");
const colorField = document.getElementById("colorField");
const colorOptions = document.getElementById("colorOptions");
const previewTag = document.getElementById("previewTag");
const previewText = document.getElementById("previewText");
const clearButton = document.getElementById("clearButton");
const saveButton = document.getElementById("saveButton");
const saveButtonText = document.getElementById("saveButtonText");
const removeButton = document.getElementById("removeButton");
const actionStatus = document.getElementById("actionStatus");

const state = {
  mode: "loading", // loading | ready | restricted | error
  busy: false,
  pendingAction: null, // save | remove
  tab: null,
  host: null,
  record: null,
  color: DEFAULT_COLOR_ID,
  pageTitle: "",
};

let loadTicket = 0;
let faviconTicket = 0;

function showFaviconFallback(show) {
  // <svg> is not an HTMLElement, so its `.hidden` property would not reflect.
  faviconFallback.toggleAttribute("hidden", !show);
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

function setNotice(message, kind = "notice") {
  notice.hidden = !message;
  notice.dataset.kind = kind;
  noticeText.textContent = message ?? "";
}

function setStatus(message, tone = "") {
  actionStatus.textContent = message ?? "";
  if (tone) actionStatus.dataset.tone = tone;
  else delete actionStatus.dataset.tone;
}

function updatePreview() {
  const color = getColorOption(state.color);
  const text = normalizeMarkText(markInput.value);
  previewTag.style.setProperty("--preview-bg", color.background);
  previewTag.style.setProperty("--preview-fg", color.foreground);
  previewText.textContent = text || "标记预览";
  previewTag.classList.toggle("is-empty", !text);
}

function colorInputs() {
  return colorOptions.querySelectorAll('input[type="radio"]');
}

function syncColorOptions() {
  for (const input of colorInputs()) input.checked = input.value === state.color;
}

function createColorOptions() {
  for (const color of COLOR_OPTIONS) {
    const label = document.createElement("label");
    label.className = "color-option";

    const input = document.createElement("input");
    input.type = "radio";
    input.name = "color";
    input.value = color.id;
    input.setAttribute("aria-label", color.name);
    input.addEventListener("change", () => {
      if (!input.checked) return;
      state.color = color.id;
      setStatus("");
      updatePreview();
      syncControls();
    });

    const swatch = document.createElement("span");
    swatch.className = "swatch";
    swatch.style.setProperty("--swatch", color.background);
    swatch.style.setProperty("--swatch-ink", color.foreground);
    const check = document.createElement("span");
    check.className = "swatch-check";
    check.setAttribute("aria-hidden", "true");
    check.textContent = "✓";
    swatch.append(check);

    const name = document.createElement("span");
    name.className = "color-name";
    name.textContent = color.label;

    label.append(input, swatch, name);
    colorOptions.append(label);
  }
}

function syncControls() {
  const interactive = state.mode === "ready" && !state.busy;
  const value = markInput.value;
  const validation = validateMarkText(value);
  const count = countCharacters(normalizeMarkText(value));
  const tooLong = count > MAX_MARK_LENGTH;
  const unchanged =
    state.record !== null &&
    validation.ok &&
    validation.text === state.record.text &&
    state.color === state.record.color;

  app.dataset.mode = state.mode;
  app.setAttribute("aria-busy", String(state.busy || state.mode === "loading"));

  markInput.disabled = !interactive;
  colorField.disabled = !interactive;
  clearButton.hidden = !interactive || value.length === 0;
  saveButton.disabled = !interactive || !validation.ok || unchanged;
  removeButton.disabled = !interactive || !state.record;

  saveButtonText.textContent =
    state.pendingAction === "save" ? "正在保存…" : state.record ? "保存修改" : "保存标记";
  removeButton.textContent = state.pendingAction === "remove" ? "正在移除…" : "移除标记";

  counter.textContent = `${count} / ${MAX_MARK_LENGTH}`;
  counter.classList.toggle("is-over", tooLong);
  markInput.setAttribute("aria-invalid", tooLong ? "true" : "false");

  if (tooLong) {
    inputHint.textContent = `已超出 ${count - MAX_MARK_LENGTH} 个字符，请精简文字。`;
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
  state.tab = null;
  state.host = null;
  state.record = null;
  state.color = DEFAULT_COLOR_ID;
  state.pageTitle = "";

  markInput.value = "";
  markInput.setAttribute("aria-invalid", "false");
  siteHost.textContent = "正在读取当前网站…";
  siteHost.removeAttribute("title");
  pageTitle.textContent = "";
  markedBadge.hidden = true;
  setFavicon(null);
  setNotice("");
  setStatus("");
  syncColorOptions();
  updatePreview();
  syncControls();
}

function failView(ticket, message) {
  if (ticket !== loadTicket) return;
  state.mode = "error";
  state.busy = false;
  state.pendingAction = null;
  state.tab = null;
  state.host = null;
  state.record = null;
  state.pageTitle = "";
  siteHost.textContent = "无法读取当前标签页";
  siteHost.removeAttribute("title");
  pageTitle.textContent = "";
  markedBadge.hidden = true;
  setFavicon(null);
  setNotice(message, "danger");
  setStatus("");
  syncColorOptions();
  updatePreview();
  syncControls();
}

async function ensureContentScript(tabId) {
  try {
    const reply = await chrome.tabs.sendMessage(tabId, { type: "page-marker-ping" });
    if (reply?.ok) return true;
  } catch {
    // The page was opened before the extension was (re)loaded.
  }

  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    const reply = await chrome.tabs.sendMessage(tabId, { type: "page-marker-ping" });
    return Boolean(reply?.ok);
  } catch {
    return false;
  }
}

async function loadCurrentTab() {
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

  state.tab = tab;
  state.pageTitle = typeof tab.title === "string" ? tab.title : "";
  setFavicon(tab.favIconUrl);

  const host = getHost(tab.url);
  const markable = isMarkableUrl(tab.url);
  siteHost.textContent = host ?? "—";
  if (host) siteHost.title = host;
  pageTitle.textContent = state.pageTitle.trim()
    ? state.pageTitle
    : host
      ? ""
      : "此页面无法标记";

  if (!markable || !host) {
    state.mode = "restricted";
    setNotice(UNSUPPORTED_NOTICE);
    syncControls();
    return;
  }

  state.host = host;
  const key = markStorageKey(host);
  let stored;
  try {
    stored = await chrome.storage.local.get([key, "lastColor"]);
  } catch {
    failView(ticket, READ_FAILURE);
    return;
  }
  if (ticket !== loadTicket) return;

  const record = normalizeMarkRecord(stored[key]);
  const lastColor = COLOR_OPTIONS.some((color) => color.id === stored.lastColor)
    ? stored.lastColor
    : DEFAULT_COLOR_ID;
  state.record = record;
  state.color = record?.color ?? lastColor;
  state.mode = "ready";
  markInput.value = record?.text ?? "";
  markedBadge.hidden = !record;

  syncColorOptions();
  updatePreview();
  syncControls();
  if (tab.status === "complete") void ensureContentScript(tab.id);
  markInput.focus({ preventScroll: true });
  if (record) markInput.select();
}

async function handleSubmit(event) {
  event.preventDefault();
  if (state.mode !== "ready" || state.busy || !state.tab) return;

  const validation = validateMarkText(markInput.value);
  if (!validation.ok) {
    setStatus(validation.error, "error");
    markInput.focus({ preventScroll: true });
    return;
  }
  const unchanged =
    state.record !== null &&
    validation.text === state.record.text &&
    state.color === state.record.color;
  if (unchanged) {
    syncControls();
    return;
  }

  const ticket = loadTicket;
  const tab = state.tab;
  const host = state.host;
  const key = markStorageKey(host);
  state.busy = true;
  state.pendingAction = "save";
  syncControls();
  setStatus("正在保存标记…");

  try {
    const record = {
      text: validation.text,
      color: state.color,
      updatedAt: Date.now(),
    };
    await chrome.storage.local.set({ [key]: record, lastColor: state.color });
    if (ticket !== loadTicket || state.tab?.id !== tab.id) return;

    state.record = { text: record.text, color: record.color };
    markInput.value = validation.text;
    markedBadge.hidden = false;
    updatePreview();

    if (tab.status !== "complete") {
      setStatus(SAVED_WHILE_LOADING, "success");
      return;
    }

    const shown = await ensureContentScript(tab.id);
    if (ticket !== loadTicket || state.tab?.id !== tab.id) return;
    setStatus(shown ? SAVED_MESSAGE : SAVED_NOT_SHOWN, shown ? "success" : "warning");
  } catch {
    if (ticket === loadTicket && state.tab?.id === tab.id) {
      setStatus("保存失败，请重试。", "error");
    }
  } finally {
    if (ticket === loadTicket && state.tab?.id === tab.id) {
      state.busy = false;
      state.pendingAction = null;
      syncControls();
      if (state.mode === "ready") markInput.focus({ preventScroll: true });
    }
  }
}

async function handleRemove() {
  if (state.mode !== "ready" || state.busy || !state.tab || !state.record) return;

  const ticket = loadTicket;
  const tabId = state.tab.id;
  const key = markStorageKey(state.host);
  state.busy = true;
  state.pendingAction = "remove";
  syncControls();
  setStatus("正在移除标记…");

  try {
    await chrome.storage.local.remove(key);
    if (ticket !== loadTicket || state.tab?.id !== tabId) return;

    state.record = null;
    markInput.value = "";
    markedBadge.hidden = true;
    updatePreview();
    setStatus("已移除标记。", "success");
  } catch {
    if (ticket === loadTicket && state.tab?.id === tabId) {
      setStatus("移除失败，请重试。", "error");
    }
  } finally {
    if (ticket === loadTicket && state.tab?.id === tabId) {
      state.busy = false;
      state.pendingAction = null;
      syncControls();
      if (state.mode === "ready") markInput.focus({ preventScroll: true });
    }
  }
}

markInput.addEventListener("input", () => {
  if (state.mode !== "ready" || state.busy) return;
  setStatus("");
  updatePreview();
  syncControls();
});

clearButton.addEventListener("click", () => {
  if (state.mode !== "ready" || state.busy) return;
  markInput.value = "";
  setStatus("");
  updatePreview();
  syncControls();
  markInput.focus({ preventScroll: true });
});

markForm.addEventListener("submit", (event) => {
  void handleSubmit(event);
});

removeButton.addEventListener("click", () => {
  void handleRemove();
});

createColorOptions();
void loadCurrentTab();

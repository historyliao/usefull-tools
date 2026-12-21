import { isRestrictedUrl, validateTitle } from "./title-utils.js";
import {
  TAB_MENU_CONTEXTS,
  TAB_MENU_ID,
  TAB_MENU_TITLE,
  createTabMenuClickHandler,
} from "./tab-menu.js";

const STORAGE_PREFIX = "tab-title:";
const INACCESSIBLE_MESSAGE =
  "无法修改此页面。Chrome 内置页面、扩展商店或受保护的 PDF 页面不允许扩展改名。";
const FILE_ACCESS_MESSAGE =
  "无法修改此本地文件页面。请在 chrome://extensions 中为本扩展开启“允许访问文件网址”。";

let operationQueue = Promise.resolve();

/** Serialize writes so closing/navigating a tab cannot race a rename. */
function enqueue(task) {
  const run = operationQueue.then(task, task);
  operationQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function storageKey(tabId) {
  return `${STORAGE_PREFIX}${tabId}`;
}

async function readRecord(tabId) {
  const key = storageKey(tabId);
  const stored = await chrome.storage.session.get(key);
  const record = stored[key];
  if (!record || typeof record.title !== "string") return null;
  return record;
}

async function writeRecord(tabId, record) {
  await chrome.storage.session.set({ [storageKey(tabId)]: record });
}

async function removeRecord(tabId) {
  await chrome.storage.session.remove(storageKey(tabId));
}

function failure(code, error) {
  return { ok: false, code, error };
}

function tabGone() {
  return failure("TAB_GONE", "当前标签页已关闭。");
}

function injectionError(error, tab, fallbackMessage = "无法修改当前标签页，请刷新页面后重试。") {
  const raw = error instanceof Error ? error.message : String(error);
  console.warn("[标签页改名] 注入页面失败：", raw);

  if (/No tab with id|Invalid tab ID|tab was closed|Tab .* was closed/i.test(raw)) {
    return tabGone();
  }
  if (/Frame with ID 0 was removed|The tab was closed|navigat/i.test(raw)) {
    return failure("PAGE_CHANGED", "页面正在跳转，请稍候再试。");
  }
  if (/Cannot access|Cannot be scripted|cannot be scripted|Missing host permission|permission to access|extensions gallery cannot be scripted/i.test(raw)) {
    if (tab?.url?.startsWith("file:")) return failure("FILE_ACCESS", FILE_ACCESS_MESSAGE);
    return failure("INACCESSIBLE_PAGE", INACCESSIBLE_MESSAGE);
  }
  return failure("OPERATION_FAILED", fallbackMessage);
}

/**
 * Runs inside the page's isolated world. document.title is what Chrome shows
 * on the tab. The observer keeps the custom title even when the page (or an
 * SPA router) changes it later, while remembering the page's latest title so
 * that "restore" returns to current page's own title rather than a stale one.
 *
 * This function is serialized by chrome.scripting.executeScript: keep it
 * self-contained (no references to module-scope values).
 */
function installTitle(tabTitle) {
  const stateKey = "__tabRenamerState_v1__";
  let state = globalThis[stateKey];

  if (!state) {
    state = {
      title: tabTitle,
      naturalTitle: document.title,
      observer: null,
      observedHead: null,
    };

    const syncTitle = () => {
      if (!state.title) return;

      // A page may replace <head> while soft-navigating; follow the new one.
      if (document.head && state.observedHead !== document.head) {
        state.observedHead = document.head;
        state.observer.observe(document.head, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      }

      if (document.title === state.title) return;
      state.naturalTitle = document.title;
      document.title = state.title;
    };

    state.observer = new MutationObserver(syncTitle);
    if (document.head) {
      state.observedHead = document.head;
      state.observer.observe(document.head, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
    if (document.documentElement) {
      // Only direct children are watched here: replacing <head> itself is
      // rare, and watching the whole document would wake on every DOM change.
      state.observer.observe(document.documentElement, { childList: true });
    }
    globalThis[stateKey] = state;
  }

  state.title = tabTitle;
  document.title = tabTitle;
  return { naturalTitle: state.naturalTitle, title: document.title };
}

/**
 * Also serialized into the page. Removes the observer, then restores the most
 * recent title the page itself chose (or the snapshot saved in session state
 * if the guard vanished after a page reload).
 */
function restoreNaturalTitle(fallbackTitle) {
  const stateKey = "__tabRenamerState_v1__";
  const state = globalThis[stateKey];
  const restoredTitle = state ? state.naturalTitle : fallbackTitle;

  if (state) {
    state.title = "";
    state.observer?.disconnect();
    delete globalThis[stateKey];
  }

  document.title = restoredTitle;
  return { restoredTitle: document.title };
}

async function inject(tabId, func, args = []) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func,
    args,
  });
  const mainFrame = results.find((entry) => entry.frameId === 0) ?? results[0];
  return mainFrame?.result;
}

function checkTabId(tabId) {
  return Number.isInteger(tabId) && tabId >= 0;
}

async function getState(tabId) {
  if (!checkTabId(tabId)) return failure("INVALID_TAB", "无效的标签页。");
  return { ok: true, state: await readRecord(tabId) };
}

async function renameTab(tabId, rawTitle) {
  if (!checkTabId(tabId)) return failure("INVALID_TAB", "无效的标签页。");

  const validation = validateTitle(rawTitle);
  if (!validation.ok) return failure(validation.code, validation.error);

  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch (error) {
    return injectionError(error, null);
  }

  if (tab.status === "loading") {
    return failure("PAGE_LOADING", "页面仍在加载，请稍候再试。");
  }
  if (isRestrictedUrl(tab.url)) {
    return failure("INACCESSIBLE_PAGE", INACCESSIBLE_MESSAGE);
  }

  let result;
  try {
    result = await inject(tabId, installTitle, [validation.title]);
  } catch (error) {
    return injectionError(error, tab);
  }
  if (!result || typeof result.naturalTitle !== "string") {
    return failure("OPERATION_FAILED", "无法读取当前页面的标题，请刷新页面后重试。");
  }

  const record = {
    title: validation.title,
    originalTitle: result.naturalTitle,
    updatedAt: Date.now(),
  };
  await writeRecord(tabId, record);
  return { ok: true, state: record };
}

async function resetTab(tabId) {
  if (!checkTabId(tabId)) return failure("INVALID_TAB", "无效的标签页。");

  const record = await readRecord(tabId);
  if (!record) return { ok: true, state: null };

  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch (error) {
    const result = injectionError(error, null, "恢复原标题失败，请重试。");
    if (result.code === "TAB_GONE") await removeRecord(tabId);
    return result;
  }

  if (tab.status === "loading") {
    return failure("PAGE_LOADING", "页面仍在加载，请稍候再试。");
  }

  let result;
  try {
    result = await inject(tabId, restoreNaturalTitle, [record.originalTitle ?? ""]);
  } catch (error) {
    return injectionError(error, tab, "恢复原标题失败，请重试。");
  }

  await removeRecord(tabId);
  return {
    ok: true,
    state: null,
    restoredTitle:
      typeof result?.restoredTitle === "string" ? result.restoredTitle : (record.originalTitle ?? ""),
  };
}

/**
 * activeTab survives a reload and same-origin navigation, so the service
 * worker can re-install the guard when the new document finishes loading.
 * If Chrome revoked the permission (cross-origin navigation, discarded tab,
 * etc.), forget the stale record and let the tab show its natural title.
 */
async function reapplyAfterNavigation(tabId) {
  const record = await readRecord(tabId);
  if (!record) return;

  try {
    const result = await inject(tabId, installTitle, [record.title]);
    if (result && typeof result.naturalTitle === "string") {
      await writeRecord(tabId, {
        ...record,
        originalTitle: result.naturalTitle,
        updatedAt: Date.now(),
      });
    }
  } catch {
    // Log the operation failure once from the explicit paths above; here a
    // failure most commonly means the tab moved to a new origin or closed.
    await removeRecord(tabId);
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== "complete") return;
  enqueue(() => reapplyAfterNavigation(tabId)).catch((error) => {
    console.warn("[标签页改名] 恢复标题失败：", error);
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  enqueue(() => removeRecord(tabId)).catch(() => {});
});

chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  enqueue(async () => {
    const record = await readRecord(removedTabId);
    if (record) await writeRecord(addedTabId, record);
    await removeRecord(removedTabId);
  }).catch(() => {});
});

function installTabContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create(
      {
        id: TAB_MENU_ID,
        title: TAB_MENU_TITLE,
        contexts: TAB_MENU_CONTEXTS,
      },
      () => {
        if (chrome.runtime.lastError) {
          console.warn("[标签页改名] 创建标签右键菜单失败：", chrome.runtime.lastError.message);
        }
      },
    );
  });
}

chrome.runtime.onInstalled.addListener(installTabContextMenu);
chrome.runtime.onStartup.addListener(installTabContextMenu);

chrome.contextMenus.onClicked.addListener(
  createTabMenuClickHandler({
    tabs: chrome.tabs,
    windows: chrome.windows,
    action: chrome.action,
    onError: (error) => {
      console.warn("[标签页改名] 通过标签右键菜单打开弹窗失败：", error);
    },
  }),
);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !message || typeof message !== "object") {
    return false;
  }

  let task;
  if (message.type === "get-state") {
    task = () => getState(message.tabId);
  } else if (message.type === "rename") {
    task = () => renameTab(message.tabId, message.title);
  } else if (message.type === "reset") {
    task = () => resetTab(message.tabId);
  } else {
    return false;
  }

  enqueue(task).then(sendResponse).catch((error) => {
    console.warn("[标签页改名] 操作失败：", error);
    sendResponse(failure("INTERNAL_ERROR", "操作失败，请稍后重试。"));
  });
  return true;
});

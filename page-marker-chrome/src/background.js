import {
  TAB_MENU_CONTEXTS,
  TAB_MENU_ID,
  TAB_MENU_TITLE,
  createTabMenuClickHandler,
  focusTabAndOpenPopup,
} from "./tab-menu.js";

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
          console.warn("[页面标记] 创建标签右键菜单失败：", chrome.runtime.lastError.message);
        }
      },
    );
  });
}

/** Existing pages do not receive a newly installed content script until reload. */
async function injectContentIntoOpenTabs() {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  await Promise.allSettled(
    tabs
      .filter((tab) => Number.isInteger(tab.id))
      .map((tab) =>
        chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ["content.js"],
        }),
      ),
  );
}

chrome.runtime.onInstalled.addListener(() => {
  installTabContextMenu();
  void injectContentIntoOpenTabs().catch((error) => {
    console.warn("[页面标记] 初始化已有标签页失败：", error);
  });
});

chrome.runtime.onStartup.addListener(installTabContextMenu);

chrome.contextMenus.onClicked.addListener(
  createTabMenuClickHandler({
    tabs: chrome.tabs,
    windows: chrome.windows,
    action: chrome.action,
    onError: (error) => {
      console.warn("[页面标记] 通过标签右键菜单打开编辑器失败：", error);
    },
  }),
);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message?.type !== "open-editor") return false;

  const tab = sender.tab;
  if (!tab || !Number.isInteger(tab.id) || !Number.isInteger(tab.windowId)) {
    sendResponse({ ok: false, error: "无法定位当前标签页。" });
    return false;
  }

  focusTabAndOpenPopup(
    {
      tabs: chrome.tabs,
      windows: chrome.windows,
      action: chrome.action,
    },
    tab,
  )
    .then(() => sendResponse({ ok: true }))
    .catch((error) => {
      console.warn("[页面标记] 点击页面书签打开编辑器失败：", error);
      sendResponse({ ok: false, error: "无法打开页面标记编辑器。" });
    });
  return true;
});

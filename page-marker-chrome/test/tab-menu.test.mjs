import test from "node:test";
import assert from "node:assert/strict";

import { TAB_MENU_ID, createTabMenuClickHandler } from "../src/tab-menu.js";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function createHarness() {
  const calls = [];
  const errors = [];
  let now = 0;
  let actionError = null;
  let windowError = null;
  let tabError = null;

  const handler = createTabMenuClickHandler({
    windows: {
      update: async (...args) => {
        calls.push(["windows.update", ...args]);
        if (windowError) throw windowError;
      },
    },
    tabs: {
      update: async (...args) => {
        calls.push(["tabs.update", ...args]);
        if (tabError) throw tabError;
      },
    },
    action: {
      openPopup: async (...args) => {
        calls.push(["action.openPopup", ...args]);
        if (actionError) throw actionError;
      },
    },
    now: () => now,
    onError: (error) => errors.push(error),
  });

  return {
    handler,
    calls,
    errors,
    advance(ms) {
      now += ms;
    },
    setActionError(error) {
      actionError = error;
    },
    setWindowError(error) {
      windowError = error;
    },
    setTabError(error) {
      tabError = error;
    },
  };
}

const click = { menuItemId: TAB_MENU_ID };
const backgroundTab = { id: 42, windowId: 7 };

test("标签右键菜单先聚焦窗口、激活被点击的标签页，再打开弹窗", async () => {
  const { handler, calls, errors } = createHarness();

  handler(click, backgroundTab);
  await settle();

  assert.deepEqual(calls, [
    ["windows.update", 7, { focused: true }],
    ["tabs.update", 42, { active: true }],
    ["action.openPopup"],
  ]);
  assert.deepEqual(errors, []);
});

test("多选标签的连续菜单事件只打开一次弹窗，防抖结束后可再次使用", async () => {
  const harness = createHarness();

  harness.handler(click, backgroundTab);
  harness.handler(click, { id: 43, windowId: 7 });
  await settle();
  assert.equal(harness.calls.filter(([name]) => name === "action.openPopup").length, 1);

  harness.advance(100);
  harness.handler(click, backgroundTab);
  await settle();
  assert.equal(harness.calls.filter(([name]) => name === "action.openPopup").length, 1);

  harness.advance(500);
  harness.handler(click, backgroundTab);
  await settle();
  assert.equal(harness.calls.filter(([name]) => name === "action.openPopup").length, 2);
});

test("忽略其他菜单项、空事件和缺少标签 ID 的事件", async () => {
  const { handler, calls, errors } = createHarness();

  handler({ menuItemId: "another-action" }, backgroundTab);
  handler(click, null);
  handler(click, { id: "42", windowId: 7 });
  handler(click, { id: 42, windowId: undefined });
  handler(null, backgroundTab);
  await settle();

  assert.deepEqual(calls, []);
  assert.deepEqual(errors, []);
});

test("打开弹窗失败会交给 onError，并释放锁以便重试", async () => {
  const harness = createHarness();
  const failure = new Error("openPopup failed");
  harness.setActionError(failure);

  harness.handler(click, backgroundTab);
  await settle();

  assert.deepEqual(harness.errors, [failure]);
  assert.equal(harness.calls.filter(([name]) => name === "action.openPopup").length, 1);

  harness.setActionError(null);
  harness.advance(500);
  harness.handler(click, backgroundTab);
  await settle();

  assert.deepEqual(harness.errors, [failure]);
  assert.equal(harness.calls.filter(([name]) => name === "action.openPopup").length, 2);
});

test("窗口或标签页激活失败时停止后续调用并报告错误", async () => {
  const harness = createHarness();
  const windowFailure = new Error("window gone");
  harness.setWindowError(windowFailure);
  harness.handler(click, backgroundTab);
  await settle();

  assert.deepEqual(harness.errors, [windowFailure]);
  assert.deepEqual(harness.calls, [["windows.update", 7, { focused: true }]]);

  harness.setWindowError(null);
  harness.setTabError(new Error("tab gone"));
  harness.advance(500);
  harness.handler(click, backgroundTab);
  await settle();

  assert.equal(harness.errors.length, 2);
  assert.equal(harness.calls.filter(([name]) => name === "action.openPopup").length, 0);
});

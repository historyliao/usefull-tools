import test from "node:test";
import assert from "node:assert/strict";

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
} from "../src/mark-utils.js";

test("normalizeMarkText 清理换行、制表符、控制字符和首尾空白", () => {
  assert.equal(normalizeMarkText("  待核对\n\t·\u0000 报价页  "), "待核对 · 报价页");
  assert.equal(normalizeMarkText("A\r\nB\u2028C"), "A B C");
  assert.equal(normalizeMarkText(null), "");
  assert.equal(normalizeMarkText(undefined), "");
});

test("countCharacters 按用户看到的字素计数", () => {
  assert.equal(countCharacters("页面标记"), 4);
  assert.equal(countCharacters("待核对 · 报价页"), 9);
  assert.equal(countCharacters("👩‍💻"), 1);
  assert.equal(countCharacters("🇨🇳"), 1);
  assert.equal(countCharacters("👍🏽"), 1);
});

test("validateMarkText 拒绝空文字和纯空白", () => {
  for (const value of ["", "   ", "\n\t", "\u0000"]) {
    const result = validateMarkText(value);
    assert.equal(result.ok, false);
    assert.equal(result.code, "EMPTY_MARK");
  }
});

test("validateMarkText 返回规范化后的文字", () => {
  const result = validateMarkText("  发布\n窗口  ");
  assert.deepEqual(result, { ok: true, text: "发布 窗口", count: 5 });
});

test("validateMarkText 按字素执行 24 字符上限", () => {
  const atLimit = "字".repeat(MAX_MARK_LENGTH);
  assert.equal(validateMarkText(atLimit).ok, true);
  assert.equal(validateMarkText(`${atLimit}多`).code, "MARK_TOO_LONG");

  const emojis = "👩‍💻".repeat(MAX_MARK_LENGTH);
  assert.equal(validateMarkText(emojis).ok, true);
  assert.equal(validateMarkText(`a${emojis}`).code, "MARK_TOO_LONG");
});

test("标记按主机和端口作为存储键，不包含路径、参数和协议", () => {
  assert.equal(getHost("http://127.0.0.1:3000/a/b?q=1#part"), "127.0.0.1:3000");
  assert.equal(getHost("http://127.0.0.1:3000/other"), "127.0.0.1:3000");
  assert.equal(getHost("http://127.0.0.1:4173/a"), "127.0.0.1:4173");
  assert.equal(getHost("https://example.com/docs"), "example.com");
  assert.equal(getHost("https://example.com:8443/docs"), "example.com:8443");
  assert.equal(getHost("http://[::1]:8080/a"), "[::1]:8080");
  assert.equal(getHost("https://user:pass@example.com:9443/a"), "example.com:9443");
  assert.equal(getHost("http://example.com/a"), getHost("https://example.com/b"));
  assert.equal(markStorageKey("127.0.0.1:3000"), "mark:127.0.0.1:3000");
  assert.equal(markStorageKey("127.0.0.1:4173"), "mark:127.0.0.1:4173");
});

test("非 http(s) 地址不能用于页面标记", () => {
  for (const value of [
    "chrome://extensions/",
    "chrome://newtab/",
    "about:blank",
    "edge://settings/",
    "chrome-extension://abcdefghijklmnop/popup.html",
    "file:///tmp/notes.html",
    "data:text/html,<title>x</title>",
    "not a url",
    "",
    undefined,
  ]) {
    assert.equal(getHost(value), null, String(value));
    assert.equal(isMarkableUrl(value), false, String(value));
  }
});

test("Chrome 内置网页版的扩展商店不能在页面中注入标记", () => {
  assert.equal(isMarkableUrl("http://127.0.0.1:8080/project"), true);
  assert.equal(isMarkableUrl("https://example.com/docs?q=1#top"), true);
  assert.equal(isMarkableUrl("https://chrome.google.com/other"), true);
  assert.equal(isMarkableUrl("https://chromewebstore.google.com/detail/abc"), false);
  assert.equal(isMarkableUrl("https://chrome.google.com/webstore/detail/abc"), false);
  assert.equal(getHost("https://chromewebstore.google.com/detail/abc"), "chromewebstore.google.com");
});

test("normalizeMarkRecord 校验历史数据并回退未知颜色", () => {
  assert.deepEqual(normalizeMarkRecord({ text: " 待核对 ", color: "yellow" }), {
    text: "待核对",
    color: "yellow",
  });
  assert.deepEqual(normalizeMarkRecord({ text: "待核对", color: "not-a-color" }), {
    text: "待核对",
    color: DEFAULT_COLOR_ID,
  });
  assert.equal(normalizeMarkRecord({ text: "   ", color: "red" }), null);
  assert.equal(normalizeMarkRecord("not an object"), null);
  assert.equal(normalizeMarkRecord(null), null);
});

test("六种标记颜色的文字对比度都达到 4.5:1", () => {
  const luminance = (hex) => {
    const channels = hex
      .match(/[0-9a-f]{2}/gi)
      .map((part) => parseInt(part, 16) / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  };
  const contrast = (foreground, background) => {
    const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
    return (lighter + 0.05) / (darker + 0.05);
  };

  assert.equal(COLOR_OPTIONS.length, 6);
  assert.equal(new Set(COLOR_OPTIONS.map((color) => color.id)).size, 6);
  assert.equal(getColorOption("unknown").id, DEFAULT_COLOR_ID);
  for (const color of COLOR_OPTIONS) {
    assert.ok(contrast(color.foreground, color.background) >= 4.5, color.name);
  }
});

import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_TITLE_LENGTH,
  countCharacters,
  isRestrictedUrl,
  normalizeTitle,
  validateTitle,
} from "../src/title-utils.js";

test("normalizeTitle 清理换行、制表符、控制字符和首尾空白", () => {
  assert.equal(normalizeTitle("  周报\n\t·\u0000 项目看板  "), "周报 · 项目看板");
  assert.equal(normalizeTitle("A\r\nB\u2028C"), "A B C");
  assert.equal(normalizeTitle(null), "");
  assert.equal(normalizeTitle(undefined), "");
  assert.equal(normalizeTitle(123), "123");
});

test("countCharacters 按用户看到的字素计数", () => {
  assert.equal(countCharacters("标签页"), 3);
  assert.equal(countCharacters("A B"), 3);
  assert.equal(countCharacters("👩‍💻"), 1);
  assert.equal(countCharacters("🇨🇳"), 1);
  assert.equal(countCharacters("👍🏽"), 1);
});

test("validateTitle 拒绝空名称和纯空白", () => {
  for (const value of ["", "   ", "\n\t", "\u0000"]) {
    const result = validateTitle(value);
    assert.equal(result.ok, false);
    assert.equal(result.code, "EMPTY_TITLE");
  }
});

test("validateTitle 返回规范化后的名称", () => {
  const result = validateTitle("  发布\n窗口  ");
  assert.deepEqual(result, { ok: true, title: "发布 窗口", count: 5 });
});

test("validateTitle 按字素执行 80 字符上限", () => {
  const exactlyAtLimit = "字".repeat(MAX_TITLE_LENGTH);
  assert.equal(validateTitle(exactlyAtLimit).ok, true);
  assert.equal(validateTitle(`${exactlyAtLimit}多`).code, "TITLE_TOO_LONG");

  const emojis = "👩‍💻".repeat(MAX_TITLE_LENGTH);
  assert.equal(validateTitle(emojis).ok, true);
  assert.equal(validateTitle(`a${emojis}`).code, "TITLE_TOO_LONG");
});

test("普通网页和可选的文件页面允许尝试注入", () => {
  assert.equal(isRestrictedUrl("http://127.0.0.1:8080/project"), false);
  assert.equal(isRestrictedUrl("https://example.com/docs?q=1#top"), false);
  assert.equal(isRestrictedUrl("file:///tmp/notes.html"), false);
  assert.equal(isRestrictedUrl("https://chrome.google.com/other"), false);
  assert.equal(isRestrictedUrl(undefined), false);
});

test("Chrome 内置页、扩展页、扩展商店和受保护协议被标记为受限", () => {
  for (const url of [
    "chrome://extensions/",
    "chrome://newtab/",
    "about:blank",
    "edge://settings/",
    "chrome-extension://abcdefghijklmnop/popup.html",
    "view-source:https://example.com/",
    "data:text/html,<title>x</title>",
    "https://chromewebstore.google.com/detail/abc",
    "https://chrome.google.com/webstore/detail/abc",
    "not a url",
  ]) {
    assert.equal(isRestrictedUrl(url), true, url);
  }
});

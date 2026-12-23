export const MAX_MARK_LENGTH = 24;
export const MARK_KEY_PREFIX = "mark:";
export const DEFAULT_COLOR_ID = "blue";
export const DEFAULT_MARKER_TOP_RATIO = 0.3;

export const COLOR_OPTIONS = [
  { id: "red", name: "红色", label: "红", background: "#B83A32", foreground: "#FFFDF6" },
  { id: "orange", name: "橙色", label: "橙", background: "#B55112", foreground: "#FFFDF6" },
  { id: "yellow", name: "黄色", label: "黄", background: "#F2C94C", foreground: "#2A2412" },
  { id: "green", name: "绿色", label: "绿", background: "#2F7D5B", foreground: "#FFFDF6" },
  { id: "blue", name: "蓝色", label: "蓝", background: "#2F64B5", foreground: "#FFFDF6" },
  { id: "purple", name: "紫色", label: "紫", background: "#7446A3", foreground: "#FFFDF6" },
];

let graphemeSegmenter;
try {
  graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
} catch {
  graphemeSegmenter = null;
}

export function getColorOption(colorId) {
  return (
    COLOR_OPTIONS.find((color) => color.id === colorId) ??
    COLOR_OPTIONS.find((color) => color.id === DEFAULT_COLOR_ID)
  );
}

/** Collapse whitespace so a pasted multi-line mark stays a single short tag. */
export function normalizeMarkText(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function countCharacters(value) {
  const text = String(value ?? "");
  if (graphemeSegmenter) {
    let count = 0;
    for (const _ of graphemeSegmenter.segment(text)) count++;
    return count;
  }
  return Array.from(text).length;
}

export function validateMarkText(value) {
  const text = normalizeMarkText(value);
  const count = countCharacters(text);
  if (!text) {
    return { ok: false, code: "EMPTY_MARK", error: "请输入标记文字。", count: 0 };
  }
  if (count > MAX_MARK_LENGTH) {
    return {
      ok: false,
      code: "MARK_TOO_LONG",
      error: `最多 ${MAX_MARK_LENGTH} 个字符。`,
      count,
    };
  }
  return { ok: true, text, count };
}

/** Marks are scoped by host + port. Paths, queries, and protocol are ignored. */
export function markStorageKey(host) {
  return `${MARK_KEY_PREFIX}${host}`;
}

export function getHost(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if ((url.protocol === "http:" || url.protocol === "https:") && url.host) return url.host;
  } catch {
    // Fall through to null for malformed or extension-owned URLs.
  }
  return null;
}

/** Browser-owned pages and the Chrome Web Store cannot run content scripts. */
export function isMarkableUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (!url.host) return false;
  if (url.hostname === "chromewebstore.google.com") return false;
  if (url.hostname === "chrome.google.com" && url.pathname.startsWith("/webstore")) return false;
  return true;
}

export function normalizeMarkRecord(value) {
  if (!value || typeof value !== "object") return null;
  const validation = validateMarkText(value.text);
  if (!validation.ok) return null;
  const color = COLOR_OPTIONS.some((option) => option.id === value.color)
    ? value.color
    : DEFAULT_COLOR_ID;
  return { text: validation.text, color };
}

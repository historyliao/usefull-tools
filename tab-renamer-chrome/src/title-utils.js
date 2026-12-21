export const MAX_TITLE_LENGTH = 80;

let graphemeSegmenter;
try {
  graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
} catch {
  graphemeSegmenter = null;
}

/** Collapse whitespace so a pasted multi-line title stays on one line. */
export function normalizeTitle(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Count what a person sees as a character, including combined emoji. */
export function countCharacters(value) {
  const text = String(value ?? "");
  if (graphemeSegmenter) {
    let count = 0;
    for (const _ of graphemeSegmenter.segment(text)) count++;
    return count;
  }
  return Array.from(text).length;
}

export function validateTitle(value) {
  const title = normalizeTitle(value);
  const count = countCharacters(title);
  if (!title) {
    return { ok: false, code: "EMPTY_TITLE", error: "请输入标签页名称。", count: 0 };
  }
  if (count > MAX_TITLE_LENGTH) {
    return {
      ok: false,
      code: "TITLE_TOO_LONG",
      error: `名称最多 ${MAX_TITLE_LENGTH} 个字符。`,
      count,
    };
  }
  return { ok: true, title, count };
}

/**
 * activeTab cannot script browser-owned pages, extension pages, or the
 * Chrome Web Store. file: is deliberately not blocked because Chrome lets a
 * user grant file access to the extension on chrome://extensions.
 */
export function isRestrictedUrl(rawUrl) {
  if (!rawUrl) return false;
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return true;
  }
  if (!["http:", "https:", "file:"].includes(url.protocol)) return true;
  if (url.hostname === "chromewebstore.google.com") return true;
  if (url.hostname === "chrome.google.com" && url.pathname.startsWith("/webstore")) return true;
  return false;
}

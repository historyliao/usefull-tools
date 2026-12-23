(() => {
  const LOADED_KEY = "__pageMarkerContentV2__";
  if (globalThis[LOADED_KEY]) return;
  globalThis[LOADED_KEY] = true;

  const MARK_PREFIX = "mark:";
  const TOP_RATIO_KEY = "markerTopRatio";
  const MAX_MARK_LENGTH = 24;
  const DEFAULT_COLOR_ID = "blue";
  const DEFAULT_TOP_RATIO = 0.3;
  const DRAG_THRESHOLD = 4;
  const KEYBOARD_STEP = 0.04;
  const MARK_COLORS = {
    red: { background: "#B83A32", foreground: "#FFFDF6" },
    orange: { background: "#B55112", foreground: "#FFFDF6" },
    yellow: { background: "#F2C94C", foreground: "#2A2412" },
    green: { background: "#2F7D5B", foreground: "#FFFDF6" },
    blue: { background: "#2F64B5", foreground: "#FFFDF6" },
    purple: { background: "#7446A3", foreground: "#FFFDF6" },
  };

  let graphemeSegmenter;
  try {
    graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  } catch {
    graphemeSegmenter = null;
  }

  const storageKey = `${MARK_PREFIX}${location.host}`;
  let currentMark = null;
  let topRatio = DEFAULT_TOP_RATIO;

  let hostEl = null;
  let shadow = null;
  let markerButton = null;
  let markerLabel = null;
  let drag = null;
  let suppressClick = false;
  let suppressClickTimer = 0;

  let faviconLink = null;
  let faviconObserver = null;
  let observedHead = null;
  const originalIconState = new Map();

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function normalizeTopRatio(value) {
    const number = Number(value);
    return Number.isFinite(number) ? clamp(number, 0, 1) : DEFAULT_TOP_RATIO;
  }

  function colorFor(colorId) {
    return MARK_COLORS[colorId] ?? MARK_COLORS[DEFAULT_COLOR_ID];
  }

  function graphemes(text) {
    if (graphemeSegmenter) {
      return Array.from(graphemeSegmenter.segment(text), (entry) => entry.segment);
    }
    return Array.from(text);
  }

  function normalizeMark(value) {
    if (!value || typeof value !== "object" || typeof value.text !== "string") return null;
    const text = value.text
      .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) return null;
    const shortened = graphemes(text).slice(0, MAX_MARK_LENGTH).join("");
    return {
      text: shortened,
      color: Object.prototype.hasOwnProperty.call(MARK_COLORS, value.color)
        ? value.color
        : DEFAULT_COLOR_ID,
    };
  }

  function applyHostPosition() {
    if (!hostEl) return;
    const top = (topRatio * 100).toFixed(2);
    hostEl.style.setProperty("top", `clamp(10px, ${top}vh, calc(100vh - 52px))`, "important");
  }

  function setMarkerVisible(visible) {
    if (!hostEl) return;
    hostEl.style.setProperty("display", visible ? "block" : "none", "important");
  }

  function persistTopRatio() {
    void chrome.storage.local.set({ [TOP_RATIO_KEY]: topRatio }).catch(() => {});
  }

  function openEditor() {
    void chrome.runtime.sendMessage({ type: "open-editor" }).catch(() => {});
  }

  function finishPointer(event, cancelled = false) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const state = drag;
    drag = null;

    try {
      markerButton.releasePointerCapture?.(event.pointerId);
    } catch {
      // Capture may already have been released when the window lost focus.
    }
    markerButton.classList.remove("is-dragging");
    markerButton.removeAttribute("data-dragging");

    if (state.moved && !cancelled) {
      topRatio = clamp(state.latestTop / Math.max(1, window.innerHeight), 0, 1);
      applyHostPosition();
      persistTopRatio();

      // A click event still follows a vertical drag. Swallow that one click so
      // releasing a drag never opens the editor.
      suppressClick = true;
      clearTimeout(suppressClickTimer);
      suppressClickTimer = setTimeout(() => {
        suppressClick = false;
      }, 80);
    } else if (state.moved) {
      applyHostPosition();
    }

    event.stopPropagation();
  }

  function bindMarkerEvents(button) {
    button.addEventListener("pointerdown", (event) => {
      if (drag || !currentMark) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;

      const rect = button.getBoundingClientRect();
      drag = {
        pointerId: event.pointerId,
        startY: event.clientY,
        offsetY: event.clientY - rect.top,
        latestTop: rect.top,
        moved: false,
      };
      try {
        button.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic events and some embedded frames do not support capture.
      }
      event.stopPropagation();
    });

    button.addEventListener("pointermove", (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const delta = event.clientY - drag.startY;
      if (!drag.moved && Math.abs(delta) < DRAG_THRESHOLD) return;

      if (!drag.moved) {
        drag.moved = true;
        button.classList.add("is-dragging");
        button.setAttribute("data-dragging", "true");
      }

      const height = button.getBoundingClientRect().height;
      const nextTop = clamp(
        event.clientY - drag.offsetY,
        10,
        Math.max(10, window.innerHeight - height - 12),
      );
      drag.latestTop = nextTop;
      hostEl.style.setProperty("top", `${nextTop}px`, "important");
      event.preventDefault();
      event.stopPropagation();
    });

    button.addEventListener("pointerup", (event) => finishPointer(event, false));
    button.addEventListener("pointercancel", (event) => finishPointer(event, true));

    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      if (event.detail > 1) return;
      openEditor();
    });

    button.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      if (!currentMark) return;
      event.preventDefault();
      event.stopPropagation();
      topRatio = clamp(
        topRatio + (event.key === "ArrowDown" ? KEYBOARD_STEP : -KEYBOARD_STEP),
        0,
        1,
      );
      applyHostPosition();
      persistTopRatio();
    });
  }

  function ensureHost() {
    if (hostEl) return;

    hostEl = document.createElement("page-marker-root");
    hostEl.setAttribute("data-page-marker-root", "");
    hostEl.style.setProperty("all", "initial", "important");
    hostEl.style.setProperty("position", "fixed", "important");
    hostEl.style.setProperty("right", "0", "important");
    hostEl.style.setProperty("z-index", "2147483647", "important");
    hostEl.style.setProperty("display", "none", "important");
    hostEl.style.setProperty("pointer-events", "none", "important");
    hostEl.style.setProperty("direction", "ltr", "important");
    hostEl.style.setProperty("color-scheme", "light", "important");
    hostEl.style.setProperty("top", "30vh", "important");

    shadow = hostEl.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial;
      }

      .marker {
        --pm-bg: #2F64B5;
        --pm-fg: #FFFDF6;
        all: unset;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 40px;
        max-width: min(260px, 68vw);
        padding: 0 13px 0 12px;
        border-radius: 13px 0 0 13px;
        background: var(--pm-bg);
        color: var(--pm-fg);
        box-shadow:
          -5px 7px 20px rgba(14, 25, 20, 0.24),
          inset 0 0 0 1px rgba(255, 255, 255, 0.16);
        font-family:
          ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
          "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
        font-size: 14px;
        font-weight: 700;
        letter-spacing: 0.01em;
        line-height: 1;
        cursor: grab;
        pointer-events: auto;
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
        transition:
          transform 140ms ease,
          box-shadow 140ms ease;
      }

      .marker:hover {
        transform: translateX(-3px);
        box-shadow:
          -7px 9px 24px rgba(14, 25, 20, 0.28),
          inset 0 0 0 1px rgba(255, 255, 255, 0.2);
      }

      .marker:active,
      .marker.is-dragging {
        cursor: grabbing;
      }

      .marker.is-dragging {
        transform: translateX(-1px);
        transition: none;
      }

      .marker:focus-visible {
        outline: 3px solid var(--pm-fg);
        outline-offset: 3px;
      }

      .marker[data-color="red"] {
        --pm-bg: #B83A32;
        --pm-fg: #FFFDF6;
      }
      .marker[data-color="orange"] {
        --pm-bg: #B55112;
        --pm-fg: #FFFDF6;
      }
      .marker[data-color="yellow"] {
        --pm-bg: #F2C94C;
        --pm-fg: #2A2412;
      }
      .marker[data-color="green"] {
        --pm-bg: #2F7D5B;
        --pm-fg: #FFFDF6;
      }
      .marker[data-color="blue"] {
        --pm-bg: #2F64B5;
        --pm-fg: #FFFDF6;
      }
      .marker[data-color="purple"] {
        --pm-bg: #7446A3;
        --pm-fg: #FFFDF6;
      }

      .icon {
        display: block;
        flex: none;
        width: 15px;
        height: 15px;
      }

      .label {
        display: block;
        min-width: 0;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }

      @media (prefers-reduced-motion: reduce) {
        .marker {
          transition: none;
        }
      }

      @media print {
        .marker {
          display: none !important;
        }
      }
    `;

    markerButton = document.createElement("button");
    markerButton.className = "marker";
    markerButton.type = "button";
    markerButton.dataset.color = DEFAULT_COLOR_ID;

    const iconNamespace = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(iconNamespace, "svg");
    icon.setAttribute("class", "icon");
    icon.setAttribute("viewBox", "0 0 16 16");
    icon.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(iconNamespace, "path");
    path.setAttribute("fill", "currentColor");
    path.setAttribute(
      "d",
      "M4.2 1.5h7.6c1 0 1.8.8 1.8 1.8v10.8c0 .8-.9 1.2-1.5.7L8 11.6l-4.1 3.2c-.6.5-1.5.1-1.5-.7V3.3c0-1 .8-1.8 1.8-1.8Z",
    );
    icon.append(path);

    markerLabel = document.createElement("span");
    markerLabel.className = "label";
    markerButton.append(icon, markerLabel);
    bindMarkerEvents(markerButton);

    shadow.append(style, markerButton);
    document.documentElement.appendChild(hostEl);
  }

  function xmlEscape(value) {
    return value
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&apos;");
  }

  function buildFaviconDataUrl(text, colorId) {
    const color = colorFor(colorId);
    const glyph = graphemes(text)[0] ?? "•";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="15" fill="${color.background}"/><text x="32" y="34" text-anchor="middle" dominant-baseline="central" fill="${color.foreground}" font-family="PingFang SC,Microsoft YaHei,Segoe UI,sans-serif" font-size="34" font-weight="800">${xmlEscape(glyph)}</text></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  function hasIconToken(rel) {
    return String(rel ?? "")
      .toLowerCase()
      .split(/\s+/)
      .includes("icon");
  }

  function disableOriginalIcons() {
    if (!document.head) return;
    for (const link of document.head.querySelectorAll("link[rel]")) {
      if (link === faviconLink) continue;
      const rel = link.getAttribute("rel") ?? "";
      if (!hasIconToken(rel)) continue;

      let state = originalIconState.get(link);
      if (!state) {
        state = { originalRel: rel, disabledRel: null };
        originalIconState.set(link, state);
      }
      const remaining = rel
        .split(/\s+/)
        .filter((token) => token && token.toLowerCase() !== "icon");
      state.disabledRel = remaining.length ? remaining.join(" ") : null;
      if (remaining.length) link.setAttribute("rel", remaining.join(" "));
      else link.removeAttribute("rel");
    }
  }

  function enforceFavicon() {
    if (!currentMark || !faviconLink || !document.head) return;

    if (document.head !== observedHead) {
      observedHead = document.head;
      faviconObserver?.observe(document.head, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["rel"],
      });
    }

    disableOriginalIcons();
    if (faviconLink.getAttribute("rel") !== "icon") faviconLink.setAttribute("rel", "icon");
    if (faviconLink.parentNode !== document.head || document.head.lastElementChild !== faviconLink) {
      document.head.appendChild(faviconLink);
    }
  }

  function installFavicon(mark) {
    if (!document.head) return;

    if (!faviconLink) {
      faviconLink = document.createElement("link");
      faviconLink.setAttribute("data-page-marker-favicon", "true");
      faviconLink.setAttribute("type", "image/svg+xml");
    }
    const href = buildFaviconDataUrl(mark.text, mark.color);
    if (faviconLink.getAttribute("rel") !== "icon") faviconLink.setAttribute("rel", "icon");
    if (faviconLink.getAttribute("href") !== href) faviconLink.setAttribute("href", href);

    disableOriginalIcons();
    if (faviconLink.parentNode !== document.head || document.head.lastElementChild !== faviconLink) {
      document.head.appendChild(faviconLink);
    }

    if (!faviconObserver) {
      faviconObserver = new MutationObserver(() => {
        if (currentMark) enforceFavicon();
      });
      observedHead = document.head;
      faviconObserver.observe(document.head, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["rel"],
      });
      faviconObserver.observe(document.documentElement, { childList: true });
    }
  }

  function restoreFavicon() {
    faviconObserver?.disconnect();
    faviconObserver = null;
    observedHead = null;
    faviconLink?.remove();

    for (const [link, state] of originalIconState) {
      if (!link.isConnected) continue;
      const currentRel = link.getAttribute("rel");
      if (hasIconToken(currentRel ?? "")) continue;
      if (currentRel === state.disabledRel) link.setAttribute("rel", state.originalRel);
    }
    originalIconState.clear();
  }

  function applyMark(rawMark) {
    const mark = normalizeMark(rawMark);
    currentMark = mark;

    if (!mark) {
      setMarkerVisible(false);
      restoreFavicon();
      return;
    }

    ensureHost();
    markerLabel.textContent = mark.text;
    markerButton.dataset.color = mark.color;
    markerButton.setAttribute(
      "aria-label",
      `页面标记：${mark.text}。点击编辑；拖动或按上下方向键调整位置。`,
    );
    markerButton.title = `${mark.text}\n点击编辑 · 拖动调整位置`;
    setMarkerVisible(true);
    applyHostPosition();
    installFavicon(mark);
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "page-marker-ping") {
      sendResponse({ ok: true, host: location.host, marked: Boolean(currentMark) });
    }
    return false;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (Object.prototype.hasOwnProperty.call(changes, TOP_RATIO_KEY) && !drag) {
      topRatio = normalizeTopRatio(changes[TOP_RATIO_KEY].newValue);
      applyHostPosition();
    }
    if (Object.prototype.hasOwnProperty.call(changes, storageKey)) {
      applyMark(changes[storageKey].newValue ?? null);
    }
  });

  void (async () => {
    try {
      const stored = await chrome.storage.local.get([storageKey, TOP_RATIO_KEY]);
      topRatio = normalizeTopRatio(stored[TOP_RATIO_KEY]);
      applyMark(stored[storageKey] ?? null);
    } catch (error) {
      console.warn("[页面标记] 读取标记失败：", error);
    }
  })();
})();

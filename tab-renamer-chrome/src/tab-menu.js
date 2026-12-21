export const TAB_MENU_ID = "rename-clicked-tab";
export const TAB_MENU_TITLE = "重命名此标签页…";
export const TAB_MENU_CONTEXTS = ["tab"];

// Chrome can dispatch one click for every selected tab in a multi-tab
// selection. A short burst guard keeps that single menu action from trying to
// open several popups; a normal second right-click is far apart in time.
const MENU_OPEN_DEBOUNCE_MS = 400;

/**
 * Build the tab-strip context-menu click handler.
 *
 * The popup always looks at the active tab, so a background tab is switched
 * to first, then the existing popup is opened. The dependency injection keeps
 * the ordering testable without regressing the real Chrome wiring.
 */
export function createTabMenuClickHandler({
  tabs,
  windows,
  action,
  now = Date.now,
  onError = () => {},
}) {
  let opening = false;
  let lastHandledAt = -Infinity;

  return (info, tab) => {
    if (!info || info.menuItemId !== TAB_MENU_ID) return;
    if (!tab || !Number.isInteger(tab.id) || !Number.isInteger(tab.windowId)) return;

    const timestamp = now();
    if (opening || timestamp - lastHandledAt < MENU_OPEN_DEBOUNCE_MS) return;
    lastHandledAt = timestamp;
    opening = true;

    void (async () => {
      try {
        await windows.update(tab.windowId, { focused: true });
        await tabs.update(tab.id, { active: true });
        await action.openPopup();
      } catch (error) {
        onError(error);
      } finally {
        opening = false;
      }
    })();
  };
}

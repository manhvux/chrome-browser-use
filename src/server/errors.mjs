/** Error with a stable code: the code goes to the log, the message goes to the AI. */
export class ToolError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}

// Playwright's "Call log" line says why an action could not be performed.
const actionHints = [
  [/intercepts pointer events/, "OBSTRUCTED", "Another layer covers the element (popup, overlay, cookie banner...). Close the overlay (browser_press Escape or click its close button), scroll to the element, or check browser_screenshot."],
  [/element is not visible|element is hidden/, "NOT_VISIBLE", "The element is hidden. You may need to open the menu/tab that contains it, scroll to it, or wait for the page to finish loading (browser_wait)."],
  [/element is not enabled|element is disabled/, "DISABLED", "The element is disabled. Check required fields or other conditions on the page."],
  [/element is not editable|Element is not an <input>|is not an <input>, <textarea>/, "NOT_EDITABLE", "The element does not accept input. Pick the right input (textbox/combobox) in the snapshot."],
  [/Element is not a <select> element/, "NOT_SELECT", "The element is not a <select>. For a custom dropdown, click it to open, then click the option."],
  [/element is not stable/, "NOT_STABLE", "The element is moving. Wait a moment (browser_wait) and try again."],
  [/element is outside of the viewport/, "OUTSIDE_VIEWPORT", "The element is outside the visible area. Scroll to it (browser_scroll with ref) and try again."],
];

const firstLine = (text) => String(text ?? "").split("\n")[0].trim();

/** Turns any error into a short { code, message } with a next step for the AI. */
export function describeError(error, signal) {
  if (signal?.aborted) return { code: "CANCELLED", message: "The action was cancelled." };
  if (error instanceof ToolError) return { code: error.code, message: error.message };
  const text = String(error?.message ?? error);

  if (/strict mode violation/.test(text)) {
    const count = text.match(/resolved to (\d+) elements/)?.[1];
    return {
      code: "AMBIGUOUS_SELECTOR",
      message: `Selector matches ${count ?? "several"} elements. Use a ref from browser_find/browser_snapshot, or a more specific selector.`,
    };
  }
  if (/Target page, context or browser has been closed|Target closed|has been closed|Browser has been disconnected/.test(text)) {
    return { code: "TARGET_CLOSED", message: "The tab or Chrome closed during the action. Call browser_tabs or browser_open to reconnect." };
  }
  if (/Execution context was destroyed|Frame was detached|frame got detached|navigating and changing the content/i.test(text)) {
    return { code: "PAGE_CHANGED", message: "The page navigated or reloaded during the action. Take a new browser_snapshot and try again." };
  }
  const net = text.match(/net::ERR_[A-Z_]+/)?.[0];
  if (net) return { code: "NAVIGATION_FAILED", message: `Could not load the page (${net}). Check the URL or the network connection.` };
  if (/Cannot navigate to invalid URL|invalid URL/i.test(text)) {
    return { code: "INVALID_URL", message: "Invalid URL. Pass a full URL, for example https://example.com." };
  }
  if (error?.name === "TimeoutError" || /Timeout \d+ms exceeded/.test(text)) {
    const hint = actionHints.find(([pattern]) => pattern.test(text));
    const what = firstLine(text).replace(/\s*\.$/, "");
    return hint
      ? { code: hint[1], message: `${what}. ${hint[2]}` }
      : { code: "TIMEOUT", message: `${what}. The page is slow to respond or the element has not appeared yet; try browser_wait or take a new snapshot.` };
  }
  const hint = actionHints.find(([pattern]) => pattern.test(text));
  if (hint) return { code: hint[1], message: `${firstLine(text)}. ${hint[2]}` };
  if (/\bEACCES\b|\bEPERM\b/.test(text)) return { code: "ACCESS_DENIED", message: firstLine(text) };
  return { code: "TOOL_ERROR", message: text.length > 1500 ? `${text.slice(0, 1500)}…` : text };
}

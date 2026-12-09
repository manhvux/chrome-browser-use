// Service worker: receives commands from the native host (io.github.manhvux.chrome_browser_use) and controls the tabs
// in the "AI" tab group of this Chrome profile.
//
// By default every action goes through the content script (isolated world, invisible to the page). chrome.debugger is
// attached only when needed: real (trusted) mouse/keyboard input, file chooser, drag and drop, dialogs, console log,
// full-page screenshots, JavaScript on pages that block eval. Attaching the debugger makes Chrome show the
// "is debugging this browser" bar; the extension detaches after 20 seconds idle.

const HOST = "io.github.manhvux.chrome_browser_use";
const VERSION = chrome.runtime.getManifest().version;
const GROUP_TITLE = "AI";
const GROUP_COLOR = "purple";

let port = null;
let retryDelay = 1_000;
let lastError = null;

const fail = (code, message) => Object.assign(new Error(message), { code });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ───────────── Profile name ─────────────

async function profileIdentity() {
  const stored = await chrome.storage.local.get(["profileName", "profileId"]);
  let profileId = stored.profileId;
  if (!profileId) {
    profileId = `chrome-${crypto.randomUUID().slice(0, 8)}`;
    await chrome.storage.local.set({ profileId });
  }
  let email = "";
  try {
    email = (await chrome.identity.getProfileUserInfo({ accountStatus: "ANY" })).email || "";
  } catch { /* not signed in to Chrome */ }
  const name = (stored.profileName || "").trim() || email || profileId;
  return { name, email, profileId };
}

// ───────────── Native host connection ─────────────

let connecting = false;
async function connect() {
  if (port || connecting) return;
  connecting = true;
  try {
    const identity = await profileIdentity();
    port = chrome.runtime.connectNative(HOST);
    port.onMessage.addListener(onHostMessage);
    port.onDisconnect.addListener(() => {
      lastError = chrome.runtime.lastError?.message ?? "native host exited";
      port = null;
      setTimeout(connect, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 60_000);
    });
    port.postMessage({ type: "hello", version: VERSION, ...identity });
    lastError = null;
  } catch (error) {
    lastError = String(error?.message ?? error);
    port = null;
    setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 60_000);
  } finally {
    connecting = false;
  }
}

chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
chrome.alarms.create("keepalive", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(() => {
  if (!port) retryDelay = 1_000;
  connect();
});
chrome.storage.onChanged.addListener((changes) => {
  if (changes.profileName && port) profileIdentity().then((identity) => port?.postMessage({ type: "hello", version: VERSION, ...identity }));
});
connect();

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message?.type === "status") {
    profileIdentity().then((identity) => reply({ connected: Boolean(port), lastError, ...identity }));
    return true;
  }
  if (message?.type === "reconnect") {
    port?.disconnect();
    port = null;
    retryDelay = 1_000;
    connect().then(() => reply({ ok: true }));
    return true;
  }
  return false;
});

async function onHostMessage(message) {
  if (!message || message.type !== "request") return;
  // Keep-alive reply: once the MCP server is connected, skip the backoff.
  retryDelay = 1_000;
  const { id, method, params } = message;
  try {
    const handler = handlers[method];
    if (!handler) throw fail("UNKNOWN_METHOD", `The extension has no command ${method} (extension older than the MCP server? Reload the extension).`);
    const result = await handler(params ?? {});
    port?.postMessage({ type: "response", id, result });
  } catch (error) {
    port?.postMessage({ type: "response", id, error: { code: error.code ?? "EXTENSION_ERROR", message: String(error?.message ?? error) } });
  }
}

// ───────────── AI tab group and AI window ─────────────
//
// So the AI never takes control away from the user, AI tabs live by default in a SEPARATE WINDOW opened without
// focus (windowMode "separate"). The AI switches tabs and takes screenshots in that window without touching the window
// the user is working in. Tabs the user hands to the AI (browser_select_tab) stay in the user's window, in an "AI" group there.
// Every purple group named "AI" is an AI group.

const aiTabIds = new Set();
// Tabs in popup windows (sized window.open, OAuth sign-in, checkout) cannot be grouped but are still AI tabs.
const aiPopupTabs = new Set();
chrome.storage.session.get("aiPopupTabs").then(({ aiPopupTabs: saved = [] }) => saved.forEach((id) => aiPopupTabs.add(id)));
const savePopups = () => chrome.storage.session.set({ aiPopupTabs: [...aiPopupTabs] });

async function aiGroupIds() {
  return new Set((await chrome.tabGroups.query({ title: GROUP_TITLE, color: GROUP_COLOR })).map((group) => group.id));
}

/** Kept for compatibility: the id of any AI group (null if none). */
async function groupId() {
  const [first] = await aiGroupIds();
  return first ?? null;
}

let refreshGeneration = 0;
async function refreshAiTabs() {
  // A later computation can finish before an earlier one: only the newest result is stored.
  const generation = ++refreshGeneration;
  const fresh = new Set();
  for (const id of await aiGroupIds()) for (const tab of await chrome.tabs.query({ groupId: id })) fresh.add(tab.id);
  if (generation !== refreshGeneration) return;
  const left = [...aiTabIds].filter((id) => !fresh.has(id) && !aiPopupTabs.has(id));
  aiTabIds.clear();
  for (const id of fresh) aiTabIds.add(id);
  for (const id of aiPopupTabs) aiTabIds.add(id);
  for (const id of left) releaseTab(id);
}
refreshAiTabs();
chrome.tabs.onUpdated.addListener((_tabId, change) => {
  if ("groupId" in change) refreshAiTabs();
});
// New groups get the "AI" title after creation: recompute when a group's title or color changes.
chrome.tabGroups.onUpdated.addListener(() => refreshAiTabs());
chrome.tabs.onRemoved.addListener((tabId) => {
  aiTabIds.delete(tabId);
  if (aiPopupTabs.delete(tabId)) savePopups();
  network.delete(tabId);
  consoleLog.delete(tabId);
  dialogLog.delete(tabId);
});

/** A tab left the AI group (the user dragged it out): drop everything the AI attached to it. */
function releaseTab(tabId) {
  armed.get(tabId)?.();
  recording.get(tabId)?.();
  recording.delete(tabId);
  sticky.delete(tabId);
  if (attached.has(tabId)) {
    clearTimeout(attached.get(tabId));
    attached.delete(tabId);
    attaching.delete(tabId);
    chrome.debugger.detach({ tabId }).catch(() => {});
  }
}

async function addToGroup(tabId) {
  const tab = await chrome.tabs.get(tabId);
  aiTabIds.add(tabId);
  const groups = await aiGroupIds();
  if (groups.has(tab.groupId)) return tab.groupId;
  const [existing] = await chrome.tabGroups.query({ title: GROUP_TITLE, color: GROUP_COLOR, windowId: tab.windowId });
  if (existing) {
    await chrome.tabs.group({ groupId: existing.id, tabIds: [tabId] });
    return existing.id;
  }
  const created = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId: tab.windowId } });
  await chrome.tabGroups.update(created, { title: GROUP_TITLE, color: GROUP_COLOR, collapsed: false });
  return created;
}

async function inGroup(tabId) {
  if (aiPopupTabs.has(tabId)) return true;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return Boolean(tab && (await aiGroupIds()).has(tab.groupId));
}

/**
 * The AI's own window. Its id is kept in storage.session, which is lost when the extension reloads or Chrome restarts
 * (session restore): then a normal window whose tabs are all in the AI group is adopted again.
 */
async function aiWindow() {
  const { aiWindowId } = await chrome.storage.session.get("aiWindowId");
  if (aiWindowId !== undefined) {
    const window = await chrome.windows.get(aiWindowId).catch(() => null);
    if (window && window.type === "normal") return window;
  }
  const groups = await aiGroupIds();
  for (const window of await chrome.windows.getAll({ populate: true, windowTypes: ["normal"] })) {
    if (window.tabs.length && window.tabs.every((tab) => groups.has(tab.groupId))) {
      await chrome.storage.session.set({ aiWindowId: window.id });
      return window;
    }
  }
  return null;
}

async function windowMode() {
  const { windowMode: mode } = await chrome.storage.local.get("windowMode");
  return mode === "shared" ? "shared" : "separate";
}

/** Let the AI open web pages only: block file://, chrome://, javascript:... (a page could trick the AI into opening local files). */
const ALLOWED_URL = /^(https?:\/\/|about:blank$)/i;
function checkUrl(url) {
  if (!ALLOWED_URL.test(String(url))) {
    throw fail("URL_NOT_ALLOWED", `Not opening ${JSON.stringify(String(url).slice(0, 200))}: the AI may only open http/https pages. Ask the user to open it if it is really needed.`);
  }
}

let opening = Promise.resolve();
/**
 * Open a tab for the AI without disturbing the user: in the AI window (created unfocused, same size as the user's
 * window) or, in "shared" mode, as a background tab in the window the user is using. show: true brings it into view.
 * The tab is created at about:blank and grouped before it navigates, so the network log includes the first request.
 * Opens run one at a time so two concurrent commands do not create two AI windows.
 */
function openAiTab(url, options) {
  checkUrl(url);
  const run = opening.then(() => openAiTabNow(url, options));
  opening = run.catch(() => {});
  return run;
}

async function openAiTabNow(url, { show = false } = {}) {
  const userWindow = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
  let tab;
  if ((await windowMode()) === "shared" && userWindow) {
    tab = await chrome.tabs.create({ windowId: userWindow.id, url: "about:blank", active: show });
  } else {
    const window = await aiWindow();
    if (window) {
      tab = await chrome.tabs.create({ windowId: window.id, url: "about:blank", active: true });
    } else {
      const size = userWindow?.state === "normal" ? { width: userWindow.width, height: userWindow.height, left: userWindow.left, top: userWindow.top } : {};
      const created = await chrome.windows.create({ url: "about:blank", focused: false, type: "normal", ...size })
        .catch(() => chrome.windows.create({ url: "about:blank", focused: false, type: "normal" }));
      await chrome.storage.session.set({ aiWindowId: created.id });
      tab = created.tabs[0];
    }
    if (show) await chrome.windows.update(tab.windowId, { focused: true, state: "normal" });
  }
  await addToGroup(tab.id);
  if (url !== "about:blank") tab = await chrome.tabs.update(tab.id, { url });
  return tab;
}

/** Make the AI tab the active tab in its window, but only if that window is not the one the user is looking at. */
async function surfaceQuietly(tab) {
  if (tab.active) return true;
  const focused = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
  const ai = await aiWindow();
  if (ai?.id === tab.windowId && focused?.id !== tab.windowId) {
    await chrome.tabs.update(tab.id, { active: true });
    return true;
  }
  return false;
}

async function requireAiTab(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) throw fail("TARGET_CLOSED", `Tab t${tabId} is closed. Call browser_tabs or browser_open.`);
  if (!(await inGroup(tabId))) throw fail("NOT_AI_TAB", `Tab t${tabId} is not in the "${GROUP_TITLE}" group (did the user drag it out?). Use browser_select_tab {tabId: "t${tabId}"} to put it back in the group.`);
  return tab;
}

// New tabs opened by pages in the AI group (target=_blank, window.open) also belong to the AI. Chrome brings popups that
// open as their own window to the front: if the user was using another Chrome window, give focus back to it.
const opened = [];
let userFocus = { windowId: null, time: 0 };
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    userFocus = { windowId: null, time: Date.now() };
    return;
  }
  const ai = await aiWindow();
  const window = await chrome.windows.get(windowId, { populate: true }).catch(() => null);
  const isAiPopup = window?.type === "popup" && window.tabs?.some((tab) => aiPopupTabs.has(tab.id) || aiTabIds.has(tab.openerTabId));
  if (window && windowId !== ai?.id && !isAiPopup) userFocus = { windowId, time: Date.now() };
});
chrome.tabs.onCreated.addListener(async (tab) => {
  if (tab.openerTabId === undefined || !(await inGroup(tab.openerTabId))) return;
  const focusBefore = userFocus;
  opened.push({ id: tab.id, opener: tab.openerTabId, time: Date.now() });
  if (opened.length > 50) opened.shift();
  const window = await chrome.windows.get(tab.windowId).catch(() => null);
  if (window && window.type !== "normal") {
    aiPopupTabs.add(tab.id);
    aiTabIds.add(tab.id);
    savePopups();
    if (focusBefore.windowId !== null) await chrome.windows.update(focusBefore.windowId, { focused: true }).catch(() => {});
    return;
  }
  await addToGroup(tab.id).catch(() => {});
});

function describeTab(tab, groups) {
  return {
    id: tab.id, title: tab.title ?? "", url: tab.url ?? tab.pendingUrl ?? "", active: tab.active, windowId: tab.windowId, status: tab.status,
    ai: groups.has(tab.groupId) || aiPopupTabs.has(tab.id), popup: aiPopupTabs.has(tab.id),
  };
}

async function waitForLoad(tabId, { waitUntil = "load", timeout = 30_000 } = {}) {
  const started = Date.now();
  // Give the browser time to switch to "loading" if the last action triggered a navigation.
  await sleep(150);
  while (Date.now() - started < timeout) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return { closed: true };
    if (tab.status === "complete") return { url: tab.url, title: tab.title };
    if (waitUntil === "domcontentloaded" || waitUntil === "commit") {
      const [result] = await chrome.scripting.executeScript({ target: { tabId }, func: () => document.readyState }).catch(() => [{}]);
      if (result?.result === "interactive" || result?.result === "complete") return { url: tab.url, title: tab.title };
    }
    await sleep(200);
  }
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return { url: tab?.url, title: tab?.title, timedOut: true };
}

// ───────────── chrome.debugger ─────────────

const attached = new Map();
const sticky = new Map();
const debuggerListeners = new Map();
const attaching = new Map();
const IDLE_DETACH_MS = 30_000;

chrome.debugger.onDetach.addListener(({ tabId }) => {
  clearTimeout(attached.get(tabId));
  attached.delete(tabId);
  attaching.delete(tabId);
  sticky.delete(tabId);
  recording.get(tabId)?.();
  recording.delete(tabId);
  armed.get(tabId)?.();
  debuggerListeners.delete(tabId);
});

chrome.debugger.onEvent.addListener(({ tabId }, method, params) => {
  for (const listener of debuggerListeners.get(tabId) ?? []) listener(method, params);
});

function onDebuggerEvent(tabId, listener) {
  if (!debuggerListeners.has(tabId)) debuggerListeners.set(tabId, new Set());
  debuggerListeners.get(tabId).add(listener);
  return () => debuggerListeners.get(tabId)?.delete(listener);
}

function scheduleDetach(tabId) {
  clearTimeout(attached.get(tabId));
  if (sticky.get(tabId)?.size) {
    attached.set(tabId, null);
    return;
  }
  // Detach the debugger after 30 seconds idle so the "is debugging this browser" bar goes away.
  attached.set(tabId, setTimeout(() => {
    attached.delete(tabId);
    chrome.debugger.detach({ tabId }).catch(() => {});
  }, IDLE_DETACH_MS));
}

async function attach(tabId) {
  if (attached.has(tabId)) return;
  // Concurrent commands (several conversations sharing one profile) attach only once.
  if (!attaching.has(tabId)) {
    attaching.set(tabId, (async () => {
      try {
        await chrome.debugger.attach({ tabId }, "1.3");
      } catch (error) {
        const text = String(error?.message ?? error);
        if (/Another debugger is already attached/.test(text)) throw fail("DEBUGGER_BUSY", "DevTools or another extension is already debugging this tab. Close the tab's DevTools and try again.");
        if (/Cannot access|Cannot attach/.test(text)) throw fail("RESTRICTED_PAGE", "Chrome does not allow attaching the debugger to this page.");
        throw error;
      }
      attached.set(tabId, null);
      // alert/confirm/prompt dialogs: the Page domain must be enabled before a dialog appears for it to be handled.
      onDebuggerEvent(tabId, (method, params) => {
        if (method === "Page.javascriptDialogOpening") handleDialog(tabId, params);
      });
      // Pages in the AI window (unfocused, possibly covered) still behave as if in use: Chrome paints the page,
      // runs requestAnimationFrame/IntersectionObserver, and document.hasFocus() is true.
      await chrome.debugger.sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
      await chrome.debugger.sendCommand({ tabId }, "Page.enable").catch(() => {});
    })().finally(() => attaching.delete(tabId)));
  }
  await attaching.get(tabId);
}

async function cdp(tabId, method, params = {}) {
  await attach(tabId);
  scheduleDetach(tabId);
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

function hold(tabId, reason) {
  if (!sticky.has(tabId)) sticky.set(tabId, new Set());
  sticky.get(tabId).add(reason);
  if (attached.has(tabId)) scheduleDetach(tabId);
}

function release(tabId, reason) {
  sticky.get(tabId)?.delete(reason);
  if (attached.has(tabId)) scheduleDetach(tabId);
}

// ───────────── alert/confirm/prompt dialogs ─────────────
// While the debugger is attached (the default while the AI works), dialogs are handled automatically: as set by
// browser_dialog if set, otherwise dismissed (alerts are closed) and reported in the result. Without the debugger, dialogs block the page.

const dialogPolicy = new Map();
const dialogLog = new Map();
let dialogSeq = 0;

function recordDialog(tabId, entry) {
  const list = dialogLog.get(tabId) ?? [];
  list.push({ ...entry, seq: ++dialogSeq, time: Date.now() });
  dialogLog.set(tabId, list.slice(-20));
}

const dialogsSince = (tabId, seq) => (dialogLog.get(tabId) ?? []).filter((entry) => entry.seq > seq);

async function handleDialog(tabId, params) {
  const policy = dialogPolicy.get(tabId) ?? { accept: false, auto: true };
  dialogPolicy.delete(tabId);
  armed.get(tabId)?.();
  await chrome.debugger.sendCommand({ tabId }, "Page.handleJavaScriptDialog", {
    accept: policy.accept, ...(policy.promptText !== undefined ? { promptText: policy.promptText } : {}),
  }).catch(() => {});
  recordDialog(tabId, { type: params.type, message: params.message, action: policy.accept ? "accepted" : "dismissed", auto: Boolean(policy.auto) });
}

// browser_dialog sets how to handle the next dialog (within 60 seconds) and keeps the debugger attached until then.
const armed = new Map();

async function armDialog(tabId, policy) {
  armed.get(tabId)?.();
  dialogPolicy.set(tabId, policy);
  hold(tabId, "dialog");
  const timer = setTimeout(disarm, 60_000);
  function disarm() {
    clearTimeout(timer);
    armed.delete(tabId);
    dialogPolicy.delete(tabId);
    release(tabId, "dialog");
  }
  armed.set(tabId, disarm);
  await attach(tabId);
  scheduleDetach(tabId);
}

// ───────────── Running commands in the page ─────────────

function translateScriptError(error) {
  const text = String(error?.message ?? error);
  if (/Cannot access|cannot be scripted|chrome:\/\/|extensions gallery|Missing host permission|The extensions gallery/i.test(text)) {
    return fail("RESTRICTED_PAGE", "Chrome does not let extensions read or control this page (chrome:// pages, Chrome Web Store, error pages...). Navigate to a regular web page.");
  }
  if (/Frame with ID \d+ was removed|No frame with id|No tab with id|The tab was closed/i.test(text)) {
    return fail("PAGE_CHANGED", "The page (or iframe) navigated or the tab closed during the action. Take a new browser_snapshot and try again.");
  }
  return error;
}

// Each service worker start uses a new variable name in the page: after the extension reloads, the old content script
// (still in the page's isolated world) is no longer called; old refs expire because the document id changes too.
const AGENT_KEY = `__aiAgent_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

async function inject(target) {
  await chrome.scripting.executeScript({ target, func: (key) => { globalThis.__aiAgentKey = key; }, args: [AGENT_KEY] });
  await chrome.scripting.executeScript({ target, files: ["content.js"] });
}

async function callAgent(target, method, args, doc) {
  const run = () => chrome.scripting.executeScript({
    target,
    func: (key, name, list, expectDoc) => (globalThis[key] ? globalThis[key].call(name, list, expectDoc) : { missing: true }),
    args: [AGENT_KEY, method, args, doc],
  });
  let results = await run();
  if (results.some((entry) => entry.result?.missing)) {
    await inject(target);
    results = await run();
  }
  return results;
}

/** Call a content script action in frame frameId of the tab. */
async function content(tabId, method, args = [], { timeout = 30_000, doc = null, frameId = 0 } = {}) {
  const seqBefore = dialogSeq;
  let timer;
  const result = await Promise.race([
    callAgent({ tabId, frameIds: [frameId] }, method, args, doc).then(([entry]) => entry?.result),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(fail("PAGE_BLOCKED", `The page did not respond within ${Math.round(timeout / 1000)} seconds. It may be showing an alert/confirm/prompt dialog the MCP server cannot handle (no-DevTools mode): ask the user to close the dialog in Chrome.`)), timeout);
    }),
  ]).catch((error) => {
    throw translateScriptError(error);
  }).finally(() => clearTimeout(timer));
  if (!result) throw fail("PAGE_CHANGED", "The page navigated during the action. Take a new browser_snapshot and try again.");
  if (!result.ok) throw fail(result.code, result.message);
  const dialogs = dialogsSince(tabId, seqBefore);
  if (dialogs.length) return { __dialog: dialogs.at(-1), value: result.value };
  return result.value;
}

/** Snapshot of the page and every iframe (cross-origin included). Each iframe node carries its real frameId so subtrees are joined correctly. */
async function snapshotFrames(tabId) {
  const all = { tabId, allFrames: true };
  const rethrow = (error) => {
    throw translateScriptError(error);
  };
  // 1. Make sure the content script is in every frame (so child frames can receive the token). 2. Each parent frame sends a token into each iframe.
  // 3. Capture the tree of every frame; child frames report the token they received so they join the right iframe node.
  const probes = await callAgent(all, "probeFrames", [], null).catch(rethrow);
  if (probes.some((entry) => entry.result?.value > 0)) await sleep(60);
  const results = await callAgent(all, "snapshot", [], null).catch(rethrow);
  const frames = await chrome.webNavigation.getAllFrames({ tabId }).catch(() => []);
  const byId = new Map((frames ?? []).map((frame) => [frame.frameId, frame]));
  const top = results.find((entry) => entry.frameId === 0)?.result;
  if (!top) throw fail("PAGE_CHANGED", "The page navigated while the snapshot was being taken.");
  if (!top.ok) throw fail(top.code, top.message);
  return {
    ...top.value,
    children: results
      .filter((entry) => entry.frameId !== 0 && entry.result?.ok)
      .map((entry) => ({ frameId: entry.frameId, parentFrameId: byId.get(entry.frameId)?.parentFrameId ?? 0, url: byId.get(entry.frameId)?.url ?? entry.result.value.url, ...entry.result.value })),
  };
}

// ───────────── Real mouse/keyboard input via DevTools ─────────────

const MOD = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
const isMac = navigator.userAgentData?.platform === "macOS" || /Mac/.test(navigator.platform);
function modifierMask(list = []) {
  return list.reduce((mask, name) => mask | (MOD[name === "ControlOrMeta" ? (isMac ? "Meta" : "Control") : name] ?? 0), 0);
}

const lastMouse = new Map();
async function trustedMove(tabId, x, y, { modifiers = 0, buttons = 0, button = "none" } = {}) {
  const from = lastMouse.get(tabId) ?? { x: Math.max(0, x - 120 - Math.random() * 80), y: Math.max(0, y + 60 + Math.random() * 60) };
  const distance = Math.hypot(x - from.x, y - from.y);
  const steps = Math.max(4, Math.min(25, Math.round(distance / 25)));
  // Quadratic Bezier curve with a randomly offset control point, slowing down near the target.
  const cx = (from.x + x) / 2 + (Math.random() - 0.5) * Math.min(120, distance / 2);
  const cy = (from.y + y) / 2 + (Math.random() - 0.5) * Math.min(120, distance / 2);
  for (let i = 1; i <= steps; i++) {
    const t = 1 - (1 - i / steps) ** 2;
    const px = (1 - t) ** 2 * from.x + 2 * (1 - t) * t * cx + t ** 2 * x;
    const py = (1 - t) ** 2 * from.y + 2 * (1 - t) * t * cy + t ** 2 * y;
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x: px, y: py, modifiers, buttons, button });
    await sleep(6 + Math.random() * 12);
  }
  lastMouse.set(tabId, { x, y });
}

async function trustedClick(tabId, { x, y, button = "left", clickCount = 1, modifiers = [] }) {
  const mask = modifierMask(modifiers);
  const buttons = { left: 1, right: 2, middle: 4 }[button];
  await trustedMove(tabId, x, y, { modifiers: mask });
  for (let count = 1; count <= clickCount; count++) {
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, buttons, clickCount: count, modifiers: mask });
    await sleep(50 + Math.random() * 70);
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, buttons: 0, clickCount: count, modifiers: mask });
    if (count < clickCount) await sleep(70 + Math.random() * 40);
  }
}

const KEY_CODES = {
  Enter: [13, "Enter", "\r"], Tab: [9, "Tab"], Escape: [27, "Escape"], Backspace: [8, "Backspace"], Delete: [46, "Delete"],
  ArrowUp: [38, "ArrowUp"], ArrowDown: [40, "ArrowDown"], ArrowLeft: [37, "ArrowLeft"], ArrowRight: [39, "ArrowRight"],
  Home: [36, "Home"], End: [35, "End"], PageUp: [33, "PageUp"], PageDown: [34, "PageDown"], Space: [32, "Space", " "], " ": [32, "Space", " "],
  F5: [116, "F5"],
};
const MAC_COMMANDS = { a: "selectAll", c: "copy", v: "paste", x: "cut", z: "undo" };

async function trustedKey(tabId, combo) {
  const parts = combo.split("+");
  const key = parts.pop() || "+";
  const modifiers = modifierMask(parts);
  let def = KEY_CODES[key];
  if (!def && key.length === 1) {
    const upper = key.toUpperCase();
    def = [upper.charCodeAt(0), /[A-Z]/.test(upper) ? `Key${upper}` : /\d/.test(key) ? `Digit${key}` : "", key];
  }
  if (!def) def = [0, key];
  const [code, physical, text] = def;
  const command = isMac && (modifiers & 4) && MAC_COMMANDS[key.toLowerCase()];
  const typing = text && !(modifiers & (2 | 4 | 1));
  const name = key === "Space" ? " " : key;
  await cdp(tabId, "Input.dispatchKeyEvent", {
    type: typing ? "keyDown" : "rawKeyDown", key: name, code: physical, windowsVirtualKeyCode: code, modifiers,
    ...(typing ? { text, unmodifiedText: text } : {}), ...(command ? { commands: [command] } : {}),
  });
  await sleep(35 + Math.random() * 55);
  await cdp(tabId, "Input.dispatchKeyEvent", { type: "keyUp", key: name, code: physical, windowsVirtualKeyCode: code, modifiers });
}

// ───────────── File chooser, downloads, drag and drop ─────────────

function findMarked(node, nonce, out = []) {
  const attrs = node.attributes ?? [];
  for (let i = 0; i < attrs.length; i += 2) if (attrs[i] === "data-ai-mark" && attrs[i + 1] === nonce) out.push(node);
  for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? []), ...(node.contentDocument ? [node.contentDocument] : [])]) findMarked(child, nonce, out);
  return out;
}

const FILE_ACCESS_HINT = "Chrome blocked the file chooser because the extension is not allowed to read local files. Ask the user to open chrome://extensions → Browser Use MCP for Chrome → Details → turn on \"Allow access to file URLs\", then try again.";
const fileAccess = (error) => (/Not allowed/i.test(String(error?.message)) ? fail("FILE_ACCESS_REQUIRED", FILE_ACCESS_HINT) : error);

async function setFilesOnMarked(tabId, nonce, files) {
  if (!(await chrome.extension.isAllowedFileSchemeAccess())) throw fail("FILE_ACCESS_REQUIRED", FILE_ACCESS_HINT);
  const { root } = await cdp(tabId, "DOM.getDocument", { depth: -1, pierce: true });
  const nodes = findMarked(root, nonce);
  // The page could copy the mark to another element: if it is unclear which element, do not set the files.
  if (nodes.length > 1) throw fail("PAGE_TAMPERED", "Several elements on the page carry the MCP mark; not setting the files to avoid using the wrong input.");
  const [node] = nodes;
  if (!node) throw fail("FRAME_NOT_SUPPORTED", "The file input was not found in the DOM tree DevTools sees: it is in a cross-origin iframe (not supported yet) or the page just changed. Try clicking the page's Upload button by ref.");
  await cdp(tabId, "DOM.setFileInputFiles", { files, backendNodeId: node.backendNodeId }).catch((error) => {
    throw fileAccess(error);
  });
}

/** Click the button that opens the file chooser, intercept the OS chooser and set the files directly. */
async function chooseFilesByClick(tabId, point, files) {
  if (!(await chrome.extension.isAllowedFileSchemeAccess())) throw fail("FILE_ACCESS_REQUIRED", FILE_ACCESS_HINT);
  let chooser = null;
  const stop = onDebuggerEvent(tabId, (method, params) => {
    if (method === "Page.fileChooserOpened") chooser = params;
  });
  try {
    await cdp(tabId, "Page.enable");
    await cdp(tabId, "Page.setInterceptFileChooserDialog", { enabled: true });
    await trustedClick(tabId, point);
    const started = Date.now();
    while (!chooser && Date.now() - started < 8_000) await sleep(100);
    if (!chooser) throw fail("NO_FILE_CHOOSER", "Clicked the element but the page did not open a file chooser. Pick the right Upload/Select files button, or pass the ref of the <input type=file>.");
    if (chooser.mode === "selectSingle" && files.length > 1) throw fail("INVALID_ARGUMENTS", "This file input accepts only one file.");
    await cdp(tabId, "DOM.setFileInputFiles", { files, backendNodeId: chooser.backendNodeId }).catch((error) => {
      throw fileAccess(error);
    });
  } finally {
    stop();
    await cdp(tabId, "Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
  }
}

const downloads = [];
chrome.downloads.onCreated.addListener((item) => {
  downloads.push({ id: item.id, time: Date.now(), url: item.url, finalUrl: item.finalUrl, referrer: item.referrer });
  if (downloads.length > 50) downloads.shift();
});

/** A download belongs to the AI tab if: its referrer matches, its URL was requested by the tab (network log), or it is a blob:/data: URL from the tab's origin. */
function belongsToTab(entry, tab, expectUrl) {
  const urls = [entry.url, entry.finalUrl].filter(Boolean);
  if (expectUrl && urls.includes(expectUrl)) return true;
  const origin = (() => {
    try {
      return new URL(tab.url).origin;
    } catch {
      return null;
    }
  })();
  if (entry.referrer && origin && entry.referrer.startsWith(origin)) return true;
  if (urls.some((url) => url.startsWith(`blob:${origin}`))) return true;
  const requested = new Set((network.get(tab.id) ?? []).map((request) => request.url));
  return urls.some((url) => requested.has(url));
}

async function waitDownload({ tabId, since, timeout = 15_000, expectUrl }) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) throw fail("TARGET_CLOSED", "The tab is closed.");
  const started = Date.now();
  let entry;
  while (!(entry = downloads.find((d) => d.time >= since && belongsToTab(d, tab, expectUrl))) && Date.now() - started < timeout) await sleep(150);
  if (!entry) throw fail("NO_DOWNLOAD", "Clicked, but the AI tab did not download any file. Check that it is the right download button/link, or whether the page needs another confirmation step.");
  for (;;) {
    const [item] = await chrome.downloads.search({ id: entry.id });
    if (!item) throw fail("DOWNLOAD_FAILED", "The download was cancelled.");
    if (item.state === "complete") return { filename: item.filename, url: item.finalUrl || item.url, bytes: item.fileSize };
    if (item.state === "interrupted") throw fail("DOWNLOAD_FAILED", `Download failed (${item.error}).`);
    if (Date.now() - started > 10 * 60_000) throw fail("TIMEOUT", "The download took longer than 10 minutes.");
    await sleep(300);
  }
}

async function trustedDrag(tabId, from, to) {
  let dragData = null;
  const stop = onDebuggerEvent(tabId, (method, params) => {
    if (method === "Input.dragIntercepted") dragData = params.data;
  });
  try {
    await cdp(tabId, "Input.setInterceptDrags", { enabled: true });
    await trustedMove(tabId, from.x, from.y);
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x: from.x, y: from.y, button: "left", buttons: 1, clickCount: 1 });
    await sleep(120);
    // Move in a few steps while the button is held: pointer-event drag-and-drop libraries need to see movement.
    const steps = 12;
    for (let i = 1; i <= steps; i++) {
      const x = from.x + ((to.x - from.x) * i) / steps;
      const y = from.y + ((to.y - from.y) * i) / steps;
      await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left", buttons: 1 });
      await sleep(25);
      if (dragData) break;
    }
    if (dragData) {
      // HTML5 drag and drop: Chrome hands the drag data to the debugger, and the extension dispatches dragEnter/dragOver/drop itself.
      for (const type of ["dragEnter", "dragOver"]) {
        await cdp(tabId, "Input.dispatchDragEvent", { type, x: to.x, y: to.y, data: dragData });
        await sleep(60);
      }
      await cdp(tabId, "Input.dispatchDragEvent", { type: "drop", x: to.x, y: to.y, data: dragData });
    }
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x: to.x, y: to.y, button: "left", buttons: 0, clickCount: 1 });
    lastMouse.set(tabId, to);
    return { html5: Boolean(dragData) };
  } finally {
    stop();
    await cdp(tabId, "Input.setInterceptDrags", { enabled: false }).catch(() => {});
  }
}

// ───────────── Console (on demand) and network (chrome.webRequest, always on for AI tabs) ─────────────

const consoleLog = new Map();
const recording = new Map();

function remoteText(arg) {
  if (arg.value !== undefined) return typeof arg.value === "string" ? arg.value : JSON.stringify(arg.value);
  return arg.description ?? arg.unserializableValue ?? arg.type;
}

async function startConsole(tabId) {
  if (recording.has(tabId)) return false;
  const stop = onDebuggerEvent(tabId, (method, params) => {
    const list = consoleLog.get(tabId) ?? [];
    if (method === "Runtime.consoleAPICalled") {
      const frame = params.stackTrace?.callFrames?.[0];
      list.push({ time: Date.now(), type: params.type === "warning" ? "warning" : params.type, text: params.args.map(remoteText).join(" ").slice(0, 4_000), source: frame ? `${frame.url}:${frame.lineNumber + 1}` : "" });
    } else if (method === "Runtime.exceptionThrown") {
      const details = params.exceptionDetails;
      list.push({ time: Date.now(), type: "error", text: (details.exception?.description ?? details.text).slice(0, 4_000), source: details.url ? `${details.url}:${details.lineNumber + 1}` : "" });
    } else if (method === "Log.entryAdded") {
      list.push({ time: Date.now(), type: params.entry.level === "warning" ? "warning" : params.entry.level, text: params.entry.text.slice(0, 4_000), source: params.entry.url ?? "" });
    } else return;
    consoleLog.set(tabId, list.slice(-500));
  });
  recording.set(tabId, stop);
  hold(tabId, "console");
  await cdp(tabId, "Runtime.enable");
  await cdp(tabId, "Log.enable");
  return true;
}

async function stopConsole(tabId) {
  recording.get(tabId)?.();
  recording.delete(tabId);
  release(tabId, "console");
  if (!attached.has(tabId)) return;
  await chrome.debugger.sendCommand({ tabId }, "Runtime.disable").catch(() => {});
  await chrome.debugger.sendCommand({ tabId }, "Log.disable").catch(() => {});
}

const network = new Map();
let requestCounter = 0;
const requestIndex = new Map();
const MAX_REQUESTS = 500;

function networkEntry(details) {
  if (details.tabId < 0 || !aiTabIds.has(details.tabId)) return null;
  let entry = requestIndex.get(details.requestId);
  if (!entry) {
    entry = { id: ++requestCounter, method: details.method, url: details.url, type: mapType(details.type), start: details.timeStamp };
    requestIndex.set(details.requestId, entry);
    const list = network.get(details.tabId) ?? [];
    list.push(entry);
    if (list.length > MAX_REQUESTS) requestIndex.delete(list.shift().requestId);
    entry.requestId = details.requestId;
    network.set(details.tabId, list);
  }
  return entry;
}

function mapType(type) {
  return { main_frame: "document", sub_frame: "document", xmlhttprequest: "xhr", script: "script", stylesheet: "stylesheet", image: "image", font: "font", media: "media", websocket: "websocket" }[type] ?? "other";
}

const filter = { urls: ["<all_urls>"] };
// Request bodies can contain passwords, OTP codes, tokens: mask fields with sensitive names before storing.
const SECRET_FIELD = /pass|pwd|secret|token|otp|pin|cvv|cvc|card|auth|session|cookie|credential|api[-_]?key/i;
const MASK = "••••••";

function redactBody(text) {
  const trimmed = text.trim();
  if (/^[[{]/.test(trimmed)) {
    try {
      return JSON.stringify(JSON.parse(trimmed), (key, value) => (key && SECRET_FIELD.test(key) && typeof value !== "object" ? MASK : value)).slice(0, 5_000);
    } catch { /* not JSON */ }
  }
  if (/^[^\s=&]+=[^&]*(&[^\s=&]+=[^&]*)*$/.test(trimmed)) {
    const params = new URLSearchParams(trimmed);
    for (const key of [...params.keys()]) if (SECRET_FIELD.test(key)) params.set(key, MASK);
    return params.toString().slice(0, 5_000);
  }
  return text.slice(0, 5_000);
}

chrome.webRequest.onBeforeRequest.addListener((details) => {
  const entry = networkEntry(details);
  if (!entry || !details.requestBody) return;
  if (details.requestBody.formData) {
    entry.postData = new URLSearchParams(Object.entries(details.requestBody.formData)
      .flatMap(([k, v]) => v.map((item) => [k, SECRET_FIELD.test(k) ? MASK : item]))).toString().slice(0, 5_000);
  } else if (details.requestBody.raw?.[0]?.bytes) {
    try {
      entry.postData = redactBody(new TextDecoder("utf-8", { fatal: true }).decode(details.requestBody.raw[0].bytes));
    } catch {
      entry.postData = `(binary data, ${details.requestBody.raw[0].bytes.byteLength} bytes)`;
    }
  }
}, filter, ["requestBody"]);
chrome.webRequest.onHeadersReceived.addListener((details) => {
  const entry = networkEntry(details);
  if (!entry) return;
  entry.status = details.statusCode;
  entry.headers = (details.responseHeaders ?? []).slice(0, 60).map((h) => [h.name, (h.value ?? "").slice(0, 300)]);
}, filter, ["responseHeaders"]);
chrome.webRequest.onCompleted.addListener((details) => {
  const entry = networkEntry(details);
  if (!entry) return;
  entry.status = details.statusCode;
  entry.end = details.timeStamp;
  entry.fromCache = details.fromCache;
  requestIndex.delete(details.requestId);
}, filter);
chrome.webRequest.onErrorOccurred.addListener((details) => {
  const entry = networkEntry(details);
  if (!entry) return;
  entry.failure = details.error;
  entry.end = details.timeStamp;
  requestIndex.delete(details.requestId);
}, filter);

// ───────────── Screenshots ─────────────

async function toBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

let lastCapture = 0;
async function screenshot({ tabId, format = "png", clip, css = true, fullPage = false }) {
  const tab = await requireAiTab(tabId);
  const view = await content(tabId, "info");
  const mime = format === "jpeg" ? "image/jpeg" : "image/png";
  if (fullPage) {
    // Full-page screenshots need DevTools (captureVisibleTab only captures the visible part).
    const height = Math.min(view.pageHeight, 12_000);
    const result = await cdp(tabId, "Page.captureScreenshot", {
      format, ...(format === "jpeg" ? { quality: 80 } : {}), captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: view.width, height, scale: css ? 1 / view.dpr : 1 },
    });
    return { data: result.data, width: Math.round(view.width), height, view, fullPage: true };
  }
  const area = clip ?? { x: 0, y: 0, width: view.width, height: view.height };
  const window = await chrome.windows.get(tab.windowId);
  // Never switch the tab or window the user is looking at: if the AI tab is in the background of the user's window, the window
  // is minimized, or captureVisibleTab fails (AI window fully covered), capture through DevTools.
  const visible = window.state !== "minimized" && (await surfaceQuietly(tab)) && !(await content(tabId, "info")).hidden;
  if (visible) {
    try {
      await sleep(tab.active ? 0 : 200);
      // captureVisibleTab is limited to 2 calls per second.
      const wait = 550 - (Date.now() - lastCapture);
      if (wait > 0) await sleep(wait);
      lastCapture = Date.now();
      // captureVisibleTab captures the window's active tab: if another tab becomes active while waiting
      // (the user, another command), the image is of the wrong tab. Check before and after capturing.
      const stillActive = async () => (await chrome.tabs.get(tabId).catch(() => null))?.active === true;
      if (!(await stillActive())) throw new Error("tab changed");
      // When the AI window is fully covered Chrome stops painting the tab and captureVisibleTab waits forever: cap it at 3 seconds.
      const dataUrl = await Promise.race([
        chrome.tabs.captureVisibleTab(tab.windowId, { format, ...(format === "jpeg" ? { quality: 80 } : {}) }),
        sleep(3_000).then(() => {
          throw new Error("capture timeout");
        }),
      ]);
      if (!(await stillActive())) throw new Error("tab changed");
      const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
      const ratio = bitmap.width / view.width;
      const sx = Math.max(0, Math.round(area.x * ratio));
      const sy = Math.max(0, Math.round(area.y * ratio));
      const sw = Math.max(1, Math.min(bitmap.width - sx, Math.round(area.width * ratio)));
      const sh = Math.max(1, Math.min(bitmap.height - sy, Math.round(area.height * ratio)));
      const scale = css ? 1 / ratio : 1;
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(sw * scale)), Math.max(1, Math.round(sh * scale)));
      canvas.getContext("2d").drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      const blob = await canvas.convertToBlob({ type: mime, ...(format === "jpeg" ? { quality: 0.8 } : {}) });
      return { data: await toBase64(blob), width: canvas.width, height: canvas.height, view };
    } catch { /* fall back to DevTools below */ }
  }
  const result = await Promise.race([
    cdp(tabId, "Page.captureScreenshot", {
      // clip is in page CSS px; output = clip * dpr * scale, so scale = 1/dpr gives an image in CSS px.
      format, ...(format === "jpeg" ? { quality: 80 } : {}), fromSurface: true, captureBeyondViewport: true,
      clip: { x: area.x + view.scrollX, y: area.y + view.scrollY, width: area.width, height: area.height, scale: css ? 1 / view.dpr : 1 },
    }),
    sleep(15_000).then(() => {
      throw fail("SCREENSHOT_FAILED", "Could not capture the background AI tab. Call browser_window {visible: true} to show the tab, then try again.");
    }),
  ]);
  return { data: result.data, width: Math.round(area.width * (css ? 1 : view.dpr)), height: Math.round(area.height * (css ? 1 : view.dpr)), view };
}

// ───────────── Commands from the MCP server ─────────────

const handlers = {
  async status() {
    return { version: VERSION, ...(await profileIdentity()), group: await groupId(), fileAccess: await chrome.extension.isAllowedFileSchemeAccess() };
  },

  /** Open the extension's details page (so the user can turn on "Allow access to file URLs"). */
  async "extension.details"() {
    const window = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
    const tab = await chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}`, active: true, ...(window ? { windowId: window.id } : {}) });
    if (window) await chrome.windows.update(window.id, { focused: true }).catch(() => {});
    return { tabId: tab.id };
  },

  async "tabs.list"() {
    const groups = await aiGroupIds();
    const tabs = (await chrome.tabs.query({})).filter((tab) => aiPopupTabs.has(tab.id) || tab.groupId !== undefined);
    const normal = new Set((await chrome.windows.getAll({ windowTypes: ["normal"] })).map((window) => window.id));
    tabs.splice(0, tabs.length, ...tabs.filter((tab) => normal.has(tab.windowId) || aiPopupTabs.has(tab.id)));
    const [focused] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tabs.map((tab) => ({ ...describeTab(tab, groups), focused: tab.id === focused?.id }));
  },

  async "tabs.open"({ url, show = false, reuseBlank = false }) {
    let tab = null;
    if (reuseBlank) {
      for (const id of aiTabIds) {
        const candidate = await chrome.tabs.get(id).catch(() => null);
        if (candidate && !aiPopupTabs.has(candidate.id) && /^(about:blank|chrome:\/\/newtab\/?)$/.test(candidate.url ?? "")) {
          checkUrl(url);
          tab = await chrome.tabs.update(candidate.id, { url });
          break;
        }
      }
    }
    tab ??= await openAiTab(url, { show });
    await waitForLoad(tab.id, { waitUntil: "domcontentloaded" });
    if (show) await chrome.tabs.update(tab.id, { active: true });
    return describeTab(await chrome.tabs.get(tab.id), await aiGroupIds());
  },

  async "settings.window"({ mode }) {
    if (mode) await chrome.storage.local.set({ windowMode: mode === "shared" ? "shared" : "separate" });
    return windowMode();
  },

  async "tabs.adopt"({ tabId, activate = false }) {
    await chrome.tabs.get(tabId).catch(() => {
      throw fail("NOT_FOUND", `No tab t${tabId}. Call browser_tabs to see tab ids.`);
    });
    await addToGroup(tabId);
    if (activate) await chrome.tabs.update(tabId, { active: true });
    return describeTab(await chrome.tabs.get(tabId), await aiGroupIds());
  },

  async "tabs.close"({ tabId }) {
    const tab = await requireAiTab(tabId);
    // Closing the last tab of a group makes Chrome keep it as a saved group ("AI" chips piling up in the bookmarks bar).
    if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
      const members = await chrome.tabs.query({ groupId: tab.groupId });
      if (members.length === 1) await chrome.tabs.ungroup(tabId).catch(() => {});
    }
    await chrome.tabs.remove(tabId);
    return true;
  },

  async "tabs.closeGroup"() {
    const ids = [...aiPopupTabs];
    const grouped = [];
    for (const id of await aiGroupIds()) grouped.push(...(await chrome.tabs.query({ groupId: id })).map((tab) => tab.id));
    // Ungroup first: removing every tab of a group leaves it behind as a saved group, so each session would add another.
    if (grouped.length) await chrome.tabs.ungroup(grouped).catch(() => {});
    ids.push(...grouped);
    if (ids.length) await chrome.tabs.remove(ids).catch(() => {});
    return ids.length;
  },

  /** Show the AI tab to the user: activate it in its window without bringing the window to the front. */
  async "tabs.activate"({ tabId }) {
    const tab = await requireAiTab(tabId);
    await surfaceQuietly(tab);
    return true;
  },

  async "tabs.get"({ tabId }) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    return tab ? describeTab(tab, await aiGroupIds()) : null;
  },

  async "tabs.opened"({ opener, since }) {
    return opened.filter((entry) => entry.opener === opener && entry.time >= since).map((entry) => entry.id);
  },

  async "window.update"({ tabId, visible, width, height }) {
    const tab = await requireAiTab(tabId);
    // A tab the user handed to the AI is in the user's window: never minimize or resize that window.
    const ai = await aiWindow();
    const own = ai?.id === tab.windowId || aiPopupTabs.has(tabId);
    if (!own && (visible === false || width || height)) {
      throw fail("USER_WINDOW", "This tab is in the window the user is using; the MCP server does not minimize or resize that window.");
    }
    if (visible === false) await chrome.windows.update(tab.windowId, { state: "minimized" });
    else {
      const change = {};
      if (visible) Object.assign(change, { state: "normal", focused: true });
      if (width || height) Object.assign(change, { state: "normal", ...(width ? { width } : {}), ...(height ? { height } : {}) });
      await chrome.windows.update(tab.windowId, change);
      if (visible) await chrome.tabs.update(tabId, { active: true });
    }
    return true;
  },

  async navigate({ tabId, url, waitUntil = "domcontentloaded" }) {
    await requireAiTab(tabId);
    if (url === "back" || url === "forward") {
      try {
        await (url === "back" ? chrome.tabs.goBack(tabId) : chrome.tabs.goForward(tabId));
      } catch {
        // Chrome skips history entries created before any real user interaction with the page; the page's own history.back() does not.
        await chrome.scripting.executeScript({ target: { tabId }, func: (back) => (back ? history.back() : history.forward()), args: [url === "back"] })
          .catch((error) => {
            throw translateScriptError(error);
          });
      }
    } else if (url === "reload") await chrome.tabs.reload(tabId);
    else {
      checkUrl(url);
      await chrome.tabs.update(tabId, { url });
    }
    return waitForLoad(tabId, { waitUntil, timeout: 30_000 });
  },

  /** Wait after an action: until the new page's DOM is ready (not images or ads), then until the DOM stops changing (up to 1.5 seconds). */
  async settle({ tabId }) {
    const load = await waitForLoad(tabId, { waitUntil: "domcontentloaded", timeout: 15_000 });
    if (load.closed) return load;
    const quietMs = await content(tabId, "quiet", [{ idle: 300, max: 1_500 }], { timeout: 8_000 }).catch(() => null);
    return { ...load, quietMs };
  },

  /** Default mode: keep DevTools attached to the tab while the AI works (real events, covered pages keep running, dialogs handled automatically). */
  async engage({ tabId }) {
    await requireAiTab(tabId);
    await attach(tabId);
    scheduleDetach(tabId);
    return true;
  },

  async "download.url"({ tabId, url }) {
    await requireAiTab(tabId);
    checkUrl(url);
    const id = await chrome.downloads.download({ url });
    return { id };
  },

  async snapshot({ tabId }) {
    await requireAiTab(tabId);
    return snapshotFrames(tabId);
  },

  async content({ tabId, method, args, timeout, doc, frameId = 0 }) {
    await requireAiTab(tabId);
    const result = await content(tabId, method, args, { timeout, doc, frameId });
    if (result && result.__dialog) return { value: result.value, dialog: result.__dialog };
    return { value: result };
  },

  async "input.click"({ tabId, ...options }) {
    await requireAiTab(tabId);
    const seq = dialogSeq;
    await trustedClick(tabId, options);
    await sleep(150);
    const dialogs = dialogsSince(tabId, seq);
    return dialogs.length ? { dialog: dialogs.at(-1) } : {};
  },

  async "input.move"({ tabId, x, y }) {
    await requireAiTab(tabId);
    await trustedMove(tabId, x, y);
    return true;
  },

  async "input.key"({ tabId, key, repeat = 1 }) {
    await requireAiTab(tabId);
    const seq = dialogSeq;
    for (let i = 0; i < repeat; i++) await trustedKey(tabId, key);
    await sleep(100);
    const dialogs = dialogsSince(tabId, seq);
    return dialogs.length ? { dialog: dialogs.at(-1) } : {};
  },

  async "input.text"({ tabId, text }) {
    await requireAiTab(tabId);
    await cdp(tabId, "Input.insertText", { text });
    return true;
  },

  /**
   * Type into the focused element with real events: key by key (log-normal timing) for letters/digits/spaces,
   * Input.insertText for accented characters and symbols (like an IME), Enter for line breaks; or insert all at once (paste).
   */
  async "input.type"({ tabId, text, perKey = true, multiline = true }) {
    await requireAiTab(tabId);
    if (!perKey) {
      await cdp(tabId, "Input.insertText", { text: multiline ? text : text.replace(/\r?\n/g, " ") });
      return true;
    }
    for (const char of text) {
      if (char === "\n" || char === "\r") {
        if (multiline && char === "\n") await trustedKey(tabId, "Shift+Enter");
      } else if (/^[A-Za-z0-9 ]$/.test(char)) await trustedKey(tabId, char === " " ? "Space" : char);
      else await cdp(tabId, "Input.insertText", { text: char });
      const delay = Math.exp(Math.log(85) + 0.4 * Math.sqrt(-2 * Math.log(Math.random() || 1e-9)) * Math.cos(2 * Math.PI * Math.random()));
      await sleep(Math.min(350, Math.max(20, delay)));
    }
    return true;
  },

  /** Real mouse wheel at (x, y): the page gets wheel events as if the user scrolled. */
  async "input.wheel"({ tabId, x, y, deltaY = 0, deltaX = 0 }) {
    await requireAiTab(tabId);
    const steps = Math.max(1, Math.round(Math.max(Math.abs(deltaY), Math.abs(deltaX)) / 120));
    for (let i = 0; i < steps; i++) {
      await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: deltaX / steps, deltaY: deltaY / steps });
      await sleep(40 + Math.random() * 60);
    }
    return true;
  },

  async "input.drag"({ tabId, from, to }) {
    await requireAiTab(tabId);
    return trustedDrag(tabId, from, to);
  },

  async "files.set"({ tabId, nonce, files }) {
    await requireAiTab(tabId);
    await setFilesOnMarked(tabId, nonce, files);
    return true;
  },

  async "files.choose"({ tabId, point, files }) {
    await requireAiTab(tabId);
    await chooseFilesByClick(tabId, point, files);
    return true;
  },

  async "download.wait"({ tabId, since, timeout, expectUrl }) {
    return waitDownload({ tabId, since, timeout, expectUrl });
  },

  async "dialog.arm"({ tabId, accept, promptText }) {
    await requireAiTab(tabId);
    await armDialog(tabId, { accept, promptText });
    return (dialogLog.get(tabId) ?? []).slice(-5);
  },

  async "console.start"({ tabId }) {
    await requireAiTab(tabId);
    return startConsole(tabId);
  },

  async "console.stop"({ tabId }) {
    await stopConsole(tabId);
    return true;
  },

  async "console.read"({ tabId }) {
    return { recording: recording.has(tabId), entries: consoleLog.get(tabId) ?? [] };
  },

  async "network.read"({ tabId }) {
    return (network.get(tabId) ?? []).map(({ requestId, ...entry }) => entry);
  },

  screenshot,

  async evaluate({ tabId, code, isFunction, nonce, frameId = 0 }) {
    await requireAiTab(tabId);
    let entry;
    try {
      [entry] = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [frameId] },
        world: "MAIN",
        func: async (source, fn, mark) => {
          const serialize = (value) => {
            if (value === undefined) return "undefined";
            if (value instanceof Element) return JSON.stringify(value.outerHTML.slice(0, 2_000));
            return JSON.stringify(value, null, 2) ?? String(value);
          };
          try {
            let element = null;
            if (mark) {
              element = document.querySelector(`[data-ai-mark="${mark}"]`);
              element?.removeAttribute("data-ai-mark");
            }
            let value;
            if (mark) value = await (0, eval)(`(${source})`)(element);
            else if (fn) value = await (0, eval)(`(${source})`)();
            else {
              try {
                value = await (0, eval)(source);
              } catch (error) {
                if (!/await is only valid|Unexpected reserved word|Illegal return/.test(String(error?.message))) throw error;
                value = await (0, eval)(`(async () => { ${source} })()`);
              }
            }
            return { ok: true, json: serialize(value) };
          } catch (error) {
            const text = String(error?.message ?? error);
            return { ok: false, message: text, csp: error instanceof EvalError || /Content Security Policy|unsafe-eval/.test(text) };
          }
        },
        args: [code, isFunction, nonce ?? null],
      });
    } catch (error) {
      throw translateScriptError(error);
    }
    const result = entry?.result;
    if (result?.ok) return { json: result.json };
    if (!result?.csp) throw fail("JS_ERROR", result?.message ?? "Could not run the JavaScript.");
    if (frameId !== 0) throw fail("CSP_BLOCKED", "This iframe blocks eval (CSP); extension mode only falls back to DevTools in the main frame.");
    // The page blocks eval via CSP: run through DevTools (Runtime.evaluate does not need Runtime.enable).
    const body = nonce
      ? `const el = document.querySelector('[data-ai-mark="${nonce}"]'); el?.removeAttribute('data-ai-mark'); return await (${code})(el);`
      : isFunction ? `return await (${code})();` : code.includes("return") || code.includes(";") ? code : `return (${code});`;
    const expression = `(async () => { const v = await (async () => { ${body} })(); return v === undefined ? "undefined" : JSON.stringify(v, null, 2) ?? String(v); })()`;
    const response = await cdp(tabId, "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (response.exceptionDetails) throw fail("JS_ERROR", response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
    return { json: response.result?.value };
  },
};

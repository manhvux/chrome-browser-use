import { ToolError } from "./errors.mjs";

/** Roles the user can interact with. */
const INTERACTIVE = new Set([
  "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "slider",
  "spinbutton", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "tab", "treeitem", "listbox",
]);
/** Roles kept as context when only interactive elements are shown. */
const LANDMARKS = new Set(["heading", "dialog", "alertdialog", "alert", "form", "navigation", "main", "menu", "menubar", "tablist", "tabpanel", "table", "region", "banner", "contentinfo", "complementary", "search"]);
const EDITABLE = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);
const SKIP_KEYS = new Set(["role", "name", "ref", "children", "text", "cursor", "url", "placeholder", "box", "props"]);
const MAX_TEXT = 1000;
const MAX_VALUE = 300;
const MASK = "••••••";

const clip = (value, limit) => (value.length > limit ? `${value.slice(0, limit)}… (+${value.length - limit} chars)` : value);

/** Ref shown to the AI: d<document>-<Playwright ref>, for example d3-e12. */
export const exposeRef = (docId, ref) => `d${docId}-${ref}`;

export function parseRef(value) {
  const match = /^(?:d(\d+)-)?((?:f\d+)?e\d+)$/.exec(String(value).trim());
  if (!match) throw new ToolError("INVALID_REF", `Ref "${value}" has the wrong format. Use a ref from browser_snapshot/browser_find, for example d3-e12.`);
  return { docId: match[1] === undefined ? null : Number(match[1]), ref: match[2] };
}

function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Reads password field values (including iframes and shadow DOM) so the snapshot can mask them. */
async function passwordValues(page) {
  const values = new Set();
  let failed = false;
  await Promise.all(page.frames().map(async (frame) => {
    try {
      const list = await Promise.race([
        frame.evaluate(() => {
          const out = [];
          const walk = (root) => {
            for (const element of root.querySelectorAll("*")) {
              if (element instanceof HTMLInputElement && element.type === "password" && element.value) out.push(element.value);
              if (element.shadowRoot) walk(element.shadowRoot);
            }
          };
          walk(document);
          return out;
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 1500)),
      ]);
      for (const value of list) values.add(value);
    } catch {
      if (!frame.isDetached()) failed = true;
    }
  }));
  return { values, hideAll: failed };
}

/**
 * Captures the tab's accessibility tree (aria snapshot, "ai" mode).
 * Retries if the page navigates midway. The result is stored as the tab's latest snapshot.
 */
export async function captureSnapshot(page, state, { signal } = {}) {
  await state.ready;
  for (let attempt = 0; ; attempt++) {
    const docId = state.docId;
    const url = page.url();
    try {
      const [tree, redaction] = await Promise.all([
        page.ariaSnapshotJSON({ mode: "ai", timeout: 10_000, signal }),
        passwordValues(page),
      ]);
      if (docId !== state.docId) throw new Error("navigated during snapshot");
      const snapshot = buildSnapshot(Array.isArray(tree) ? tree : [tree], docId, url, redaction);
      state.snapshot = snapshot;
      return snapshot;
    } catch (error) {
      if (signal?.aborted || attempt >= 2) {
        if (/navigated during snapshot|Execution context was destroyed/.test(String(error?.message))) {
          throw new ToolError("PAGE_CHANGED", "The page kept navigating while the snapshot was taken. Wait for the page to settle (browser_wait) and try again.");
        }
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
}

/** Normalizes the tree: adds display lines, signatures (for diffs) and the ref table. */
export function buildSnapshot(tree, docId, url, redaction) {
  const refs = new Map();
  const nodes = [];

  function convert(raw, parent) {
    if (typeof raw === "string") {
      const text = clip(raw.replace(/\s+/g, " ").trim(), MAX_TEXT);
      return { kind: "text", text, line: `text: ${JSON.stringify(text)}`, sig: hash(`t:${text}`), parent };
    }
    const role = raw.role ?? "generic";
    const node = { kind: "node", role, name: raw.name ?? "", ref: raw.ref ?? null, raw, parent, children: [] };
    let value = raw.text === undefined ? undefined : String(raw.text);
    if (value !== undefined && EDITABLE.has(role)) {
      if (redaction.hideAll || redaction.values.has(value)) value = value ? MASK : value;
      else value = clip(value, MAX_VALUE);
    } else if (value !== undefined) {
      value = clip(value.replace(/\s+/g, " ").trim(), MAX_TEXT);
    }
    node.value = value;
    node.exposed = node.ref ? exposeRef(docId, node.ref) : null;
    const states = Object.entries(raw)
      .filter(([key, v]) => !SKIP_KEYS.has(key) && (typeof v === "boolean" || typeof v === "number" || typeof v === "string"))
      .map(([key, v]) => (v === true ? ` [${key}]` : ` [${key}=${v}]`))
      .join("");
    const placeholder = raw.placeholder ? ` [placeholder=${JSON.stringify(clip(String(raw.placeholder), 200))}]` : "";
    const cursor = raw.cursor === "pointer" && !INTERACTIVE.has(role) ? " [cursor=pointer]" : "";
    const href = raw.url ? ` [url=${JSON.stringify(clip(String(raw.url), 300))}]` : "";
    const name = node.name ? ` ${JSON.stringify(clip(node.name, 300))}` : "";
    const text = value !== undefined && value !== "" ? `: ${JSON.stringify(value)}` : "";
    node.line = `${role}${name}${node.exposed ? ` [ref=${node.exposed}]` : ""}${states}${cursor}${placeholder}${href}${text}`;
    node.interactive = INTERACTIVE.has(role) || raw.cursor === "pointer";
    node.landmark = LANDMARKS.has(role);
    if (node.ref) refs.set(node.ref, node);
    for (const child of raw.children ?? []) node.children.push(convert(child, node));
    node.sig = hash(`${node.line}|${node.children.map((c) => c.sig).join(",")}`);
    return node;
  }

  for (const raw of tree) nodes.push(convert(raw, null));
  return { docId, url, nodes, refs, time: Date.now() };
}

/** Renders the tree as lines (indented by 2 spaces). */
export function renderLines(nodes, { interactive = false } = {}) {
  const lines = [];
  function visit(list, depth) {
    for (const node of list) {
      if (node.kind === "text") {
        if (!interactive) lines.push(`${"  ".repeat(depth)}- ${node.line}`);
        continue;
      }
      const show = !interactive || node.interactive || node.landmark;
      if (show) lines.push(`${"  ".repeat(depth)}- ${node.line}`);
      // Inputs already show their value; skip the children so the content is not repeated.
      if (EDITABLE.has(node.role) && node.value !== undefined) continue;
      visit(node.children, show ? depth + 1 : depth);
    }
  }
  visit(nodes, 0);
  return lines;
}

/** Slices the lines by offset and character limit, and says whether there is more. */
export function pageLines(lines, { offset = 0, maxChars = 20_000 } = {}) {
  const out = [];
  let used = 0;
  let index = offset;
  for (; index < lines.length; index++) {
    const size = lines[index].length + 1;
    if (used + size > maxChars && out.length) break;
    out.push(lines[index]);
    used += size;
  }
  const more = index < lines.length;
  return { text: out.join("\n"), more, nextOffset: index, total: lines.length };
}

export function findNode(snapshot, ref) {
  const node = snapshot.refs.get(ref);
  if (!node) throw new ToolError("STALE_REF", `Ref ${exposeRef(snapshot.docId, ref)} is not in the latest snapshot. Call browser_snapshot or browser_find to get a new ref.`);
  return node;
}

/**
 * Diff between the snapshots before and after an action (same document):
 * - unchanged branches collapse into "… N unchanged elements",
 * - new elements get a "+" prefix,
 * - removed elements are listed at the end.
 */
export function diffLines(previous, current) {
  const before = new Map();
  // Nodes without a ref (text, options...) are compared by (nearest parent ref, signature).
  const beforeText = new Set();
  (function index(list, parentKey) {
    for (const node of list) {
      if (node.kind === "text" || !node.ref) beforeText.add(`${parentKey}|${node.sig}`);
      if (node.kind === "text") continue;
      if (node.ref) before.set(node.ref, node);
      index(node.children, node.ref ?? parentKey);
    }
  })(previous.nodes, "root");

  const lines = [];
  let changed = 0;
  function visit(list, depth, parentKey) {
    let unchanged = 0;
    const flush = () => {
      if (unchanged) lines.push(`${"  ".repeat(depth)}- … ${unchanged} unchanged ${unchanged === 1 ? "element" : "elements"}`);
      unchanged = 0;
    };
    for (const node of list) {
      const indent = "  ".repeat(depth);
      if (node.kind === "text") {
        if (beforeText.has(`${parentKey}|${node.sig}`)) unchanged++;
        else {
          flush();
          changed++;
          lines.push(`${indent}+ ${node.line}`);
        }
        continue;
      }
      const old = node.ref ? before.get(node.ref) : null;
      if ((old && old.sig === node.sig) || (!node.ref && beforeText.has(`${parentKey}|${node.sig}`))) {
        unchanged++;
        continue;
      }
      flush();
      changed++;
      if (node.ref && !old) {
        lines.push(`${indent}+ ${node.line}`);
        for (const line of renderLines(node.children)) lines.push(`${indent}  ${line}`);
        continue;
      }
      lines.push(`${indent}- ${node.line}`);
      if (!(EDITABLE.has(node.role) && node.value !== undefined)) visit(node.children, depth + 1, node.ref ?? parentKey);
    }
    flush();
  }
  visit(current.nodes, 0, "root");

  const removed = [...before.values()].filter((node) => !current.refs.has(node.ref));
  const named = removed.filter((node) => node.name || node.interactive).slice(0, 8);
  if (removed.length) {
    lines.push(`Removed ${removed.length} ${removed.length === 1 ? "element" : "elements"}${named.length ? `, including: ${named.map((n) => `${n.role}${n.name ? ` ${JSON.stringify(clip(n.name, 80))}` : ""}`).join("; ")}` : ""}.`);
  }
  return { lines, changed: changed + removed.length };
}

/** Strips accents (including Vietnamese đ/Đ) and lowercases, for search. */
export function normalize(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

/** Finds elements that match the query (every word must appear), ranking interactive elements and name matches first. */
export function searchSnapshot(snapshot, query, { role, limit = 20 } = {}) {
  const tokens = normalize(query).split(/\s+/).filter(Boolean);
  const wantRole = role ? normalize(role) : null;
  const results = [];

  function context(node) {
    const parts = [];
    for (let p = node.parent; p && parts.length < 2; p = p.parent) {
      if (p.landmark && (p.name || p.role === "dialog")) parts.unshift(`${p.role}${p.name ? ` ${JSON.stringify(clip(p.name, 60))}` : ""}`);
    }
    return parts.join(" › ");
  }

  function visit(list) {
    for (const node of list) {
      if (node.kind !== "node") continue;
      visit(node.children);
      if (!node.ref) continue;
      if (wantRole && normalize(node.role) !== wantRole) continue;
      const ownText = node.children.filter((c) => c.kind === "text").map((c) => c.text).join(" ");
      const name = normalize(node.name);
      const haystack = normalize([node.role, node.name, node.value, ownText, node.raw.placeholder, node.raw.url].filter(Boolean).join(" "));
      if (!tokens.every((token) => haystack.includes(token))) continue;
      let score = 0;
      if (node.interactive) score += 4;
      if (name && tokens.every((token) => name.includes(token))) score += 3;
      if (name === normalize(query)) score += 3;
      if (node.raw.disabled) score -= 2;
      // Prefer deeper (more specific) elements over large containers.
      score -= Math.min(node.children.length, 20) / 20;
      results.push({ node, score });
    }
  }
  visit(snapshot.nodes);
  results.sort((a, b) => b.score - a.score);
  return {
    total: results.length,
    lines: results.slice(0, limit).map(({ node }) => {
      const where = context(node);
      return `- ${node.line}${where ? `  ⟵ in ${where}` : ""}`;
    }),
  };
}

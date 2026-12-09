// Runs in the extension's "isolated world": the web page cannot see the variables or functions here.
// Injected on demand (chrome.scripting) into tabs of the AI group; injecting again keeps the existing state.
(() => {
  // Variable name set by the service worker (changes on every extension start), so old content scripts are no longer called.
  const KEY = globalThis.__aiAgentKey || "__aiAgent";
  if (globalThis[KEY]) return;

  // Enough for very long pages (a 20,000-cell table); the server paginates the result.
  const MAX_NODES = 30_000;
  const MAX_TEXT = 1000;
  const MASK = "••••••";
  const KEYSTROKE_LIMIT = 120;
  const doc = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

  const INTERACTIVE = new Set([
    "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "slider",
    "spinbutton", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "tab", "treeitem", "listbox",
  ]);
  const NAME_FROM_CONTENT = new Set([
    "button", "link", "heading", "option", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "cell",
    "columnheader", "rowheader", "treeitem", "checkbox", "radio", "switch", "tooltip", "listitem", "row",
  ]);
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "META", "LINK", "TITLE", "BASE"]);
  const BREAK = Symbol("break");

  // ───────────── Refs: stable within a document, held via WeakRef so removed elements are not kept alive ─────────────
  let nextRef = 1;
  const refOf = new WeakMap();
  const byRef = new Map();
  function refFor(element) {
    let ref = refOf.get(element);
    if (!ref) {
      ref = `e${nextRef++}`;
      refOf.set(element, ref);
      byRef.set(ref, new WeakRef(element));
    }
    return ref;
  }

  // Match iframes to child frames: the parent frame sends a random token into each iframe, the child frame remembers the token it got.
  const probeOf = new WeakMap();
  let receivedProbe = null;
  window.addEventListener("message", (event) => {
    if (event.source === window.parent && window.parent !== window && typeof event.data?.__cbuProbe === "string") receivedProbe = event.data.__cbuProbe;
  });

  class AgentError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }

  const collapse = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
  const clip = (text, limit) => (text.length > limit ? `${text.slice(0, limit)}…` : text);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** The element's leading text, stopping at limit characters (does not read the whole subtree). */
  function textUpTo(element, limit) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let text = "";
    for (let node = walker.nextNode(); node && text.length < limit; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent && SKIP_TAGS.has(parent.tagName)) continue;
      text += ` ${node.textContent}`;
    }
    return clip(collapse(text), limit);
  }
  const parentOf = (node) => node.parentElement ?? (node.getRootNode?.() instanceof ShadowRoot ? node.getRootNode().host : null);

  function deepActiveElement() {
    let element = document.activeElement;
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    return element;
  }

  function deepElementFromPoint(x, y) {
    let element = document.elementFromPoint(x, y);
    while (element?.shadowRoot) {
      const inner = element.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === element) break;
      element = inner;
    }
    return element;
  }

  function contains(ancestor, node) {
    for (let current = node; current; current = parentOf(current)) if (current === ancestor) return true;
    return false;
  }

  // ───────────── Role, name, state ─────────────

  function implicitRole(element) {
    const tag = element.tagName;
    switch (tag) {
      case "A": case "AREA": return element.hasAttribute("href") ? "link" : null;
      case "BUTTON": case "SUMMARY": return "button";
      case "INPUT": {
        const type = (element.getAttribute("type") || "text").toLowerCase();
        if (type === "hidden") return null;
        if (["button", "submit", "reset", "image"].includes(type)) return "button";
        if (type === "checkbox") return element.getAttribute("switch") !== null ? "switch" : "checkbox";
        if (type === "radio") return "radio";
        if (type === "range") return "slider";
        if (type === "number") return "spinbutton";
        if (type === "search") return element.hasAttribute("list") ? "combobox" : "searchbox";
        if (type === "file") return "button";
        if (["color", "date", "datetime-local", "month", "time", "week"].includes(type)) return "textbox";
        return element.hasAttribute("list") ? "combobox" : "textbox";
      }
      case "TEXTAREA": return "textbox";
      case "SELECT": return element.multiple || element.size > 1 ? "listbox" : "combobox";
      case "OPTION": return "option";
      case "H1": case "H2": case "H3": case "H4": case "H5": case "H6": return "heading";
      case "IMG": return element.getAttribute("alt") === "" ? null : "img";
      case "NAV": return "navigation";
      case "MAIN": return "main";
      case "ASIDE": return "complementary";
      case "HEADER": return element.closest("article,aside,main,nav,section") ? null : "banner";
      case "FOOTER": return element.closest("article,aside,main,nav,section") ? null : "contentinfo";
      case "FORM": return element.hasAttribute("aria-label") || element.hasAttribute("aria-labelledby") || element.hasAttribute("name") ? "form" : null;
      case "SECTION": return element.hasAttribute("aria-label") || element.hasAttribute("aria-labelledby") ? "region" : null;
      case "DIALOG": return "dialog";
      case "UL": case "OL": case "MENU": return "list";
      case "LI": return "listitem";
      case "TABLE": return "table";
      case "TR": return "row";
      case "TD": return "cell";
      case "TH": return element.closest("thead") || element.getAttribute("scope") === "col" ? "columnheader" : "rowheader";
      case "P": return "paragraph";
      case "BLOCKQUOTE": return "blockquote";
      case "FIGURE": return "figure";
      case "FIELDSET": return "group";
      case "HR": return "separator";
      case "PROGRESS": return "progressbar";
      case "IFRAME": case "FRAME": return "iframe";
      case "ARTICLE": return "article";
      case "CODE": return "code";
      case "SVG": case "svg": return element.getAttribute("aria-label") || element.querySelector(":scope > title") ? "img" : null;
      default: break;
    }
    if (element.isContentEditable && !parentOf(element)?.isContentEditable) return "textbox";
    return null;
  }

  function roleOf(element) {
    const explicit = (element.getAttribute("role") || "").trim().split(/\s+/)[0];
    if (explicit && explicit !== "none" && explicit !== "presentation") return explicit;
    if (explicit === "none" || explicit === "presentation") return null;
    return implicitRole(element);
  }

  function textOfIds(ids) {
    return collapse(ids.split(/\s+/).map((id) => document.getElementById(id)?.innerText ?? document.getElementById(id)?.textContent ?? "").join(" "));
  }

  function nameOf(element, role) {
    const labelledby = element.getAttribute("aria-labelledby");
    if (labelledby) {
      const text = textOfIds(labelledby);
      if (text) return text;
    }
    const label = element.getAttribute("aria-label");
    if (label && collapse(label)) return collapse(label);
    const tag = element.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      const type = (element.getAttribute("type") || "").toLowerCase();
      if (["button", "submit", "reset"].includes(type)) return collapse(element.value || (type === "submit" ? "Submit" : type === "reset" ? "Reset" : ""));
      if (type === "image") return collapse(element.getAttribute("alt") || "Submit");
      const labels = [...(element.labels ?? [])].map((l) => collapse(l.innerText)).filter(Boolean);
      if (labels.length) return labels.join(" ");
      return collapse(element.getAttribute("title") || "");
    }
    if (tag === "IMG" || tag === "AREA") return collapse(element.getAttribute("alt") || element.getAttribute("title") || "");
    if (tag === "svg" || tag === "SVG") return collapse(element.querySelector(":scope > title")?.textContent || "");
    if (tag === "FIELDSET") return collapse(element.querySelector(":scope > legend")?.innerText || "");
    if (tag === "TABLE") return collapse(element.querySelector(":scope > caption")?.innerText || "");
    if (tag === "FIGURE") return collapse(element.querySelector(":scope > figcaption")?.innerText || "");
    if (tag === "IFRAME") return collapse(element.getAttribute("title") || element.getAttribute("name") || "");
    if (role && NAME_FROM_CONTENT.has(role)) {
      // innerText of large elements (table rows, list items with nested lists) is costly and repeats at every level:
      // read only the first ~300 characters.
      const text = element.childElementCount > 20 ? textUpTo(element, 300) : collapse(element.innerText ?? element.textContent);
      if (text) return clip(text, 300);
      const img = element.querySelector("img[alt],svg[aria-label],[aria-label]");
      if (img) return collapse(img.getAttribute("alt") || img.getAttribute("aria-label"));
    }
    return collapse(element.getAttribute("title") || "");
  }

  function isEditable(element) {
    if (!element) return false;
    if (element.tagName === "TEXTAREA") return !element.readOnly && !element.disabled;
    if (element.tagName === "INPUT") {
      const type = (element.getAttribute("type") || "text").toLowerCase();
      return !["button", "submit", "reset", "image", "checkbox", "radio", "range", "file", "hidden", "color"].includes(type)
        && !element.readOnly && !element.disabled;
    }
    return element.isContentEditable;
  }

  function isDisabled(element) {
    return element.disabled === true || element.getAttribute?.("aria-disabled") === "true";
  }

  function statesOf(element, role) {
    const states = {};
    if (role === "checkbox" || role === "radio" || role === "switch" || role === "menuitemcheckbox" || role === "menuitemradio") {
      if (element.tagName === "INPUT") {
        if (element.indeterminate) states.checked = "mixed";
        else if (element.checked) states.checked = true;
      } else {
        const aria = element.getAttribute("aria-checked");
        if (aria === "true") states.checked = true;
        else if (aria === "mixed") states.checked = "mixed";
      }
    }
    if (isDisabled(element)) states.disabled = true;
    const expanded = element.getAttribute("aria-expanded");
    if (expanded === "true") states.expanded = true;
    else if (expanded === "false") states.expanded = false;
    if (element.getAttribute("aria-selected") === "true" || (element.tagName === "OPTION" && element.selected)) states.selected = true;
    const pressed = element.getAttribute("aria-pressed");
    if (pressed === "true") states.pressed = true;
    else if (pressed === "mixed") states.pressed = "mixed";
    if (role === "heading") {
      const level = Number(element.getAttribute("aria-level") || element.tagName.slice(1));
      if (level) states.level = level;
    }
    if (element.required || element.getAttribute("aria-required") === "true") states.required = true;
    if (element.getAttribute("aria-invalid") === "true") states.invalid = true;
    if (element === deepActiveElement() && element !== document.body) states.active = true;
    return states;
  }

  function valueOf(element, role) {
    if (element.tagName === "INPUT" || element.tagName === "TEXTAREA") {
      if (element.type === "password") return element.value ? MASK : "";
      if (["textbox", "searchbox", "combobox", "spinbutton", "slider"].includes(role)) return element.value;
      return undefined;
    }
    if (element.tagName === "SELECT") return collapse([...element.selectedOptions].map((o) => o.label || o.text).join(", "));
    if (role === "textbox" && element.isContentEditable) return clip(element.innerText.replace(/\n{3,}/g, "\n\n").trim(), 2000);
    return undefined;
  }

  // ───────────── Snapshot ─────────────

  function snapshot() {
    let count = 0;
    let truncated = false;

    function childNodesOf(node) {
      if (node.shadowRoot) return [...node.shadowRoot.childNodes];
      if (node.tagName === "SLOT") {
        const assigned = node.assignedNodes({ flatten: true });
        return assigned.length ? assigned : [...node.childNodes];
      }
      return [...node.childNodes];
    }

    function walkChildren(node, out, inheritedHidden, parentCursor) {
      for (const child of childNodesOf(node)) {
        if (count >= MAX_NODES) {
          truncated = true;
          return;
        }
        if (child.nodeType === Node.TEXT_NODE) {
          if (inheritedHidden) continue;
          const text = collapse(child.textContent);
          if (text) out.push(text);
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          walkElement(child, out, inheritedHidden, parentCursor);
        }
      }
    }

    function walkElement(element, out, inheritedHidden, parentCursor) {
      if (SKIP_TAGS.has(element.tagName)) return;
      if (element.getAttribute("aria-hidden") === "true" || element.hidden && element.tagName !== "DETAILS") return;
      if (element.tagName === "INPUT" && element.type === "hidden") return;
      const style = getComputedStyle(element);
      if (style.display === "none") return;
      const hidden = inheritedHidden ? style.visibility !== "visible" : style.visibility === "hidden" || style.visibility === "collapse";
      const role = roleOf(element);
      const pointer = style.cursor === "pointer" && parentCursor !== "pointer";
      const focusable = element.tabIndex >= 0 && element.hasAttribute("tabindex");
      const clickable = element.hasAttribute("onclick");
      const block = style.display !== "inline" && style.display !== "contents" && style.display !== "inline-block";

      if (hidden || (!role && !pointer && !focusable && !clickable)) {
        if (block) out.push(BREAK);
        walkChildren(element, out, hidden, style.cursor);
        if (block) out.push(BREAK);
        return;
      }

      count++;
      const effectiveRole = role ?? "generic";
      const node = { role: effectiveRole, ref: refFor(element) };
      const name = nameOf(element, role);
      if (name) node.name = name;
      Object.assign(node, statesOf(element, effectiveRole));
      if (pointer && !INTERACTIVE.has(effectiveRole)) node.cursor = "pointer";
      if (effectiveRole === "link" && element.href) node.url = element.href;
      if (element.tagName === "IFRAME" || element.tagName === "FRAME") {
        node.frameUrl = element.src || "about:blank";
        // Token sent into this iframe (probeFrames): the child frame reports the token it got, so the server joins the right subtree.
        const probe = probeOf.get(element);
        if (probe) node.frameProbe = probe;
      }
      const placeholder = element.getAttribute("placeholder") || element.getAttribute("aria-placeholder");
      if (placeholder) node.placeholder = placeholder;
      const value = valueOf(element, effectiveRole);
      if (value !== undefined) node.text = value;

      const children = [];
      if (element.tagName === "SELECT") {
        for (const option of element.options) {
          count++;
          const item = { role: "option", ref: refFor(option), name: collapse(option.label || option.text) };
          if (option.selected) item.selected = true;
          if (option.disabled) item.disabled = true;
          children.push(item);
        }
      } else if (!["INPUT", "TEXTAREA", "IFRAME", "IMG"].includes(element.tagName) && !(effectiveRole === "textbox" && element.isContentEditable)) {
        walkChildren(element, children, false, style.cursor);
      }
      let merged = mergeText(children);
      // Button/link whose text is exactly its name: drop the repeated children.
      if (name && merged.length === 1 && typeof merged[0] === "string" && collapse(merged[0]) === name) merged = [];
      if (merged.length) node.children = merged;
      if (block) out.push(BREAK);
      out.push(node);
      if (block) out.push(BREAK);
    }

    function mergeText(items) {
      const result = [];
      let buffer = [];
      const flush = () => {
        if (buffer.length) result.push(clip(collapse(buffer.join(" ")), MAX_TEXT));
        buffer = [];
      };
      for (const item of items) {
        if (item === BREAK) flush();
        else if (typeof item === "string") buffer.push(item);
        else {
          flush();
          result.push(item);
        }
      }
      flush();
      return result;
    }

    const root = [];
    if (document.body) walkChildren(document.body, root, false, getComputedStyle(document.body).cursor);
    const tree = mergeText(root);
    if (truncated) tree.push(`… (truncated: the page has more than ${MAX_NODES} elements)`);
    return { doc, url: location.href, title: document.title, tree, frames: document.querySelectorAll("iframe,frame").length, probe: receivedProbe };
  }

  // ───────────── Finding elements ─────────────

  function isVisible(element) {
    if (!element.isConnected) return false;
    if (element.checkVisibility && !element.checkVisibility({ checkVisibilityCSS: true })) {
      return getComputedStyle(element).display === "contents";
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  }

  function describe(element) {
    const role = roleOf(element) ?? element.tagName.toLowerCase();
    const name = nameOf(element, roleOf(element));
    return `${role}${name ? ` ${JSON.stringify(clip(name, 80))}` : ""} [ref=${refFor(element)}]`;
  }

  function candidatesList(elements) {
    return elements.slice(0, 6).map((element) => {
      const rect = element.getBoundingClientRect();
      return `  - ${describe(element)} at (${Math.round(rect.x + rect.width / 2)}, ${Math.round(rect.y + rect.height / 2)})`;
    }).join("\n");
  }

  const INTERACTIVE_SELECTOR = "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=checkbox],[role=radio],[role=switch],[role=treeitem]";

  function openShadowRoots() {
    const roots = [];
    for (const element of document.querySelectorAll("*")) if (element.shadowRoot) roots.push(element.shadowRoot);
    for (let i = 0; i < roots.length; i++) for (const element of roots[i].querySelectorAll("*")) if (element.shadowRoot) roots.push(element.shadowRoot);
    return roots;
  }

  /**
   * Elements that show this text. Matches text nodes, attributes (aria-label, title, value, alt) and the full text
   * of interactive elements (buttons whose text is split across child tags). Climbs to the enclosing button/link only when
   * the text is that button/link's whole name, to avoid clicking the middle of a large container (modal, main with tabindex...).
   */
  function byText(text, exact) {
    const wanted = collapse(text).toLowerCase();
    const exactHits = new Set();
    const partialHits = new Set();
    const consider = (element, value) => {
      const normalized = collapse(value).toLowerCase();
      if (!element || !normalized) return;
      if (normalized === wanted) exactHits.add(element);
      else if (!exact && normalized.includes(wanted) && normalized.length <= wanted.length * 4 + 40) partialHits.add(element);
    };
    const roots = [document, ...openShadowRoots()];
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!parent || SKIP_TAGS.has(parent.tagName)) continue;
        if (node.textContent.length >= wanted.length) consider(parent, node.textContent);
      }
      for (const element of root.querySelectorAll("[aria-label],[title],img[alt],input[type=button],input[type=submit],input[type=reset]")) {
        consider(element, element.getAttribute("aria-label") || "");
        consider(element, element.getAttribute("title") || "");
        if (element.tagName === "IMG") consider(element, element.getAttribute("alt") || "");
        if (element.tagName === "INPUT") consider(element, element.value);
      }
      for (const element of root.querySelectorAll(INTERACTIVE_SELECTOR)) consider(element, element.innerText ?? "");
    }
    const lift = (element) => {
      const target = parentOf(element) && element.closest?.(INTERACTIVE_SELECTOR);
      if (!target || target === element) return element;
      const name = collapse(nameOf(target, roleOf(target)) || target.innerText || "").toLowerCase();
      return name === wanted || (!exact && name.includes(wanted) && name.length <= wanted.length + 40) ? target : element;
    };
    const finish = (set) => {
      const list = [...new Set([...set].slice(0, 300).map(lift))];
      return list.filter((element) => !list.some((other) => other !== element && element.contains(other)));
    };
    for (const set of [exactHits, partialHits]) {
      const visible = finish(set).filter(isVisible);
      if (visible.length) return visible;
    }
    return finish(new Set([...exactHits, ...partialHits]));
  }

  function resolve({ ref, selector, text, exact, x, y } = {}, what = "element") {
    if (ref) {
      const element = byRef.get(ref)?.deref();
      if (!element || !element.isConnected) throw new AgentError("STALE_REF", `Ref ${ref} is no longer on the page (the element was removed). Call browser_snapshot or browser_find to get a new ref.`);
      return element;
    }
    if (selector) {
      let list;
      try {
        list = [...document.querySelectorAll(selector)];
      } catch {
        throw new AgentError("INVALID_SELECTOR", `Selector ${JSON.stringify(selector)} is invalid (extension mode accepts CSS selectors only).`);
      }
      if (!list.length) throw new AgentError("NOT_FOUND", `No ${what} matches selector ${JSON.stringify(selector)}.`);
      if (list.length > 1) {
        const visible = list.filter(isVisible);
        if (visible.length === 1) return visible[0];
        throw new AgentError("AMBIGUOUS_SELECTOR", `Selector matches ${list.length} elements:\n${candidatesList(visible.length ? visible : list)}\nUse the ref of the element you want.`);
      }
      return list[0];
    }
    if (text) {
      const list = byText(text, exact);
      if (!list.length) throw new AgentError("NOT_FOUND", `No ${what} contains the text ${JSON.stringify(text)}.`);
      if (list.length > 1) throw new AgentError("AMBIGUOUS_TEXT", `Text ${JSON.stringify(text)} matches ${list.length} elements:\n${candidatesList(list)}\nUse the ref of the element you want.`);
      return list[0];
    }
    if (x !== undefined && y !== undefined) {
      const element = deepElementFromPoint(x, y);
      if (!element) throw new AgentError("NOT_FOUND", `No element at (${x}, ${y}) in the ${innerWidth}x${innerHeight} viewport.`);
      return element;
    }
    throw new AgentError("INVALID_ARGUMENTS", `Pass ref, selector, text, or x and y to pick the ${what}.`);
  }

  /** Scroll the element to the center of the viewport, pick a click point and check that no other layer covers it. */
  function pointFor(element, { checkHit = true } = {}) {
    if (!isVisible(element)) throw new AgentError("NOT_VISIBLE", `${describe(element)} is hidden. You may need to open the menu/tab that contains it, scroll to it, or wait for the page to load (browser_wait).`);
    let rect = element.getBoundingClientRect();
    if (rect.top < 0 || rect.left < 0 || rect.bottom > innerHeight || rect.right > innerWidth) {
      element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      rect = element.getBoundingClientRect();
    }
    // Slightly off-center like a human click, but within the middle 60% of the element.
    const jitter = () => (Math.random() - 0.5) * 0.6;
    const x = Math.round(Math.min(innerWidth - 1, Math.max(0, rect.left + rect.width * (0.5 + jitter() * 0.5))));
    const y = Math.round(Math.min(innerHeight - 1, Math.max(0, rect.top + rect.height * (0.5 + jitter() * 0.5))));
    const hit = deepElementFromPoint(x, y);
    if (checkHit && hit && !contains(element, hit) && !contains(hit, element)) {
      throw new AgentError("OBSTRUCTED", `${describe(element)} is covered by ${describe(hit)}. Close the overlay (browser_press Escape or click its close button), scroll to the element, or check browser_screenshot.`);
    }
    return { x, y, hit: hit && contains(element, hit) ? hit : element };
  }

  // ───────────── Synthetic mouse/keyboard events (isTrusted = false) ─────────────

  const isMac = /Mac/.test(navigator.platform);
  function modifierFlags(modifiers = []) {
    const set = new Set(modifiers.map((m) => (m === "ControlOrMeta" ? (isMac ? "Meta" : "Control") : m)));
    return { altKey: set.has("Alt"), ctrlKey: set.has("Control"), metaKey: set.has("Meta"), shiftKey: set.has("Shift") };
  }

  function mouse(target, type, x, y, init = {}) {
    const base = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, screenX: x + screenX, screenY: y + screenY, view: window, ...init };
    const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
    const extra = type.startsWith("pointer") ? { pointerId: 1, pointerType: "mouse", isPrimary: true, width: 1, height: 1, pressure: type === "pointerdown" ? 0.5 : 0 } : {};
    if (type === "mouseenter" || type === "mouseleave" || type === "pointerenter" || type === "pointerleave") base.bubbles = false;
    return target.dispatchEvent(new Ctor(type, { ...base, ...extra }));
  }

  let hovered = null;
  function moveTo(target, x, y, flags) {
    if (hovered !== target) {
      if (hovered?.isConnected) {
        mouse(hovered, "pointerout", x, y, flags);
        mouse(hovered, "mouseout", x, y, flags);
      }
      mouse(target, "pointerover", x, y, flags);
      mouse(target, "pointerenter", x, y, flags);
      mouse(target, "mouseover", x, y, flags);
      mouse(target, "mouseenter", x, y, flags);
      hovered = target;
    }
    mouse(target, "pointermove", x, y, flags);
    mouse(target, "mousemove", x, y, flags);
  }

  const FOCUSABLE = "a[href],button,input,select,textarea,summary,iframe,[tabindex],[contenteditable=''],[contenteditable=true]";

  // target=_blank during a click: intercept it so the background opens the new tab directly in the AI group (avoids the popup blocker).
  let pendingOpen = null;
  window.addEventListener("click", (event) => {
    if (!pendingOpen || event.defaultPrevented) return;
    const anchor = event.composedPath().find((node) => node instanceof HTMLAnchorElement && node.href);
    // http/https links only: a page must not use target=_blank links to make the AI open file:// or chrome://.
    if (anchor && /^https?:/i.test(anchor.href) && (anchor.target === "_blank" || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      pendingOpen.url = anchor.href;
    }
  });

  function syntheticClick(element, { x, y, hit }, { button = "left", clickCount = 1, modifiers = [] } = {}) {
    const flags = modifierFlags(modifiers);
    const code = { left: 0, middle: 1, right: 2 }[button];
    const buttons = { left: 1, middle: 4, right: 2 }[button];
    const target = hit ?? element;
    moveTo(target, x, y, flags);
    pendingOpen = {};
    try {
      for (let count = 1; count <= clickCount; count++) {
        mouse(target, "pointerdown", x, y, { ...flags, button: code, buttons, detail: count });
        const allowed = mouse(target, "mousedown", x, y, { ...flags, button: code, buttons, detail: count });
        if (allowed && count === 1) {
          const focusTarget = target.closest?.(FOCUSABLE);
          if (focusTarget && focusTarget !== deepActiveElement()) focusTarget.focus({ preventScroll: true });
          else if (!focusTarget) deepActiveElement()?.blur?.();
        }
        mouse(target, "pointerup", x, y, { ...flags, button: code, buttons: 0, detail: count });
        mouse(target, "mouseup", x, y, { ...flags, button: code, buttons: 0, detail: count });
        if (button === "left") mouse(target, "click", x, y, { ...flags, button: 0, buttons: 0, detail: count });
        else if (button === "middle") mouse(target, "auxclick", x, y, { ...flags, button: 1, buttons: 0, detail: count });
      }
      if (button === "right") mouse(target, "contextmenu", x, y, { ...flags, button: 2, buttons: 0 });
      if (clickCount === 2 && button === "left") mouse(target, "dblclick", x, y, { ...flags, button: 0, buttons: 0, detail: 2 });
      return pendingOpen.url ?? null;
    } finally {
      pendingOpen = null;
    }
  }

  const KEYS = {
    Enter: { code: "Enter", keyCode: 13 }, Tab: { code: "Tab", keyCode: 9 }, Escape: { code: "Escape", keyCode: 27 },
    Backspace: { code: "Backspace", keyCode: 8 }, Delete: { code: "Delete", keyCode: 46 }, " ": { code: "Space", keyCode: 32 },
    ArrowUp: { code: "ArrowUp", keyCode: 38 }, ArrowDown: { code: "ArrowDown", keyCode: 40 }, ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
    ArrowRight: { code: "ArrowRight", keyCode: 39 }, Home: { code: "Home", keyCode: 36 }, End: { code: "End", keyCode: 35 },
    PageUp: { code: "PageUp", keyCode: 33 }, PageDown: { code: "PageDown", keyCode: 34 },
  };

  function keyInfo(key) {
    if (KEYS[key]) return { key, ...KEYS[key] };
    if (key === "Space") return { key: " ", ...KEYS[" "] };
    if (key.length === 1) {
      const upper = key.toUpperCase();
      const code = /[A-Z]/.test(upper) ? `Key${upper}` : /\d/.test(key) ? `Digit${key}` : "";
      return { key, code, keyCode: upper.charCodeAt(0) };
    }
    return { key, code: key, keyCode: 0 };
  }

  function keyEvent(target, type, info, flags) {
    return target.dispatchEvent(new KeyboardEvent(type, {
      bubbles: true, cancelable: true, composed: true, key: info.key, code: info.code, keyCode: info.keyCode, which: info.keyCode,
      charCode: type === "keypress" ? info.key.charCodeAt(0) : 0, view: window, ...flags,
    }));
  }

  function tabbables() {
    return [...document.querySelectorAll(FOCUSABLE)].filter((element) => element.tabIndex >= 0 && !element.disabled && isVisible(element));
  }

  function insertText(text) {
    const active = deepActiveElement();
    if (document.execCommand("insertText", false, text)) return;
    // Fallback: set the value through the native setter so React/Vue see the change.
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
      const proto = active.tagName === "INPUT" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
      const start = active.selectionStart ?? active.value.length;
      const end = active.selectionEnd ?? active.value.length;
      setter.call(active, active.value.slice(0, start) + text + active.value.slice(end));
      active.setSelectionRange?.(start + text.length, start + text.length);
      active.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
    } else {
      throw new AgentError("NOT_EDITABLE", "Could not insert text into the focused element.");
    }
  }

  /** Press a key (optionally with modifiers) and perform the default action that synthetic events do not trigger. */
  function pressKey(combo) {
    const parts = combo.split("+");
    const key = parts.pop() || "+";
    const flags = modifierFlags(parts);
    const info = keyInfo(key);
    const target = deepActiveElement() ?? document.body;
    const allowed = keyEvent(target, "keydown", info, flags);
    const printable = info.key.length === 1 && !flags.ctrlKey && !flags.metaKey && !flags.altKey;
    if (allowed && (printable || info.key === "Enter")) keyEvent(target, "keypress", info, flags);
    if (allowed) {
      const command = flags.ctrlKey || flags.metaKey;
      if (command && info.key.toLowerCase() === "a") {
        if (isEditable(target)) document.execCommand("selectAll");
        else document.getSelection()?.selectAllChildren(document.body);
      } else if (info.key === "Enter") {
        if (target.tagName === "TEXTAREA" || target.isContentEditable) {
          document.execCommand(target.isContentEditable && !flags.shiftKey ? "insertParagraph" : "insertLineBreak") || insertText("\n");
        } else if (target.tagName === "INPUT" && target.form) {
          const submit = target.form.querySelector("button:not([type]),button[type=submit],input[type=submit]");
          if (submit) submit.click();
          else target.form.requestSubmit();
        } else if (target.matches?.("a[href],button,[role=button],[role=link]")) {
          target.click();
        }
      } else if (info.key === " " && target.matches?.("button,[role=button],input[type=checkbox],input[type=radio],[role=checkbox],[role=switch]")) {
        target.click();
      } else if (info.key === "Tab") {
        const list = tabbables();
        const index = list.indexOf(target);
        const next = list[(index + (flags.shiftKey ? -1 : 1) + list.length) % list.length];
        next?.focus();
      } else if (info.key === "Backspace" && isEditable(target)) {
        document.execCommand("delete");
      } else if (info.key === "Delete" && isEditable(target)) {
        document.execCommand("forwardDelete");
      } else if ((info.key === "ArrowDown" || info.key === "ArrowUp") && target.tagName === "SELECT") {
        const next = target.selectedIndex + (info.key === "ArrowDown" ? 1 : -1);
        if (next >= 0 && next < target.options.length) {
          target.selectedIndex = next;
          target.dispatchEvent(new Event("input", { bubbles: true }));
          target.dispatchEvent(new Event("change", { bubbles: true }));
        }
      } else if (printable && isEditable(target)) {
        insertText(info.key);
      }
    }
    keyEvent(target, "keyup", info, flags);
  }

  function placeCaretAtEnd(element) {
    if (element.tagName === "INPUT" || element.tagName === "TEXTAREA") {
      try {
        element.setSelectionRange(element.value.length, element.value.length);
      } catch { /* type=email/number do not support selection */ }
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function selectAllIn(element) {
    if (element.tagName === "INPUT" || element.tagName === "TEXTAREA") element.select();
    else {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }

  function editableTarget(element) {
    if (isEditable(element)) return element;
    const inner = element.querySelector?.("input,textarea,[contenteditable=''],[contenteditable=true]");
    if (inner && isEditable(inner)) return inner;
    throw new AgentError("NOT_EDITABLE", `${describe(element)} is not editable. Pick an input field (textbox/combobox) from the snapshot.`);
  }

  function focusForTyping(element) {
    const point = pointFor(element, { checkHit: false });
    syntheticClick(element, point, {});
    if (deepActiveElement() !== element) element.focus();
    placeCaretAtEnd(element);
  }

  const shown = (element) => (element.type === "password" ? MASK : clip(element.value ?? element.innerText ?? "", 200));
  // Typing rhythm follows a log-normal distribution, median ~90ms.
  const keystrokeDelay = () => Math.min(400, Math.max(25, Math.exp(Math.log(90) + 0.45 * (Math.sqrt(-2 * Math.log(Math.random() || 1e-9)) * Math.cos(2 * Math.PI * Math.random())))));

  async function typeText(target, { text, clear, submit, slowly, paste }) {
    const element = editableTarget(target ? resolve(target) : deepActiveElement() ?? document.body);
    if (isDisabled(element)) throw new AgentError("DISABLED", `${describe(element)} is disabled.`);
    if (target || deepActiveElement() !== element) focusForTyping(element);
    if (clear) {
      selectAllIn(element);
      document.execCommand("delete");
    } else {
      placeCaretAtEnd(element);
    }
    const perKey = !paste && (slowly || text.length <= KEYSTROKE_LIMIT);
    if (perKey) {
      for (const char of text) {
        // Single-line inputs do not take line breaks (Enter there submits the form): skip newline characters.
        if (char === "\n") {
          if (element.tagName !== "INPUT") pressKey("Shift+Enter");
        }
        else pressKey(char);
        await sleep(keystrokeDelay());
      }
    } else if (text) {
      insertText(element.tagName === "INPUT" ? text.replace(/\r?\n/g, " ") : text);
    }
    if (submit) pressKey("Enter");
    return `Entered ${text.length} characters ${perKey ? "(typed key by key)" : "(inserted at once)"} into ${describe(element)}${submit ? " and pressed Enter" : ""}. Current value: ${JSON.stringify(shown(element))}`;
  }

  async function fill(field) {
    const element = resolve(field);
    if (element.tagName === "SELECT") {
      const wanted = field.values ?? [field.value ?? ""];
      const options = [...element.options];
      const chosen = wanted.map((value) => {
        const option = options.find((o) => collapse(o.label || o.text) === collapse(value)) ?? options.find((o) => o.value === value)
          ?? options.find((o) => collapse(o.label || o.text).toLowerCase().includes(collapse(value).toLowerCase()));
        if (!option) throw new AgentError("NOT_FOUND", `No option ${JSON.stringify(value)} in ${describe(element)}. Options: ${options.slice(0, 20).map((o) => JSON.stringify(collapse(o.label || o.text))).join(", ")}`);
        return option;
      });
      for (const option of options) option.selected = chosen.includes(option);
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
      return `${describe(element)} = ${chosen.map((o) => JSON.stringify(collapse(o.label || o.text))).join(", ")}`;
    }
    const role = roleOf(element);
    if (["checkbox", "radio", "switch"].includes(role)) {
      const desired = String(field.value).toLowerCase() === "true";
      const current = element.tagName === "INPUT" ? element.checked : element.getAttribute("aria-checked") === "true";
      // Real-event mode: return the click point so the server clicks with the real mouse, then calls fill again to verify.
      if (current !== desired && field.trusted) {
        const { x, y } = pointFor(element);
        return { click: { x, y }, label: describe(element) };
      }
      if (current !== desired) syntheticClick(element, pointFor(element), {});
      const now = element.tagName === "INPUT" ? element.checked : element.getAttribute("aria-checked") === "true";
      if (now !== desired) throw new AgentError("NOT_CHANGED", `Clicked ${describe(element)} but its state is still ${now}.`);
      return `${describe(element)} = ${desired}`;
    }
    if (element.tagName === "INPUT" && element.type === "file") {
      throw new AgentError("NOT_SUPPORTED", "browser_fill_form cannot set file inputs. Use browser_upload with the ref of this field.");
    }
    const editable = editableTarget(element);
    focusForTyping(editable);
    selectAllIn(editable);
    if (field.value) insertText(field.value);
    else document.execCommand("delete");
    return `${describe(editable)} = ${JSON.stringify(shown(editable))}`;
  }

  function scrollable(element) {
    for (let current = element; current && current !== document.documentElement; current = parentOf(current)) {
      const style = getComputedStyle(current);
      if (/(auto|scroll|overlay)/.test(style.overflowY) && current.scrollHeight > current.clientHeight + 1) return current;
    }
    return null;
  }

  function scroll({ deltaY, deltaX = 0, to, ref, selector }) {
    if ((ref || selector) && deltaY === undefined && !to) {
      const element = resolve({ ref, selector });
      element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      return `Scrolled to ${describe(element)}.`;
    }
    let container;
    if (ref || selector) container = scrollable(resolve({ ref, selector })) ?? resolve({ ref, selector });
    else {
      const root = document.scrollingElement || document.documentElement;
      container = root.scrollHeight > innerHeight + 1 ? null : scrollable(deepElementFromPoint(innerWidth / 2, innerHeight / 2));
    }
    const target = container ?? window;
    if (to === "top") target.scrollTo({ top: 0, behavior: "instant" });
    else if (to === "bottom") target.scrollTo({ top: (container ?? document.scrollingElement ?? document.documentElement).scrollHeight, behavior: "instant" });
    else target.scrollBy({ top: deltaY ?? 600, left: deltaX, behavior: "instant" });
    const box = container ?? document.scrollingElement ?? document.documentElement;
    const where = container ? `scroll area ${describe(container)}` : "page";
    return `Scrolled ${where}: y=${Math.round(box.scrollTop)}/${Math.max(0, box.scrollHeight - box.clientHeight)}.`;
  }

  function info() {
    const root = document.scrollingElement || document.documentElement;
    return {
      doc, url: location.href, title: document.title, width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
      scrollX: Math.round(scrollX), scrollY: Math.round(scrollY), pageHeight: root.scrollHeight, frames: document.querySelectorAll("iframe,frame").length,
      hidden: document.visibilityState === "hidden",
    };
  }

  /** Wait until the DOM has not changed for idle ms (at most max ms). */
  function quiet({ idle = 350, max = 3000 } = {}) {
    return new Promise((resolve) => {
      const started = performance.now();
      let timer;
      const observer = new MutationObserver(() => {
        clearTimeout(timer);
        if (performance.now() - started > max) finish();
        else timer = setTimeout(finish, idle);
      });
      function finish() {
        observer.disconnect();
        clearTimeout(timer);
        clearTimeout(cap);
        resolve(Math.round(performance.now() - started));
      }
      const cap = setTimeout(finish, max);
      observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      timer = setTimeout(finish, idle);
    });
  }

  function check({ text, textGone, ref, selector, state = "visible" }) {
    const body = document.body?.innerText ?? "";
    if (text) return body.includes(text);
    if (textGone) return !body.includes(textGone);
    let element = null;
    try {
      element = resolve({ ref, selector });
    } catch (error) {
      if (!["STALE_REF", "NOT_FOUND"].includes(error.code)) throw error;
    }
    if (state === "attached") return Boolean(element);
    if (state === "detached") return !element;
    if (state === "hidden") return !element || !isVisible(element);
    return Boolean(element && isVisible(element));
  }

  const methods = {
    info,
    snapshot,
    quiet,
    check,
    text({ ref, selector }) {
      if (ref || selector) {
        const element = resolve({ ref, selector });
        return { text: element.innerText ?? element.textContent ?? "", label: describe(element) };
      }
      return { text: document.body?.innerText ?? "" };
    },
    point(target) {
      const element = resolve(target);
      if (isDisabled(element)) throw new AgentError("DISABLED", `${describe(element)} is disabled. Check required fields or other conditions on the page.`);
      const { x, y } = pointFor(element);
      return { x, y, label: describe(element) };
    },
    rect(target) {
      const element = resolve(target);
      element.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, label: describe(element) };
    },
    click(target, options) {
      const element = resolve(target);
      if (isDisabled(element)) throw new AgentError("DISABLED", `${describe(element)} is disabled. Check required fields or other conditions on the page.`);
      const point = target.x !== undefined && !target.ref && !target.selector && !target.text
        ? { x: target.x, y: target.y, hit: element }
        : pointFor(element);
      const openUrl = syntheticClick(element, point, options);
      return { label: describe(element), x: point.x, y: point.y, openUrl };
    },
    hover(target) {
      const element = resolve(target);
      const point = target.x !== undefined && !target.ref ? { x: target.x, y: target.y, hit: element } : pointFor(element, { checkHit: false });
      moveTo(point.hit ?? element, point.x, point.y, {});
      return { label: describe(element), x: point.x, y: point.y };
    },
    /** Focus the input for typing with real events; report whether it accepts line breaks. */
    focus(target, { clear = false } = {}) {
      const element = target ? editableTarget(resolve(target)) : deepActiveElement();
      if (!element || !isEditable(element)) throw new AgentError("NOT_EDITABLE", "No input field has focus. Pass the ref of the field to type into.");
      if (isDisabled(element)) throw new AgentError("DISABLED", `${describe(element)} is disabled.`);
      // The server already clicked the field for real: focus it by script only if it does not have focus.
      if (target && deepActiveElement() !== element) focusForTyping(element);
      if (clear) {
        selectAllIn(element);
        document.execCommand("delete");
      } else {
        placeCaretAtEnd(element);
      }
      return { label: describe(element), multiline: element.tagName === "TEXTAREA" || element.isContentEditable, value: shown(element) };
    },
    probeFrames() {
      let count = 0;
      for (const root of [document, ...openShadowRoots()]) {
        for (const element of root.querySelectorAll("iframe,frame")) {
          const nonce = `${doc}-${Math.random().toString(36).slice(2, 10)}`;
          probeOf.set(element, nonce);
          try {
            element.contentWindow?.postMessage({ __cbuProbe: nonce }, "*");
            count++;
          } catch { /* frame was removed */ }
        }
      }
      return count;
    },
    focusElement(target) {
      const element = resolve(target);
      element.focus();
      return describe(element);
    },
    /** Current value of the input (after typing with real events). */
    value(target) {
      const element = target ? editableTarget(resolve(target)) : deepActiveElement();
      return element ? { label: describe(element), value: shown(element) } : null;
    },
    type: (target, args) => typeText(target, args),
    press({ key, repeat = 1, ref, selector }) {
      if (ref || selector) {
        const element = resolve({ ref, selector });
        element.focus();
      }
      for (let i = 0; i < repeat; i++) pressKey(key);
      const active = deepActiveElement();
      return `Pressed ${key}${repeat > 1 ? ` x${repeat}` : ""}${active && active !== document.body ? ` (focus: ${describe(active)})` : ""}.`;
    },
    fill,
    scroll,
    /** Temporarily mark an element so the debugger/MAIN world can find it (file upload, evaluate with ref). */
    mark(target) {
      const element = resolve(target);
      const nonce = Math.random().toString(36).slice(2);
      element.setAttribute("data-ai-mark", nonce);
      return { nonce, label: describe(element), fileInput: element instanceof HTMLInputElement && element.type === "file", multiple: Boolean(element.multiple) };
    },
    unmark({ nonce }) {
      document.querySelector(`[data-ai-mark="${nonce}"]`)?.removeAttribute("data-ai-mark");
      return true;
    },
    /** The page's only file input (hidden ones included), for uploads without a ref. */
    fileInput() {
      const inputs = [...document.querySelectorAll('input[type="file"]')];
      if (!inputs.length) throw new AgentError("NOT_FOUND", "The page has no file input <input type=file>. Pass the ref of the Upload/Select files button so the MCP server can click it and choose the files.");
      if (inputs.length > 1) throw new AgentError("AMBIGUOUS_SELECTOR", `The page has ${inputs.length} file inputs:\n${candidatesList(inputs)}\nPass the ref of the one to use.`);
      return methods.mark({ ref: refFor(inputs[0]) });
    },
    /** Position of the iframe's content box (to convert iframe coordinates to main-frame coordinates). */
    /** Position of the iframe's content box in this frame (scrolls the iframe into view if needed, accounts for border and padding). */
    frameBox(target) {
      const element = resolve(target);
      let rect = element.getBoundingClientRect();
      if (rect.top < 0 || rect.left < 0 || rect.bottom > innerHeight || rect.right > innerWidth) {
        element.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
        rect = element.getBoundingClientRect();
      }
      const style = getComputedStyle(element);
      return { x: rect.x + element.clientLeft + parseFloat(style.paddingLeft || "0"), y: rect.y + element.clientTop + parseFloat(style.paddingTop || "0") };
    },
  };

  globalThis[KEY] = {
    doc,
    async call(method, args, expectDoc) {
      try {
        if (expectDoc && expectDoc !== doc) throw new AgentError("STALE_REF", "The ref belongs to a previous page; the page has navigated. Call browser_snapshot or browser_find to get a new ref.");
        const handler = methods[method];
        if (!handler) throw new AgentError("UNKNOWN_METHOD", `Unknown action ${method}.`);
        return { ok: true, value: await handler(...(args ?? [])) };
      } catch (error) {
        return { ok: false, code: error.code ?? "PAGE_ERROR", message: String(error?.message ?? error) };
      }
    },
  };
})();

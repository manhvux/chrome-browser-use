// End-to-end: Chrome for Testing (supports --load-extension) + extension + native host + MCP server.
// Set CHROME_TEST_BINARY to Chrome for Testing/Chromium; by default the build downloaded by Playwright in ~/Library/Caches/ms-playwright is used.
// HEADFUL=1 shows the window.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Bridge } from "../src/bridge/bridge.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSION = path.join(ROOT, "extension");

function findChrome() {
  if (process.env.CHROME_TEST_BINARY) return process.env.CHROME_TEST_BINARY;
  // Chrome for Testing as downloaded by `npx playwright install chromium`.
  const cache = process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Caches", "ms-playwright")
    : process.platform === "win32"
      ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "ms-playwright")
      : path.join(os.homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) return null;
  const builds = {
    darwin: [["chrome-mac-arm64"], ["chrome-mac"], ["chrome-mac-x64"]].map(([arch]) => [arch, "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"]),
    win32: [["chrome-win64", "chrome.exe"], ["chrome-win", "chrome.exe"]],
    linux: [["chrome-linux64", "chrome"], ["chrome-linux", "chrome"]],
  }[process.platform] ?? [];
  for (const dir of readdirSync(cache).filter((name) => /^chromium-\d+$/.test(name)).sort().reverse()) {
    for (const parts of builds) {
      const candidate = path.join(cache, dir, ...parts);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

const CHROME = findChrome();

function page(body, title = "MCP extension test") {
  return `<!doctype html><meta charset="utf-8"><title>${title}</title>${body}`;
}

async function startSites() {
  const uploads = [];
  const frame = createServer((request, response) => {
    if (request.url === "/go") {
      response.writeHead(302, { Location: "/frame" });
      response.end();
      return;
    }
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    if (request.url === "/other") return response.end(page(`<button>Other</button><button>Button two</button><button>Button three</button><button>Button four</button>`, "Other"));
    response.end(page(`<button onclick="this.textContent='Frame clicked'">Frame action</button>`, "Frame"));
  });
  await new Promise((resolve) => frame.listen(0, "127.0.0.1", resolve));
  // Different origin from the main page (localhost vs 127.0.0.1) to test a cross-origin iframe.
  // Goes through a 302 redirect: the frame URL differs from the iframe src.
  const frameUrl = `http://localhost:${frame.address().port}/go`;
  const frameOther = `http://localhost:${frame.address().port}/other`;
  const site = createServer((request, response) => {
    if (request.url === "/report.csv") {
      response.writeHead(200, { "Content-Type": "text/csv", "Content-Disposition": 'attachment; filename="report.csv"' });
      response.end("a,b\n1,2\n");
      return;
    }
    if (request.url === "/upload" && request.method === "POST") {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        uploads.push(Buffer.concat(chunks));
        response.end("ok");
      });
      return;
    }
    if (request.url === "/api/ping") {
      response.writeHead(404, { "Content-Type": "application/json" });
      response.end('{"error":"missing"}');
      return;
    }
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    if (request.url === "/next") return response.end(page(`<h1>Page two</h1><a href="/">Back to the first page</a>`, "Next"));
    if (request.url === "/login" && request.method === "POST") {
      request.resume();
      response.end(page(`<h1>Signed in</h1>`, "Login"));
      return;
    }
    if (request.url === "/popup") return response.end(page(`<h1>Popup window</h1><button onclick="document.querySelector('h1').textContent='Popup OK'">Confirm popup</button>`, "Popup"));
    if (request.url === "/tricky") {
      return response.end(page(`
        <main tabindex="-1"><p>Hello world</p><div style="height:200px"></div>
          <button onclick="document.getElementById('hit').textContent='clicked Delete by mistake'">Delete</button></main>
        <p id="hit">not clicked</p>
        <button onclick="document.getElementById('hit').textContent='isTrusted='+event.isTrusted">Check click</button>
        <input aria-label="Single line">
        <a href="file:///etc/hosts" target="_blank">Open file</a>
        <button onclick="window.open('/popup', 'p', 'width=500,height=400')">Open popup</button>
        <button onclick="alert('Hello there')">Show alert</button>
        <form method="post" action="/login"><input name="user" aria-label="User" value="manh"><input name="password" type="password" aria-label="Pass" value="fake-secret-123"><button>Sign in</button></form>
        <a href="/report.csv" target="_blank">Download in new tab</a>`, "Tricky"));
    }
    response.end(page(`
      <h1>Hello</h1>
      <label>Name <input id="name"></label>
      <input type="password" aria-label="Password" value="fake-password-for-testing">
      <select aria-label="Color"><option>Red</option><option>Blue</option></select>
      <label><input type="checkbox"> I agree</label>
      <button onclick="document.getElementById('out').textContent='Saved: '+document.getElementById('name').value">Save</button>
      <button onclick="document.getElementById('out').textContent=confirm('Really delete?')?'Deleted':'Not deleted'">Remove</button>
      <div contenteditable="true" role="textbox" aria-label="Compose"></div>
      <p id="out"></p>
      <input type="file" id="file" onchange="send(this.files[0])">
      <button onclick="pick()">Chọn ảnh</button>
      <a href="/report.csv">Download report</a>
      <ul id="list"><li draggable="true" id="a">Item A</li><li id="b" ondragover="event.preventDefault()" ondrop="document.getElementById('out').textContent='Dropped: '+event.dataTransfer.getData('text')">Drop zone</li></ul>
      <a href="/next">Next page</a>
      <a href="/next" target="_blank">Open in new tab</a>
      <iframe src="${frameUrl}" title="Child frame"></iframe>
      <script>
        document.getElementById('a').addEventListener('dragstart', (e) => e.dataTransfer.setData('text', 'A'));
        async function send(file) {
          await fetch('/upload', { method: 'POST', body: file });
          const p = document.createElement('p'); p.className = 'uploaded'; p.textContent = 'Uploaded ' + file.name; document.body.append(p);
        }
        function pick() {
          const input = document.createElement('input'); input.type = 'file'; input.hidden = true;
          input.onchange = () => send(input.files[0]); document.body.append(input); input.click();
        }
        console.error('test error');
      </script>`));
  });
  await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
  return { base: `http://127.0.0.1:${site.address().port}`, uploads, frameOther, close: () => { site.close(); frame.close(); } };
}

const refIn = (text, pattern) => {
  const line = text.split("\n").find((entry) => pattern.test(entry));
  const ref = line?.match(/\[ref=([^\]]+)\]/)?.[1];
  assert.ok(ref, `No ref matching ${pattern} in:\n${text}`);
  return ref;
};

test("MCP drives the AI tab group of a real Chrome profile through the extension", { skip: !CHROME && "Chrome for Testing not found", timeout: 180_000 }, async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "chrome-mcp-ext-"));
  const profile = path.join(tmp, "profile");
  const data = path.join(tmp, "data");
  const env = { ...process.env, CHROME_MCP_DATA_DIR: data, CHROME_MCP_LAUNCHER: "off" };
  execFileSync(process.execPath, [path.join(ROOT, "bin", "chrome-browser-use.mjs"), "install", "--user-data-dir", profile], { env, stdio: "ignore" });
  const id = execFileSync(process.execPath, [path.join(ROOT, "bin", "chrome-browser-use.mjs"), "status", "--user-data-dir", profile], { env, encoding: "utf8" }).match(/Extension id: (\w+)/)[1];
  // Turn on "Allow access to file URLs" as a user would in chrome://extensions (needed for upload).
  await mkdir(path.join(profile, "Default"), { recursive: true });
  // Download into the test's temp folder, not the ~/Downloads of whoever runs the test.
  const downloads = path.join(tmp, "downloads");
  await mkdir(downloads, { recursive: true });
  await writeFile(path.join(profile, "Default", "Preferences"), JSON.stringify({
    extensions: { settings: { [id]: { newAllowFileAccess: true } } },
    download: { default_directory: downloads, prompt_for_download: false, directory_upgrade: true },
    savefile: { default_directory: downloads },
  }));

  const sites = await startSites();
  const chrome = spawn(CHROME, [
    ...(process.env.HEADFUL ? [] : ["--headless=new"]), `--user-data-dir=${profile}`, `--load-extension=${EXTENSION}`,
    `--disable-extensions-except=${EXTENSION}`, "--no-first-run", "--no-default-browser-check", "--window-size=1280,900", "about:blank",
  ], { stdio: "ignore" });
  t.after(async () => {
    chrome.kill();
    sites.close();
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  });

  const hubs = path.join(data, "ext-bridge", "hubs");
  for (const started = Date.now(); Date.now() - started < 30_000;) {
    if ((await readdir(hubs).catch(() => [])).some((name) => name.endsWith(".json"))) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const [hubFile] = (await readdir(hubs)).filter((name) => name.endsWith(".json"));
  const hub = JSON.parse(await readFile(path.join(hubs, hubFile), "utf8"));
  assert.equal((await stat(path.join(hubs, hubFile))).mode & 0o077, 0, "the port/token file is readable by its owner only");

  const client = new Client({ name: "extension-test", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "src", "mcp-server.mjs")], env, stderr: "ignore" }));
  t.after(() => client.close().catch(() => {}));
  const call = async (name, args = {}, { error = false } = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = result.content.filter((item) => item.type === "text").map((item) => item.text).join("\n");
    assert.equal(Boolean(result.isError), error, `${name}: ${text}`);
    return { text, result };
  };

  await t.test("native host reports the extension and its file access", async () => {
    const bridge = await Bridge.open(hub);
    try {
      const status = await bridge.call("status");
      assert.equal(status.profileId, hub.profileId);
      assert.equal(status.fileAccess, true);
    } finally {
      bridge.close();
    }
  });

  await t.test("profile chosen by name, page opened in the AI group", async () => {
    const wrong = await call("browser_open", { profile: "no-such-profile" }, { error: true });
    assert.match(wrong.text, /Profile "no-such-profile" is not connected/);
    const { text } = await call("browser_open", { profile: hub.name, url: sites.base });
    assert.match(text, /Tabs in the AI group:\n0\. \[t\d+\] MCP extension test/);
    assert.match(text, /textbox "Password" \[ref=d\d+-e\d+\]: "••••••"/);
    assert.doesNotMatch(text, /fake-password-for-testing/);
    assert.match(text, /button "Frame action" \[ref=d\d+-f\d+e\d+\]/, "the cross-origin iframe is in the snapshot");
  });

  await t.test("typing, forms, clicks and diffs", async () => {
    const { text } = await call("browser_snapshot");
    // Vietnamese text on purpose: checks Unicode typing.
    await call("browser_type", { ref: refIn(text, /textbox "Name"/), text: "Mạnh thử" });
    const form = await call("browser_fill_form", { fields: [{ ref: refIn(text, /combobox "Color"/), value: "Blue" }, { ref: refIn(text, /checkbox "I agree"/), value: "true" }] });
    assert.match(form.text, /combobox "Color".*: "Blue"/);
    assert.match(form.text, /checkbox "I agree".*\[checked\]/);
    const saved = await call("browser_click", { text: "Save", exact: true });
    assert.match(saved.text, /\+ text: "Saved: Mạnh thử"/);
    const editor = await call("browser_type", { ref: refIn(text, /textbox "Compose"/), text: "Line one\nLine two" });
    assert.match(editor.text, /Line one\\nLine two/);
    const trusted = await call("browser_click", { text: "Save", exact: true, trusted: true });
    assert.match(trusted.text, /real event/);
  });

  await t.test("iframe element by ref (after a redirect), stale after the iframe navigates", async () => {
    const snap = await call("browser_snapshot");
    assert.match(snap.text, /iframe "Child frame" \[ref=d\d+-e\d+\]\n\s+- button "Frame action" \[ref=d\d+-f\d+e\d+\]/, "the subtree sits under the right iframe node");
    const ref = refIn(snap.text, /Frame action/);
    const clicked = await call("browser_click", { ref });
    assert.match(clicked.text, /Frame clicked/);
    await call("browser_evaluate", { code: `document.querySelector('iframe').src = ${JSON.stringify(sites.frameOther)}` });
    await call("browser_wait", { ms: 800 });
    await call("browser_snapshot");
    const stale = await call("browser_click", { ref }, { error: true });
    assert.match(stale.text, /previous page|no longer|STALE|iframe/i);
    const bare = await call("browser_click", { ref: "e1" }, { error: true });
    assert.match(bare.text, /missing its page prefix/);
  });

  await t.test("dialog handled only when armed first", async () => {
    await call("browser_dialog", { accept: true });
    const { text } = await call("browser_click", { text: "Remove", exact: true });
    assert.match(text, /confirm dialog "Really delete\?" → accepted/);
    assert.match(text, /Deleted/);
  });

  await t.test("upload through a file input and through a button", async () => {
    const file = path.join(os.homedir(), `.chrome-mcp-test-${process.pid}.txt`);
    const visible = path.join(tmp, "photo.txt");
    await writeFile(visible, "hello");
    const hidden = await call("browser_upload", { files: [file] }, { error: true });
    assert.match(hidden.text, /hidden file|Regular file not found/);
    const direct = await call("browser_upload", { files: [visible] }, { error: true });
    assert.match(direct.text, /outside the folders allowed/, "tmp is outside the home folder");
    const upload = path.join(data, "uploads", "photo.txt");
    await mkdir(path.dirname(upload), { recursive: true });
    await writeFile(upload, "hello");
    await call("browser_upload", { files: ["photo.txt"] });
    await call("browser_wait", { text: "Uploaded photo.txt" });
    // The button label is Vietnamese on purpose: browser_find must ignore diacritics ("chon anh" finds "Chọn ảnh").
    const { text } = await call("browser_find", { query: "chon anh" });
    await call("browser_upload", { files: ["photo.txt"], ref: refIn(text, /button "Chọn ảnh"/) });
    await call("browser_wait", { text: "Uploaded photo.txt" });
    assert.equal(sites.uploads.length, 2);
    assert.equal(sites.uploads[1].toString(), "hello");
  });

  await t.test("download, drag, screenshot, evaluate, network, console", async () => {
    const download = await call("browser_download", { text: "Download report" });
    assert.match(download.text, /report[^/]*\.csv$/);
    assert.ok(download.text.split("\n").at(-1).startsWith(path.join(tmp, "downloads")), `downloads into the temp folder: ${download.text}`);
    assert.equal(await readFile(download.text.split("\n").at(-1), "utf8"), "a,b\n1,2\n");
    const { text } = await call("browser_snapshot");
    const drag = await call("browser_drag", { fromRef: refIn(text, /listitem "Item A"/), toRef: refIn(text, /listitem "Drop zone"/) });
    assert.match(drag.text, /Dropped: A/);
    const shot = await call("browser_screenshot", { saveAs: "ext-test" });
    assert.match(shot.text, /Viewport screenshot 1280×\d+ CSS px/);
    assert.ok(shot.result.content.some((item) => item.type === "image"));
    const full = await call("browser_screenshot", { fullPage: true });
    assert.match(full.text, /Full-page screenshot/);
    const js = await call("browser_evaluate", { code: "fetch('/api/ping').then((r) => r.status)" });
    assert.match(js.text, /404/);
    const net = await call("browser_network", { onlyFailed: true });
    assert.match(net.text, /GET 404 \w+ .*\/api\/ping/);
    const started = await call("browser_console");
    assert.match(started.text, /Started recording the console/);
    await call("browser_evaluate", { code: "console.warn('new warning')" });
    const logs = await call("browser_console", { level: "warning" });
    assert.match(logs.text, /warning: new warning/);
    await call("browser_console", { stop: true });
  });

  await t.test("safety: text targeting, file:// links, real events, dialogs, popups, redaction", async () => {
    await call("browser_navigate", { url: `${sites.base}/tricky` });
    const text = await call("browser_click", { text: "Hello world", exact: true });
    assert.doesNotMatch(text.text, /clicked Delete by mistake/);
    const trusted = await call("browser_click", { text: "Check click", exact: true });
    assert.match(trusted.text, /isTrusted=true/);
    const line = await call("browser_type", { text: "a\nb", selector: "input[aria-label='Single line']" });
    assert.match(line.text, /line breaks removed/);
    assert.match(line.text, /"ab"/);
    const file = await call("browser_click", { text: "Open file", exact: true, trusted: false });
    assert.doesNotMatch(file.text, /file:\/\/\/etc\/hosts.*switched/);
    const nav = await call("browser_navigate", { url: "file:///etc/hosts" }, { error: true });
    assert.match(nav.text, /may only open http\/https pages/);
    const tabsAfter = await call("browser_tabs");
    assert.doesNotMatch(tabsAfter.text, /file:/);
    const alert = await call("browser_click", { text: "Show alert", exact: true });
    assert.match(alert.text, /alert dialog "Hello there" → dismissed \(default/);
    const popup = await call("browser_click", { text: "Open popup", exact: true });
    assert.match(popup.text, /switched to that tab/);
    assert.match(popup.text, /Popup window/);
    const inPopup = await call("browser_click", { text: "Confirm popup", exact: true });
    assert.match(inPopup.text, /Popup OK/);
    await call("browser_close_tab", { index: 1 });
    await call("browser_select_tab", { index: 0, snapshot: "none" });
    await call("browser_click", { text: "Sign in", exact: true });
    const net = await call("browser_network", { pattern: "/login" });
    const id = Number(net.text.match(/#(\d+) POST/)[1]);
    const detail = await call("browser_network", { requestId: id });
    assert.match(detail.text, /password=%E2%80%A2/);
    assert.doesNotMatch(detail.text, /fake-secret-123/);
    await call("browser_navigate", { url: `${sites.base}/tricky`, snapshot: "none" });
    const download = await call("browser_download", { text: "Download in new tab", trusted: false });
    assert.match(download.text, /report[^/]*\.csv$/);
  });

  await t.test("navigation, new tabs and stale refs", async () => {
    await call("browser_navigate", { url: sites.base, snapshot: "none" });
    const before = await call("browser_snapshot");
    const opened = await call("browser_click", { text: "Open in new tab" });
    assert.match(opened.text, /switched to that tab/);
    assert.match(opened.text, /heading "Page two"/);
    const tabs = await call("browser_tabs");
    assert.match(tabs.text, /1\. \[t\d+\] Next .*← controlled/);
    await call("browser_close_tab", { index: 1 });
    const gone = await call("browser_snapshot", {}, { error: true });
    assert.match(gone.text, /No tab selected|was closed/, "does not jump to another tab on its own");
    await call("browser_select_tab", { index: 0, snapshot: "none" });
    await call("browser_click", { text: "Next page", exact: true });
    const stale = await call("browser_click", { ref: refIn(before.text, /button "Save"/) }, { error: true });
    assert.match(stale.text, /previous page|no longer/);
    const back = await call("browser_navigate", { url: "back" });
    assert.match(back.text, /heading "Hello"/);
    const closed = await call("browser_close");
    assert.match(closed.text, /Closed 1 tab\(s\) of the AI group/);
  });
});

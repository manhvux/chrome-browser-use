// With two Chrome profiles connected, tools called without profile must act in the profile the agent last worked in.
// Two fake native hosts (TCP, same protocol as src/bridge/native-host.mjs) stand in for the extensions of two profiles.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** A profile's extension: owns some AI tabs and records the methods it was asked to run. */
async function fakeProfile(dataDir, { name, profileId, tabIds }) {
  const token = `token-${profileId}`;
  const calls = [];
  const tabs = new Map(tabIds.map((id) => [id, { id, title: `${name} tab`, url: `https://example.com/${id}`, active: true, windowId: 1, status: "complete", ai: true, popup: false }]));
  const methods = {
    "tabs.list": () => [...tabs.values()],
    "tabs.get": ({ tabId }) => tabs.get(tabId) ?? null,
    "tabs.adopt": ({ tabId }) => {
      if (!tabs.has(tabId)) throw Object.assign(new Error(`No tab t${tabId}.`), { code: "NOT_FOUND" });
      return tabs.get(tabId);
    },
    "window.update": () => true,
  };
  // Like the real host, drop connections that do not speak the protocol: in a full test run other tests
  // run Chrome and HTTP servers on random local ports, and a stray HTTP request can land on this port.
  const server = createServer((socket) => {
    let buffer = "";
    let greeted = false;
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          socket.destroy();
          return;
        }
        if (!greeted) {
          if (message?.token !== token) {
            socket.end(`${JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Wrong token." } })}\n`);
            return;
          }
          greeted = true;
          socket.write(`${JSON.stringify({ hello: { name, email: name, profileId } })}\n`);
          continue;
        }
        calls.push({ method: message.method, params: message.params });
        try {
          const handler = methods[message.method];
          if (!handler) throw Object.assign(new Error(`Unknown method ${message.method}`), { code: "UNKNOWN" });
          socket.write(`${JSON.stringify({ id: message.id, result: handler(message.params) })}\n`);
        } catch (error) {
          socket.write(`${JSON.stringify({ id: message.id, error: { code: error.code, message: error.message } })}\n`);
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const hubs = path.join(dataDir, "ext-bridge", "hubs");
  await mkdir(hubs, { recursive: true });
  await writeFile(path.join(hubs, `${name}--${profileId}.json`), JSON.stringify({ name, email: name, profileId, version: "test", port: server.address().port, token, pid: process.pid }));
  return { calls, close: () => new Promise((resolve) => server.close(resolve)) };
}

test("tools without profile act in the profile last named, and a tab id finds its own profile", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cbu-routing-"));
  const a = await fakeProfile(dataDir, { name: "a@example.com", profileId: "chrome-aaaa", tabIds: [101] });
  const b = await fakeProfile(dataDir, { name: "b@example.com", profileId: "chrome-bbbb", tabIds: [202] });
  const client = new Client({ name: "routing-test", version: "1.0.0" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(ROOT, "src", "mcp-server.mjs")],
    env: { ...process.env, CHROME_MCP_DATA_DIR: dataDir, CHROME_MCP_WINDOW: "" },
    stderr: "ignore",
  }));
  t.after(async () => {
    await client.close();
    await a.close();
    await b.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const call = async (name, args, { error = false } = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = result.content.map((entry) => entry.text).join("\n");
    assert.equal(Boolean(result.isError), error, text);
    return text;
  };
  /** Which profile minimized its AI window, and for which tab. */
  const windowUpdate = async () => {
    a.calls.length = 0;
    b.calls.length = 0;
    await call("browser_window", { visible: false });
    const find = (fake) => fake.calls.find((entry) => entry.method === "window.update")?.params.tabId;
    return { a: find(a), b: find(b) };
  };

  // Chosen with browser_open: profile A.
  const opened = await call("browser_open", { profile: "a@example.com", snapshot: "none" });
  assert.match(opened, /Tab \[t101\] in profile "a@example\.com"/);
  assert.deepEqual(await windowUpdate(), { a: 101, b: undefined });

  // Profile B named on another tool (as the PROFILE_REQUIRED error suggests): later tools without profile stay in B.
  const selected = await call("browser_select_tab", { profile: "b@example.com", tabId: "t202", snapshot: "none" });
  assert.match(selected, /Tab \[t202\] in profile "b@example\.com"/);
  assert.deepEqual(await windowUpdate(), { a: undefined, b: 202 });

  // A tab id from browser_tabs, no profile: the profile that has the tab is used, not the default.
  await call("browser_select_tab", { tabId: "t101", snapshot: "none" });
  assert.deepEqual(await windowUpdate(), { a: 101, b: undefined });

  // A profile that is not connected does not become the default.
  await call("browser_open", { profile: "nobody@example.com" }, { error: true });
  assert.deepEqual(await windowUpdate(), { a: 101, b: undefined });

  assert.match(await call("browser_tabs", {}), /Tabs in the AI group in profile "a@example\.com"/);
});

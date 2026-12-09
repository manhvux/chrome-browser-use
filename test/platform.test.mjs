import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { clientInstructions, mcpConfig, SERVER_ENTRY } from "../src/cli/config.mjs";
import { browsers, chromeUserDataDir, hostDir, ROOT } from "../src/platform/paths.mjs";

test("every platform lists Google Chrome first with a user data dir", () => {
  const [chrome] = browsers();
  assert.equal(chrome.label, "Google Chrome");
  assert.ok(path.isAbsolute(chrome.data));
  if (process.platform === "win32") assert.match(chrome.registry, /^HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts$/);
  else assert.ok(!chrome.registry);
  assert.equal(chromeUserDataDir(), process.env.CHROME_MCP_CHROME_DIR || chrome.data);
});

test("the native host lives outside the checkout", () => {
  if (process.env.CHROME_MCP_HOST_DIR) return;
  assert.ok(!hostDir().startsWith(ROOT));
});

test("client config points at this checkout's server with this Node", () => {
  const entry = mcpConfig().mcpServers["chrome-browser-use"];
  assert.equal(entry.command, process.execPath);
  assert.deepEqual(entry.args, [SERVER_ENTRY]);
  assert.match(clientInstructions(), /claude mcp add --scope user chrome-browser-use -- /);
});

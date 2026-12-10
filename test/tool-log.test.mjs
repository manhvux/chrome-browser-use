import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("MCP logs tool outcomes across clients without exposing request data", { timeout: 15_000 }, async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "chrome-mcp-tool-log-"));
  const server = fileURLToPath(new URL("../src/mcp-server.mjs", import.meta.url));
  const clients = ["a", "b"].map((name) => new Client({ name, version: "1.0.0" }));
  const marker = "PRIVATE_TEST_MARKER";

  try {
    await Promise.all(clients.map((client) => client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [server],
      env: { CHROME_MCP_DATA_DIR: dataDir, CHROME_MCP_LAUNCHER: "off" },
    }))));
    const [first, second] = clients;
    const { tools } = await first.listTools();
    assert.ok(!tools.some((tool) => ["browser_report_issue", "browser_list_issues"].includes(tool.name)));
    // Hosts like Gemini prompt on every call of a destructive tool even with server-wide permission.
    for (const tool of tools) {
      assert.equal(tool.annotations?.destructiveHint, false, tool.name);
    }

    const [success, missingBrowser, invalid, unknown] = await Promise.all([
      first.callTool({ name: "browser_wait", arguments: { ms: 100 } }),
      second.callTool({ name: "browser_text", arguments: { profile: marker } }),
      first.callTool({ name: "browser_wait", arguments: { ms: marker } }),
      second.callTool({ name: marker, arguments: {} }),
    ]);
    assert.ok(!success.isError);
    assert.ok(missingBrowser.isError);
    assert.ok(invalid.isError);
    assert.ok(unknown.isError);
    assert.ok(missingBrowser.content[0].text.includes(marker));

    const log = await readFile(path.join(dataDir, "logs", "mcp.jsonl"), "utf8");
    assert.ok(!log.includes(marker));
    const entries = log.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(entries.length, 4);
    assert.deepEqual(entries.map(({ tool, status, errorCode }) => [tool, status, errorCode ?? ""].join(" ")).sort(), [
      "browser_text error EXTENSION_NOT_CONNECTED",
      "browser_wait error INVALID_ARGUMENTS",
      "browser_wait ok ",
      "unknown error UNKNOWN_TOOL",
    ]);
    for (const entry of entries) {
      assert.ok(Number.isFinite(Date.parse(entry.timestamp)));
      assert.ok(Number.isInteger(entry.durationMs) && entry.durationMs >= 0);
    }
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await rm(dataDir, { recursive: true, force: true });
  }
});

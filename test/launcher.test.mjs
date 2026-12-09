import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { launcherConfig, launcherMarker, requestLaunch, serveLaunchRequest } from "../src/platform/launcher.mjs";

const token = "a".repeat(64);

/** Stands in for launchd (inetd mode): one serveLaunchRequest per connection; "open Chrome" is only recorded. */
async function fakeLaunchd(dataDir) {
  const lines = [];
  const opened = [];
  const server = net.createServer(async (socket) => {
    const config = await launcherConfig(dataDir);
    await serveLaunchRequest(async (options) => opened.push(options), config, socket, socket, (line) => lines.push(line));
    socket.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await mkdir(path.dirname(launcherMarker(dataDir)), { recursive: true });
  await writeFile(launcherMarker(dataDir), JSON.stringify({ port, token }));
  return { lines, opened, port, close: () => new Promise((resolve) => server.close(resolve)) };
}

test("MCP asks the launcher to open Chrome with the token from the data folder", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "chrome-mcp-launcher-"));
  const launchd = await fakeLaunchd(dataDir);
  try {
    const reply = await requestLaunch(await launcherConfig(dataDir), "default", { background: true });
    assert.deepEqual(reply, { ok: true });
    assert.deepEqual(launchd.opened, [{ background: true, profileDirectory: null }]);
    assert.match(launchd.lines.join("\n"), /Opened Google Chrome/);
  } finally {
    await launchd.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("the launcher refuses a wrong token and HTTP requests from web pages", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "chrome-mcp-launcher-token-"));
  const launchd = await fakeLaunchd(dataDir);
  try {
    const reply = await requestLaunch({ port: launchd.port, token: "b".repeat(64) }, "default");
    assert.equal(reply.code, "LAUNCHER_DENIED");
    const http = await new Promise((resolve) => {
      const socket = net.connect(launchd.port, "127.0.0.1", () => socket.write("POST / HTTP/1.1\r\nHost: x\r\n\r\n{}\n"));
      let data = "";
      socket.setEncoding("utf8").on("data", (chunk) => (data += chunk)).on("close", () => resolve(data));
    });
    assert.match(http, /"ok":false/);
    assert.equal(launchd.opened.length, 0);
  } finally {
    await launchd.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("a launcher that is not listening is reported as unavailable", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "chrome-mcp-launcher-off-"));
  const launchd = await fakeLaunchd(dataDir);
  await launchd.close();
  try {
    assert.equal(await requestLaunch(await launcherConfig(dataDir), "default"), null);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

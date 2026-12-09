// Starts the user's Chrome for the MCP server when Chrome is closed or the wanted profile has no window.
//
// macOS only, optional: some MCP clients (e.g. the Gemini Mac app) run servers inside their app sandbox. A child
// of a sandboxed app inherits the sandbox: `/usr/bin/open` cannot reach LaunchServices (kLSNoExecutableErr) and
// running the Chrome binary directly ends in SIGTRAP. The server can still read the data folder and connect to
// 127.0.0.1. The LaunchAgent (`npm run launcher:install`) makes launchd listen on a 127.0.0.1 port; for each
// connection launchd runs launcher-run.mjs outside the sandbox with the socket as stdin/stdout (inetd style). The
// server sends one JSON line with a token, the launcher opens Google Chrome (like clicking its icon; the extension
// reconnects by itself) and answers with one JSON line. The token lives in data/launcher/installed.json, so web
// pages and processes that cannot read the data folder cannot use the launcher.
//
// On Windows and Linux, and on macOS without the LaunchAgent, the server starts Chrome itself.
import { timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import net from "node:net";
import path from "node:path";
import { PROFILE_DIR_PATTERN } from "../bridge/profiles.mjs";
import { chromeRunning, openChrome } from "./chrome.mjs";
import { IS_MAC } from "./paths.mjs";

export { openChrome };

export const LAUNCHER_LABEL = "io.github.manhvux.chrome-browser-use.launcher";
/** Label used before the project moved to github.com/manhvux; removed on install. */
export const LEGACY_LAUNCHER_LABEL = "com.inspireui.chrome-browser-use.launcher";
const MAX_REQUEST = 4096;

export function launcherMarker(dataDir) {
  return path.join(path.resolve(dataDir), "launcher", "installed.json");
}

/** Installed launcher config ({ port, token }), or null when not installed or disabled with CHROME_MCP_LAUNCHER=off. */
export async function launcherConfig(dataDir) {
  if (process.env.CHROME_MCP_LAUNCHER === "off") return null;
  try {
    const config = JSON.parse(await fs.readFile(launcherMarker(dataDir), "utf8"));
    if (Number.isInteger(config.port) && typeof config.token === "string" && config.token.length >= 32) return config;
  } catch {}
  return null;
}

function readLine(stream, limit, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => finish(new Error("timeout")), timeoutMs);
    const onData = (chunk) => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end >= 0) finish(null, buffer.slice(0, end));
      else if (buffer.length > limit) finish(new Error("request too long"));
    };
    const onEnd = () => finish(new Error("closed"));
    function finish(error, line) {
      clearTimeout(timer);
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("error", finish);
      if (error) reject(error);
      else resolve(line);
    }
    stream.setEncoding("utf8");
    stream.on("data", onData);
    stream.once("end", onEnd);
    stream.once("error", finish);
  });
}

/**
 * Server side, when the wanted profile is not connected: ask the LaunchAgent (if installed) to open Chrome, or open
 * it directly. Without a known profile folder Chrome is only opened when it is not running. `launched` is true when
 * Chrome was asked to open.
 */
export async function launchChrome(dataDir, { profileDirectory = null } = {}) {
  if (process.env.CHROME_MCP_LAUNCHER === "off") return { launched: false };
  // Chrome runs but no extension is connected: opening it again does not help (the extension must be loaded).
  if (!profileDirectory && await chromeRunning()) return { launched: false };
  // The LaunchAgent exists only on macOS (for MCP clients that run servers in an app sandbox).
  const config = IS_MAC ? await launcherConfig(dataDir) : null;
  let problem = null;
  if (config) {
    const reply = await requestLaunch(config, "default", { profileDirectory, background: true });
    if (reply?.ok) return { launched: true };
    problem = reply
      ? `The LaunchAgent reported ${reply.code}: ${reply.message} Run npm run launcher:install again.`
      : "The LaunchAgent did not answer (Node version changed or project folder moved?). Run npm run launcher:install again.";
  }
  try {
    await openChrome({ profileDirectory, background: true });
    return { launched: true };
  } catch (error) {
    return { launched: false, problem: problem ?? `${error.message}${config ? "" : (IS_MAC ? " If the MCP client runs servers in a sandbox (e.g. the Gemini Mac app), install the LaunchAgent: npm run launcher:install." : "")}` };
  }
}

/**
 * Server side: ask the launcher to open Chrome. Returns { ok: true } on success, { code, message } when the launcher
 * reports an error, or null when the launcher cannot be reached (not loaded), so the server opens Chrome itself.
 */
export async function requestLaunch(config, profile, { background = false, profileDirectory = null, timeoutMs = 25_000 } = {}) {
  const socket = net.connect({ host: "127.0.0.1", port: config.port });
  try {
    await new Promise((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
  } catch {
    socket.destroy();
    return null;
  }
  try {
    socket.write(`${JSON.stringify({ token: config.token, profile, background, profileDirectory })}\n`);
    const reply = JSON.parse(await readLine(socket, MAX_REQUEST, timeoutMs));
    return reply.ok ? { ok: true } : { code: reply.code ?? "LAUNCHER_FAILED", message: reply.message ?? "" };
  } catch (error) {
    return { code: "LAUNCHER_FAILED", message: `The launcher did not answer (${error.message}).` };
  } finally {
    socket.destroy();
  }
}

function sameToken(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Launcher side: read one request from input, open Chrome, write one result line to output. */
export async function serveLaunchRequest(open, config, input, output, log = () => {}) {
  let reply;
  try {
    const request = JSON.parse(await readLine(input, MAX_REQUEST, 5000));
    if (!sameToken(request.token, config.token)) {
      reply = { ok: false, code: "LAUNCHER_DENIED", message: "Wrong token." };
    } else if (request.profileDirectory != null && !PROFILE_DIR_PATTERN.test(String(request.profileDirectory))) {
      reply = { ok: false, code: "INVALID_ARGUMENTS", message: "Invalid profile folder." };
    } else {
      await open({ background: Boolean(request.background), profileDirectory: request.profileDirectory ?? null });
      reply = { ok: true };
      log(`Opened Google Chrome${request.profileDirectory ? ` (${request.profileDirectory})` : ""}`);
    }
  } catch (error) {
    reply = { ok: false, code: error.code ?? "LAUNCHER_FAILED", message: error.message };
  }
  if (!reply.ok) log(`Refused/failed: ${reply.code} ${reply.message}`);
  await new Promise((resolve) => output.write(`${JSON.stringify(reply)}\n`, resolve));
  return reply;
}

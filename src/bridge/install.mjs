// Registers the native messaging host that the extension talks to, for every Chromium-based browser on this machine.
//   macOS / Linux: a manifest JSON in <browser user data dir>/NativeMessagingHosts/
//   Windows:       a manifest JSON next to the wrapper, and a registry value under HKCU\Software\<browser>\NativeMessagingHosts
// With userDataDir it registers only for a Chrome started with that --user-data-dir (used by the end-to-end test).
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { browsers, DATA_DIR, EXTENSION_DIR, hostDir, hostLogFile, IS_WINDOWS, ROOT } from "../platform/paths.mjs";

export const HOST_NAME = "io.github.manhvux.chrome_browser_use";
/** Host name used before version 4.0; its manifests are removed on install. */
export const LEGACY_HOST_NAMES = ["com.inspireui.chrome_browser_use"];
const NATIVE_HOST = path.join(ROOT, "src", "bridge", "native-host.mjs");

/** Extension id derived from the public key in the manifest (the same on every machine). */
export async function extensionId() {
  const manifest = JSON.parse(await readFile(path.join(EXTENSION_DIR, "manifest.json"), "utf8"));
  const hex = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32);
  return [...hex].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join("");
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

function reg(...args) {
  return new Promise((resolve) => {
    execFile("reg", args, { windowsHide: true }, (error, stdout, stderr) => resolve({ ok: !error, output: `${stdout}${stderr}`.trim() }));
  });
}

/** Browsers to register: Google Chrome always, the others only when they are installed (their data dir exists). */
async function targets(userDataDir) {
  if (userDataDir) {
    return [{ label: `user-data-dir ${userDataDir}`, dir: path.join(path.resolve(userDataDir), "NativeMessagingHosts") }];
  }
  const list = [];
  for (const [index, browser] of browsers().entries()) {
    if (index > 0 && !(await exists(browser.data))) continue;
    list.push(IS_WINDOWS
      ? { label: browser.label, registry: browser.registry }
      : { label: browser.label, dir: path.join(browser.data, "NativeMessagingHosts") });
  }
  return list;
}

const shQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;
const cmdQuote = (value) => `"${String(value).replace(/%/g, "%%")}"`;

/** The script Chrome runs: it sets the data dir and starts native-host.mjs with this Node. */
async function writeWrapper(dir, log) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await mkdir(path.dirname(log), { recursive: true });
  if (IS_WINDOWS) {
    const wrapper = path.join(dir, "native-host.cmd");
    await writeFile(wrapper, [
      "@echo off",
      "rem Chrome runs this file when the Browser Use MCP for Chrome extension connects (native messaging).",
      `set "CHROME_MCP_DATA_DIR=${DATA_DIR.replace(/%/g, "%%")}"`,
      `${cmdQuote(process.execPath)} ${cmdQuote(NATIVE_HOST)} %* 2>>${cmdQuote(log)}`,
      "",
    ].join("\r\n"));
    return wrapper;
  }
  const wrapper = path.join(dir, "native-host.sh");
  await writeFile(wrapper, [
    "#!/bin/sh",
    "# Chrome runs this file when the Browser Use MCP for Chrome extension connects (native messaging).",
    `export CHROME_MCP_DATA_DIR=${shQuote(DATA_DIR)}`,
    `exec ${shQuote(process.execPath)} ${shQuote(NATIVE_HOST)} "$@" 2>>${shQuote(log)}`,
    "",
  ].join("\n"), { mode: 0o755 });
  await chmod(wrapper, 0o755);
  return wrapper;
}

async function removeLegacy() {
  for (const name of LEGACY_HOST_NAMES) {
    for (const target of await targets()) {
      if (target.dir) await rm(path.join(target.dir, `${name}.json`), { force: true });
      else await reg("delete", `${target.registry}\\${name}`, "/f");
    }
  }
}

export async function install({ userDataDir } = {}) {
  const id = await extensionId();
  // For a test Chrome (--user-data-dir) keep everything inside the test's data folder.
  const dir = userDataDir ? path.join(DATA_DIR, "ext-bridge") : hostDir();
  const log = userDataDir ? path.join(dir, "native-host.log") : hostLogFile();
  const wrapper = await writeWrapper(dir, log);
  const manifest = {
    name: HOST_NAME,
    description: "Browser Use MCP for Chrome bridge",
    path: wrapper,
    type: "stdio",
    allowed_origins: [`chrome-extension://${id}/`],
  };
  const body = `${JSON.stringify(manifest, null, 2)}\n`;
  const done = [];
  if (!userDataDir) await removeLegacy();
  for (const target of await targets(userDataDir)) {
    if (target.dir) {
      await mkdir(target.dir, { recursive: true });
      const file = path.join(target.dir, `${HOST_NAME}.json`);
      await writeFile(file, body);
      done.push(`${target.label}: ${file}`);
    } else {
      const file = path.join(dir, `${HOST_NAME}.json`);
      await writeFile(file, body);
      const key = `${target.registry}\\${HOST_NAME}`;
      const result = await reg("add", key, "/ve", "/t", "REG_SZ", "/d", file, "/f");
      if (!result.ok) throw new Error(`Could not write the registry key ${key}: ${result.output}`);
      done.push(`${target.label}: ${key}`);
    }
  }
  return { id, wrapper, done };
}

export async function uninstall({ userDataDir } = {}) {
  const removed = [];
  for (const target of await targets(userDataDir)) {
    if (target.dir) {
      const file = path.join(target.dir, `${HOST_NAME}.json`);
      if (await exists(file)) {
        await rm(file, { force: true });
        removed.push(file);
      }
    } else {
      const key = `${target.registry}\\${HOST_NAME}`;
      if ((await reg("delete", key, "/f")).ok) removed.push(key);
    }
  }
  if (!userDataDir) {
    await removeLegacy();
    for (const name of ["native-host.sh", "native-host.cmd", `${HOST_NAME}.json`]) await rm(path.join(hostDir(), name), { force: true });
  }
  return removed;
}

/** Which browsers have the host registered. */
export async function registrations() {
  const list = [];
  for (const target of await targets()) {
    const ok = target.dir
      ? await exists(path.join(target.dir, `${HOST_NAME}.json`))
      : (await reg("query", `${target.registry}\\${HOST_NAME}`, "/ve")).ok;
    list.push({ label: target.label, ok });
  }
  return list;
}

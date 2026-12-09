// Starting Google Chrome, checking whether it runs, and small desktop helpers used by setup, on macOS, Windows
// and Linux.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { PROFILE_DIR_PATTERN } from "../bridge/profiles.mjs";
import { browsers, IS_MAC, IS_WINDOWS } from "./paths.mjs";

function run(file, args, { input } = {}) {
  return new Promise((resolve) => {
    const child = execFile(file, args, { windowsHide: true }, (error, stdout, stderr) => resolve({ ok: !error, output: `${stdout}${stderr}`.trim() }));
    if (input !== undefined) child.stdin.end(input);
  });
}

function onPath(name) {
  const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const file = path.join(dir, name);
    if (existsSync(file)) return file;
  }
  return null;
}

/** Path of the Chrome executable on Windows and Linux (CHROME_MCP_BROWSER overrides it). */
export function chromeExecutable() {
  if (process.env.CHROME_MCP_BROWSER) return process.env.CHROME_MCP_BROWSER;
  const chrome = browsers()[0];
  for (const candidate of chrome.exe ?? []) {
    const file = path.isAbsolute(candidate) ? (existsSync(candidate) ? candidate : null) : onPath(candidate);
    if (file) return file;
  }
  return null;
}

const macApp = () => process.env.CHROME_MCP_APP || "Google Chrome";

/** Whether Google Chrome is running. */
export function chromeRunning() {
  if (IS_MAC) return run("/usr/bin/pgrep", ["-x", macApp()]).then((result) => result.ok);
  if (IS_WINDOWS) {
    return run("tasklist", ["/FI", "IMAGENAME eq chrome.exe", "/NH"]).then((result) => /chrome\.exe/i.test(result.output));
  }
  return run("pgrep", ["-x", "chrome"]).then((result) => result.ok);
}

/**
 * Start Google Chrome like clicking its icon. With profileDirectory (e.g. "Profile 11") a window of that profile
 * opens; a running Chrome takes the request and opens the window in its existing process.
 */
export function openChrome({ background = false, profileDirectory = null } = {}) {
  if (profileDirectory !== null && !PROFILE_DIR_PATTERN.test(profileDirectory)) {
    return Promise.reject(Object.assign(new Error(`Invalid profile folder: ${profileDirectory}`), { code: "INVALID_ARGUMENTS" }));
  }
  const profileArgs = profileDirectory ? [`--profile-directory=${profileDirectory}`] : [];
  if (IS_MAC) {
    const app = macApp();
    // -g: open in the background without pulling Chrome in front of the app the user is in.
    const args = profileDirectory
      ? [...(background ? ["-g"] : []), "-na", app, "--args", ...profileArgs]
      : [...(background ? ["-g"] : []), "-a", app];
    return new Promise((resolve, reject) => {
      execFile("/usr/bin/open", args, (error, _stdout, stderr) => {
        if (error) reject(Object.assign(new Error(`Could not open ${app}: ${String(stderr || error.message).trim()}`), { code: "CHROME_LAUNCH_FAILED" }));
        else resolve();
      });
    });
  }
  const executable = chromeExecutable();
  if (!executable) {
    return Promise.reject(Object.assign(new Error("Google Chrome was not found. Install it or set CHROME_MCP_BROWSER to its executable."), { code: "CHROME_NOT_FOUND" }));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(executable, profileArgs, { detached: true, stdio: "ignore", windowsHide: false });
    child.once("error", (error) => reject(Object.assign(new Error(`Could not start Chrome (${executable}): ${error.message}`), { code: "CHROME_LAUNCH_FAILED" })));
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

/** Show a folder in Finder / Explorer / the file manager. */
export async function revealFolder(folder) {
  if (IS_MAC) return (await run("/usr/bin/open", ["-R", folder])).ok;
  if (IS_WINDOWS) {
    // explorer.exe exits with code 1 even when it worked.
    await run("explorer.exe", [folder]);
    return true;
  }
  return (await run("xdg-open", [folder])).ok;
}

/** Put text on the clipboard. Returns false when no clipboard tool is available. */
export async function copyToClipboard(text) {
  if (IS_MAC) return (await run("/usr/bin/pbcopy", [], { input: text })).ok;
  if (IS_WINDOWS) return (await run("clip", [], { input: text })).ok;
  for (const [file, args] of [["wl-copy", []], ["xclip", ["-selection", "clipboard"]], ["xsel", ["--clipboard", "--input"]]]) {
    if (onPath(file) && (await run(file, args, { input: text })).ok) return true;
  }
  return false;
}

/**
 * Open chrome://extensions in the front Chrome window. Chrome ignores chrome:// URLs given on the command line, so
 * this works only on macOS (AppleScript; macOS may ask to let the terminal control Chrome).
 */
export async function openExtensionsTab() {
  if (!IS_MAC) return false;
  const app = macApp().replace(/"/g, "");
  const script = `tell application "${app}" to tell front window to make new tab with properties {URL:"chrome://extensions/"}`;
  return (await run("/usr/bin/osascript", ["-e", script])).ok;
}

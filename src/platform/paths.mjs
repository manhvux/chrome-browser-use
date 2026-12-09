// Per-OS locations: where this project keeps its data, where the native host wrapper lives, and where each
// Chromium-based browser keeps its profiles and looks for native messaging hosts.
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const EXTENSION_DIR = path.join(ROOT, "extension");
export const PLATFORM = process.platform;
export const IS_MAC = PLATFORM === "darwin";
export const IS_WINDOWS = PLATFORM === "win32";
export const IS_LINUX = !IS_MAC && !IS_WINDOWS;

const home = os.homedir();
const localAppData = () => process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
const xdg = (name, fallback) => process.env[name] || path.join(home, ...fallback);

/** Data of the MCP server (profile map, hubs, uploads, screenshots, logs). Defaults to data/ in the checkout. */
export const DATA_DIR = path.resolve(process.env.CHROME_MCP_DATA_DIR || path.join(ROOT, "data"));

/**
 * Where the native host wrapper script and (on Windows) its manifest are written. On macOS it must live outside
 * ~/Documents, ~/Desktop and ~/Downloads: Chrome opened from the Dock is not allowed to run files there.
 */
export function hostDir() {
  if (process.env.CHROME_MCP_HOST_DIR) return path.resolve(process.env.CHROME_MCP_HOST_DIR);
  if (IS_MAC) return path.join(home, "Library", "Application Support", "chrome-browser-use");
  if (IS_WINDOWS) return path.join(localAppData(), "chrome-browser-use");
  return path.join(xdg("XDG_DATA_HOME", [".local", "share"]), "chrome-browser-use");
}

/** stderr of the native host goes here. */
export function hostLogFile() {
  if (IS_MAC) return path.join(home, "Library", "Logs", "chrome-browser-use-host.log");
  if (IS_WINDOWS) return path.join(hostDir(), "native-host.log");
  return path.join(xdg("XDG_STATE_HOME", [".local", "state"]), "chrome-browser-use", "native-host.log");
}

/**
 * Browsers that can load the extension. `data` is the user data dir (profiles + NativeMessagingHosts on macOS and
 * Linux); `registry` is the key Chrome reads on Windows; `apps`/`exe` are used to start the browser.
 */
export function browsers() {
  if (IS_MAC) {
    const support = path.join(home, "Library", "Application Support");
    return [
      { label: "Google Chrome", data: path.join(support, "Google", "Chrome"), app: "Google Chrome", process: "Google Chrome" },
      { label: "Chrome Beta", data: path.join(support, "Google", "Chrome Beta"), app: "Google Chrome Beta" },
      { label: "Chrome Canary", data: path.join(support, "Google", "Chrome Canary"), app: "Google Chrome Canary" },
      { label: "Chrome for Testing", data: path.join(support, "Google", "ChromeForTesting") },
      { label: "Chrome for Testing (< 146)", data: path.join(support, "Google", "Chrome for Testing") },
      { label: "Chromium", data: path.join(support, "Chromium"), app: "Chromium" },
      { label: "Brave", data: path.join(support, "BraveSoftware", "Brave-Browser"), app: "Brave Browser" },
      { label: "Microsoft Edge", data: path.join(support, "Microsoft Edge"), app: "Microsoft Edge" },
    ];
  }
  if (IS_WINDOWS) {
    const local = localAppData();
    const programs = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], local].filter(Boolean);
    const exe = (...parts) => programs.map((base) => path.join(base, ...parts));
    return [
      { label: "Google Chrome", data: path.join(local, "Google", "Chrome", "User Data"), registry: "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts", exe: exe("Google", "Chrome", "Application", "chrome.exe"), process: "chrome.exe" },
      { label: "Chromium", data: path.join(local, "Chromium", "User Data"), registry: "HKCU\\Software\\Chromium\\NativeMessagingHosts", exe: exe("Chromium", "Application", "chrome.exe") },
      { label: "Brave", data: path.join(local, "BraveSoftware", "Brave-Browser", "User Data"), registry: "HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts", exe: exe("BraveSoftware", "Brave-Browser", "Application", "brave.exe") },
      { label: "Microsoft Edge", data: path.join(local, "Microsoft", "Edge", "User Data"), registry: "HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts", exe: exe("Microsoft", "Edge", "Application", "msedge.exe") },
    ];
  }
  const config = xdg("XDG_CONFIG_HOME", [".config"]);
  return [
    { label: "Google Chrome", data: path.join(config, "google-chrome"), exe: ["google-chrome", "google-chrome-stable"], process: "chrome" },
    { label: "Chrome Beta", data: path.join(config, "google-chrome-beta"), exe: ["google-chrome-beta"] },
    { label: "Chrome Dev", data: path.join(config, "google-chrome-unstable"), exe: ["google-chrome-unstable"] },
    { label: "Chromium", data: path.join(config, "chromium"), exe: ["chromium", "chromium-browser"] },
    { label: "Brave", data: path.join(config, "BraveSoftware", "Brave-Browser"), exe: ["brave-browser", "brave"] },
    { label: "Microsoft Edge", data: path.join(config, "microsoft-edge"), exe: ["microsoft-edge", "microsoft-edge-stable"] },
  ];
}

/** User data dir of Google Chrome (the browser `setup` and the profile map work with). */
export function chromeUserDataDir() {
  return process.env.CHROME_MCP_CHROME_DIR || browsers()[0].data;
}

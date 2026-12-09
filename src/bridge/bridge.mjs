// TCP client for the native host of one Chrome profile.
import { connect } from "node:net";
import { ToolError } from "../server/errors.mjs";
import { matchProfile, readProfileMap } from "./profiles.mjs";
import { DATA_DIR, listHubs, matchHubs } from "./hubs.mjs";

export class Bridge {
  constructor(hub) {
    this.hub = hub;
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
  }

  static async open(hub) {
    const bridge = new Bridge(hub);
    await bridge.connect();
    return bridge;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: "127.0.0.1", port: this.hub.port });
      let buffer = "";
      let greeted = false;
      socket.setEncoding("utf8");
      const unreachable = (why) => new ToolError("EXTENSION_UNREACHABLE", `Could not connect to the extension of profile "${this.hub.name}" (${why}). Reopen Chrome or click "Reconnect" in the extension.`);
      const timer = setTimeout(() => {
        if (greeted) return;
        socket.destroy();
        reject(unreachable("native host did not respond"));
      }, 5_000);
      socket.on("error", (error) => {
        if (!greeted) reject(unreachable(error.code ?? error.message));
      });
      socket.once("close", () => {
        clearTimeout(timer);
        if (!greeted) reject(unreachable("native host closed the connection"));
      });
      socket.on("connect", () => socket.write(`${JSON.stringify({ token: this.hub.token })}\n`));
      socket.on("data", (chunk) => {
        buffer += chunk;
        let index;
        while ((index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          const message = JSON.parse(line);
          if (!greeted) {
            greeted = true;
            clearTimeout(timer);
            if (message.error) {
              reject(new ToolError(message.error.code, message.error.message));
              socket.destroy();
            } else {
              this.identity = message.hello;
              resolve();
            }
            continue;
          }
          const entry = this.pending.get(message.id);
          if (!entry) continue;
          this.pending.delete(message.id);
          clearTimeout(entry.timer);
          if (message.error) entry.reject(new ToolError(message.error.code ?? "EXTENSION_ERROR", message.error.message));
          else entry.resolve(message.result);
        }
      });
      socket.on("close", () => {
        this.closed = true;
        for (const entry of this.pending.values()) {
          clearTimeout(entry.timer);
          entry.reject(new ToolError("EXTENSION_DISCONNECTED", `The extension of profile "${this.hub.name}" disconnected (Chrome closed or the extension reloaded). Call browser_open to reconnect.`));
        }
        this.pending.clear();
      });
      this.socket = socket;
    });
  }

  call(method, params = {}, { timeout = 60_000, signal } = {}) {
    // Chrome limits messages from the native host to the extension to 1 MB; a larger message makes Chrome drop the connection.
    const size = Buffer.byteLength(JSON.stringify(params ?? {}));
    if (size > 900_000) return Promise.reject(new ToolError("REQUEST_TOO_LARGE", `The data sent to Chrome is too large (${Math.round(size / 1024)} KB, the limit is about 900 KB). Split the text or JavaScript code into smaller parts.`));
    if (this.closed) return Promise.reject(new ToolError("EXTENSION_DISCONNECTED", `The extension of profile "${this.hub.name}" is disconnected. Call browser_open to reconnect.`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ToolError("TIMEOUT", `The extension did not answer ${method} within ${Math.round(timeout / 1000)} seconds.`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      signal?.addEventListener("abort", () => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new ToolError("CANCELLED", "The action was cancelled."));
      }, { once: true });
      this.socket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  close() {
    this.socket?.destroy();
  }
}

const SETUP_HINT = [
  "No Chrome profile has the Browser Use MCP for Chrome extension connected (or Chrome is closed).",
  "Ask the user to run this in Terminal, in the project folder: npm run setup",
  "It guides them through loading the extension into each Chrome profile (once per profile).",
].join("\n");

/** Matches through the table written by npm run setup (so the profile's display name in Chrome, e.g. "Personal", also works). */
async function mappedHub(hubs, profile) {
  const entry = matchProfile(await readProfileMap(DATA_DIR), profile);
  return entry ? hubs.find((hub) => hub.profileId === entry.profileId) ?? null : null;
}

/** Chrome profile folder (e.g. "Profile 11") recorded for this name, used to open the profile when it is closed. */
export async function profileDirectoryFor(profile) {
  if (!profile) return null;
  return matchProfile(await readProfileMap(DATA_DIR), profile)?.dir ?? null;
}

/** Picks a profile by name; with no name, uses the only connected profile. */
export async function pickHub(profile) {
  const hubs = await listHubs();
  if (!hubs.length) throw new ToolError("EXTENSION_NOT_CONNECTED", `${profile ? `Could not connect to profile "${profile}". ` : ""}${SETUP_HINT}`);
  if (profile) {
    const byName = matchHubs(hubs, profile);
    const mapped = await mappedHub(hubs, profile);
    const candidates = [...new Set([...byName, ...(mapped ? [mapped] : [])])];
    if (candidates.length === 1) return candidates[0];
    if (candidates.length > 1) {
      throw new ToolError("PROFILE_AMBIGUOUS", `"${profile}" matches ${candidates.length} profiles: ${candidates.map(describeHub).join("; ")}. Give each profile its own name on the extension's settings page, then use that name.`);
    }
    throw new ToolError("PROFILE_NOT_CONNECTED", `Profile "${profile}" is not connected. Connected profiles: ${hubs.map(describeHub).join("; ")}. Ask the user to open a Chrome window for that profile; if the profile does not have the extension yet, run npm run setup.`);
  }
  if (hubs.length === 1) return hubs[0];
  throw new ToolError("PROFILE_REQUIRED", `${hubs.length} Chrome profiles are connected: ${hubs.map(describeHub).join("; ")}. Pass profile to this tool (e.g. profile: ${JSON.stringify(hubs[0].email || hubs[0].name)}); it then stays the default for later tools called without profile.`);
}

export const describeHub = (hub) => `"${hub.name}"${hub.email && hub.email !== hub.name ? ` (${hub.email})` : ""}`;

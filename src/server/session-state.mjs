// Remembers the chosen profile and the controlled tab of each MCP client across server restarts.
// Some clients (such as the Gemini Mac app) stop an idle MCP server and start a new one for the next call; without this
// the new process forgets browser_open's profile (PROFILE_REQUIRED with several profiles) and its tab (NO_TAB).
// Entries are keyed by the client process (the server's parent), so two clients never take each other's tab.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const MAX_AGE = 12 * 60 * 60 * 1000;

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

export class SessionStore {
  constructor(file, { owner = process.ppid, now = Date.now, isAlive = alive } = {}) {
    this.file = file;
    this.owner = String(owner);
    this.now = now;
    this.isAlive = isAlive;
    this.chain = Promise.resolve();
  }

  async readAll() {
    let all;
    try {
      all = JSON.parse(await readFile(this.file, "utf8"));
    } catch {
      return {};
    }
    if (!all || typeof all !== "object") return {};
    for (const [owner, entry] of Object.entries(all)) {
      const stale = !entry || this.now() - Date.parse(entry.updated) > MAX_AGE;
      if (stale || (owner !== this.owner && !this.isAlive(Number(owner)))) delete all[owner];
    }
    return all;
  }

  /** This client's entry: { profile, tabs: { [profileId]: tabId } }. */
  async read() {
    await this.chain;
    return (await this.readAll())[this.owner] ?? {};
  }

  /** Changes this client's entry; writes run one at a time. Failing to save never fails a tool. */
  update(change) {
    this.chain = this.chain.then(async () => {
      const all = await this.readAll();
      const entry = all[this.owner] ?? {};
      change(entry);
      all[this.owner] = { ...entry, updated: new Date(this.now()).toISOString() };
      await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
      const temp = `${this.file}.${process.pid}.tmp`;
      await writeFile(temp, JSON.stringify(all, null, 2), { mode: 0o600 });
      await rename(temp, this.file);
    }).catch(() => {});
    return this.chain;
  }
}

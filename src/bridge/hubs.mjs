// Each Chrome profile with the extension → one native host → one file data/ext-bridge/hubs/<name>.json
// holding its port and token. The MCP server reads this folder to see which profiles are connected.
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "../platform/paths.mjs";

export { DATA_DIR };
export const HUB_DIR = path.join(DATA_DIR, "ext-bridge", "hubs");

const safeName = (name) => String(name || "profile").replace(/[^\w.@-]+/g, "_").slice(0, 80);

export async function writeHub(info) {
  await mkdir(HUB_DIR, { recursive: true, mode: 0o700 });
  // Include profileId: two Chrome profiles with the same email (same default name) do not overwrite each other's file.
  const file = path.join(HUB_DIR, `${safeName(info.name)}--${safeName(info.profileId)}.json`);
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify({ ...info, updated: new Date().toISOString() }, null, 2), { mode: 0o600 });
  await rename(temp, file);
  return file;
}

export async function removeHub(file) {
  // Delete only if the file still belongs to this process (another profile may have written the same name).
  try {
    const info = JSON.parse(await readFile(file, "utf8"));
    if (info.pid !== process.pid) return;
  } catch {
    return;
  }
  await rm(file, { force: true });
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** Chrome profiles whose extension is connected. */
export async function listHubs() {
  let names;
  try {
    names = await readdir(HUB_DIR);
  } catch {
    return [];
  }
  const hubs = [];
  for (const name of names.filter((n) => n.endsWith(".json"))) {
    const file = path.join(HUB_DIR, name);
    try {
      const info = JSON.parse(await readFile(file, "utf8"));
      if (alive(info.pid)) hubs.push({ ...info, file });
      else await rm(file, { force: true });
    } catch { /* file is being written */ }
  }
  return hubs.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Matches a profile name: the name set in the extension, the email, the part of the email before @, or the id.
 * Returns every hub at the first match level that has results (two profiles can share a default name, e.g. the same email).
 */
export function matchHubs(hubs, profile) {
  const wanted = String(profile).trim().toLowerCase();
  const tests = [
    (hub) => hub.name.toLowerCase() === wanted,
    (hub) => hub.profileId === wanted,
    (hub) => hub.email && hub.email.toLowerCase() === wanted,
    (hub) => hub.email && hub.email.toLowerCase().split("@")[0] === wanted,
  ];
  for (const test of tests) {
    const found = hubs.filter(test);
    if (found.length) return found;
  }
  return [];
}

/** The single hub that matches the name, or null (no match or several matches). */
export function matchHub(hubs, profile) {
  const found = matchHubs(hubs, profile);
  return found.length === 1 ? found[0] : null;
}

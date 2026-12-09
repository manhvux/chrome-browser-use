// Google Chrome profiles on this machine (read from "Local State") and a table of which extension profile maps to
// which profile folder (data/ext-bridge/profiles.json, written by npm run setup). With this table the MCP server can
// open the right profile when it is closed, and accept the profile's display name (e.g. "Personal") as the profile parameter.
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromeUserDataDir } from "../platform/paths.mjs";

export const CHROME_DIR = chromeUserDataDir();
export const PROFILE_DIR_PATTERN = /^(Default|Profile \d{1,4})$/;

const mapFile = (dataDir) => path.join(dataDir, "ext-bridge", "profiles.json");

/** Chrome profiles: folder, display name, email, and whether the extension is installed in that profile. */
export async function chromeProfiles(extensionId, chromeDir = CHROME_DIR) {
  let state;
  try {
    state = JSON.parse(await readFile(path.join(chromeDir, "Local State"), "utf8"));
  } catch {
    return [];
  }
  const cache = state.profile?.info_cache ?? {};
  const profiles = await Promise.all(Object.entries(cache)
    .filter(([dir]) => PROFILE_DIR_PATTERN.test(dir))
    .map(async ([dir, info]) => {
      let installed = false;
      for (const name of ["Secure Preferences", "Preferences"]) {
        const text = await readFile(path.join(chromeDir, dir, name), "utf8").catch(() => "");
        if (text.includes(`"${extensionId}"`)) installed = true;
      }
      return { dir, name: info.name || dir, email: info.user_name || "", installed };
    }));
  const order = (dir) => (dir === "Default" ? -1 : Number(dir.split(" ")[1]));
  return profiles.sort((a, b) => order(a.dir) - order(b.dir));
}

export async function readProfileMap(dataDir) {
  try {
    const value = JSON.parse(await readFile(mapFile(dataDir), "utf8"));
    return value && typeof value.profiles === "object" ? value.profiles : {};
  } catch {
    return {};
  }
}

/** Records: extension profileId → Chrome profile folder (with names, to match the profile parameter). */
export async function rememberProfile(dataDir, hub, chrome) {
  if (!PROFILE_DIR_PATTERN.test(chrome.dir)) throw new Error(`Invalid profile folder: ${chrome.dir}`);
  const profiles = await readProfileMap(dataDir);
  for (const [id, entry] of Object.entries(profiles)) if (entry.dir === chrome.dir && id !== hub.profileId) delete profiles[id];
  profiles[hub.profileId] = { dir: chrome.dir, chromeName: chrome.name, email: hub.email || chrome.email || "", name: hub.name, updated: new Date().toISOString() };
  const file = mapFile(dataDir);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(`${file}.tmp`, `${JSON.stringify({ profiles }, null, 2)}\n`, { mode: 0o600 });
  await rename(`${file}.tmp`, file);
}

/** Finds a recorded profile by its extension name, Chrome display name, email, part before @, id or folder. */
export function matchProfile(profiles, wanted) {
  const value = String(wanted).trim().toLowerCase();
  const entries = Object.entries(profiles).map(([profileId, entry]) => ({ profileId, ...entry }));
  const tests = [
    (e) => e.name?.toLowerCase() === value,
    (e) => e.profileId === value,
    (e) => e.email && e.email.toLowerCase() === value,
    (e) => e.dir.toLowerCase() === value,
    (e) => e.chromeName?.toLowerCase() === value,
    (e) => e.email && e.email.toLowerCase().split("@")[0] === value,
  ];
  for (const test of tests) {
    const found = entries.filter(test);
    // Display names can repeat across profiles (e.g. two "Work" profiles): do not guess then.
    if (found.length === 1) return found[0];
    if (found.length > 1) return null;
  }
  return null;
}

/**
 * Chrome profile folder whose extension has this profileId: the extension keeps profileId in chrome.storage.local,
 * stored in "<profile>/Local Extension Settings/<extension id>/". Accurate even when several profiles share an email.
 */
export async function profileDirOf(profileId, extensionId, chromeDir = CHROME_DIR) {
  const needle = Buffer.from(profileId);
  const found = [];
  for (const dir of await readdir(chromeDir).catch(() => [])) {
    if (!PROFILE_DIR_PATTERN.test(dir)) continue;
    const store = path.join(chromeDir, dir, "Local Extension Settings", extensionId);
    for (const name of await readdir(store).catch(() => [])) {
      if (!/\.(log|ldb)$/.test(name)) continue;
      const data = await readFile(path.join(store, name)).catch(() => null);
      if (data?.includes(needle)) {
        found.push(dir);
        break;
      }
    }
  }
  return found.length === 1 ? found[0] : null;
}

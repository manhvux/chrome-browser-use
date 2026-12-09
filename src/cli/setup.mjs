// npm run setup [-- <profile name | folder | number> ...]
// Guides the user through loading the extension into each Google Chrome profile: opens that profile's window and
// chrome://extensions, shows the extension/ folder in the file manager for drag and drop, waits for the extension
// to connect, then opens the page where "Allow access to file URLs" is turned on.
// Chrome does not let programs install extensions that are not on the Chrome Web Store, so the drag and drop step
// is done by the user, once per profile.
import { createInterface } from "node:readline/promises";
import { Bridge } from "../bridge/bridge.mjs";
import { DATA_DIR, listHubs } from "../bridge/hubs.mjs";
import { extensionId, install } from "../bridge/install.mjs";
import { chromeProfiles, matchProfile, profileDirOf, readProfileMap, rememberProfile } from "../bridge/profiles.mjs";
import { copyToClipboard, openChrome, openExtensionsTab, revealFolder } from "../platform/chrome.mjs";
import { EXTENSION_DIR, IS_MAC, IS_WINDOWS } from "../platform/paths.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const bold = (text) => (process.stdout.isTTY ? `\x1b[1m${text}\x1b[0m` : text);
const green = (text) => (process.stdout.isTTY ? `\x1b[32m${text}\x1b[0m` : text);
const dim = (text) => (process.stdout.isTTY ? `\x1b[2m${text}\x1b[0m` : text);

const label = (profile) => `${profile.name}${profile.email ? ` (${profile.email})` : ""} [${profile.dir}]`;

/** Match each connected extension to its Chrome profile folder and record it in the profile map. */
async function mapConnected(profiles, hubs, id) {
  for (const hub of hubs) {
    const dir = await profileDirOf(hub.profileId, id);
    const profile = profiles.find((candidate) => candidate.dir === dir);
    if (profile) await rememberProfile(DATA_DIR, hub, profile);
  }
}

async function status(profiles) {
  const hubs = await listHubs();
  const map = await readProfileMap(DATA_DIR);
  return profiles.map((profile) => {
    const entry = Object.entries(map).find(([, value]) => value.dir === profile.dir);
    const hub = entry ? hubs.find((candidate) => candidate.profileId === entry[0]) : null;
    return { ...profile, hub, state: hub ? "connected" : profile.installed ? "installed" : "missing", aiName: entry?.[1].name };
  });
}

function describeState(profile) {
  if (profile.state === "connected") return green(`✓ connected (the AI calls it profile "${profile.hub.name}")`);
  if (profile.state === "installed") return "✓ extension loaded (not connected: no window of this profile is open)";
  return dim("– extension not loaded");
}

async function openExtensionsPage(profile) {
  await openChrome({ profileDirectory: profile.dir });
  await sleep(1_500);
  // Chrome ignores chrome:// URLs given on the command line. On macOS the tab is opened with AppleScript in the
  // window that just came to the front (macOS may ask to let the terminal control Google Chrome); elsewhere the
  // address is put on the clipboard.
  const opened = await openExtensionsTab();
  const copied = opened ? false : await copyToClipboard("chrome://extensions/");
  await revealFolder(EXTENSION_DIR);
  return { opened, copied };
}

async function waitForHub(before, profile, id, { timeout = 5 * 60_000 } = {}) {
  const started = Date.now();
  let dots = 0;
  while (Date.now() - started < timeout) {
    const hubs = await listHubs();
    const fresh = hubs.filter((hub) => !before.has(hub.profileId));
    let found = null;
    for (const hub of fresh) if ((await profileDirOf(hub.profileId, id)) === profile.dir) found = hub;
    // Chrome writes extension storage to disk a few seconds late: meanwhile match by email if only one new hub has it.
    if (!found && Date.now() - started > 10_000) {
      const sameEmail = profile.email ? fresh.filter((hub) => hub.email?.toLowerCase() === profile.email.toLowerCase()) : [];
      if (sameEmail.length === 1) found = sameEmail[0];
    }
    if (found) {
      if (process.stdout.isTTY) process.stdout.write("\n");
      return found;
    }
    if (process.stdout.isTTY && ++dots % 4 === 0) process.stdout.write(".");
    await sleep(500);
  }
  if (process.stdout.isTTY) process.stdout.write("\n");
  return null;
}

/** Current hub of a profileId (the extension reloads when file access is turned on, so the host port changes). */
async function hubOf(profileId, timeout = 15_000) {
  for (const started = Date.now(); Date.now() - started < timeout; await sleep(500)) {
    const hub = (await listHubs()).find((candidate) => candidate.profileId === profileId);
    if (hub) return hub;
  }
  return null;
}

async function extensionStatus(profileId) {
  const hub = await hubOf(profileId);
  if (!hub) return null;
  const bridge = await Bridge.open(hub).catch(() => null);
  if (!bridge) return null;
  try {
    return { bridge, status: await bridge.call("status", {}, { timeout: 5_000 }) };
  } catch {
    bridge.close();
    return null;
  }
}

async function ensureFileAccess(profileId) {
  const first = await extensionStatus(profileId);
  if (!first) return false;
  if (first.status.fileAccess) {
    first.bridge.close();
    return true;
  }
  await first.bridge.call("extension.details", {}, { timeout: 5_000 }).catch(() => {});
  first.bridge.close();
  console.log(`  ${bold("Last step:")} on the details page that just opened, turn on ${bold("Allow access to file URLs")} (needed for file uploads).`);
  for (const started = Date.now(); Date.now() - started < 3 * 60_000; await sleep(1_000)) {
    const current = await extensionStatus(profileId);
    if (current) {
      current.bridge.close();
      if (current.status.fileAccess) return true;
    }
  }
  return false;
}

async function setupProfile(profile) {
  console.log(`\n${bold(`▶ ${label(profile)}`)}`);
  // A connected hub not yet recorded for any profile (e.g. an earlier setup was interrupted) is still accepted.
  const mapped = await readProfileMap(DATA_DIR);
  const before = new Set((await listHubs()).map((hub) => hub.profileId).filter((id) => mapped[id] && mapped[id].dir !== profile.dir));
  if (profile.state === "installed") {
    console.log("  The extension is loaded; opening a window of this profile so it connects…");
    await openChrome({ profileDirectory: profile.dir });
  } else {
    const { opened, copied } = await openExtensionsPage(profile);
    const fileManager = IS_MAC ? "Finder" : IS_WINDOWS ? "File Explorer" : "the file manager";
    console.log(`  Opened a Chrome window of profile "${profile.name}"${opened ? " with chrome://extensions" : ""}, and ${fileManager} at the extension folder.`);
    if (!opened) {
      const keys = IS_MAC ? "Cmd+L, Cmd+V" : "Ctrl+L, Ctrl+V";
      console.log(copied
        ? `  Open the Extensions page: press ${keys} (${bold("chrome://extensions/")} is on the clipboard) and Enter.`
        : `  Open the Extensions page: type ${bold("chrome://extensions/")} in the address bar of that window and press Enter.`);
    }
    console.log(`  1. Turn on ${bold("Developer mode")} (top right of the Extensions page).`);
    console.log(`  2. Drag the ${bold("extension")} folder onto the page (or click Load unpacked and choose ${EXTENSION_DIR}).`);
    console.log(dim("  Waiting for the extension to connect (up to 5 minutes, Ctrl+C to stop)"));
  }
  const hub = await waitForHub(before, profile, await extensionId(), { timeout: profile.state === "installed" ? 30_000 : 5 * 60_000 });
  if (!hub) {
    console.log("  ✗ The extension did not connect. Click the extension icon to see the error, then run npm run setup again.");
    return false;
  }
  if (profile.email && hub.email && hub.email.toLowerCase() !== profile.email.toLowerCase()) {
    console.log(`  ✗ The extension that connected belongs to ${hub.email}, not this profile. Load it in the "${profile.name}" window.`);
    return false;
  }
  await rememberProfile(DATA_DIR, hub, profile);
  console.log(green(`  ✓ Connected. The AI picks this profile with browser_open {profile: "${hub.name}"}${hub.name !== profile.name ? ` or "${profile.name}"` : ""}.`));
  const fileAccess = await ensureFileAccess(hub.profileId);
  console.log(fileAccess ? green("  ✓ File access is on (uploads work).") : "  ! Allow access to file URLs is off: uploads fail until it is turned on.");
  return true;
}

function choose(list, answers) {
  const picked = new Set();
  for (const raw of answers.flatMap((answer) => answer.split(",")).map((value) => value.trim()).filter(Boolean)) {
    const number = Number(raw);
    const byIndex = Number.isInteger(number) && number >= 1 && number <= list.length ? list[number - 1] : null;
    const lower = raw.toLowerCase();
    const byName = list.filter((profile) => profile.dir.toLowerCase() === lower || profile.name.toLowerCase() === lower
      || (profile.email && (profile.email.toLowerCase() === lower || profile.email.toLowerCase().split("@")[0] === lower)));
    if (byIndex) picked.add(byIndex);
    else if (byName.length === 1) picked.add(byName[0]);
    else if (byName.length > 1) throw new Error(`"${raw}" matches several profiles (${byName.map(label).join(", ")}); use the number or the folder.`);
    else throw new Error(`No profile "${raw}".`);
  }
  return [...picked];
}

export async function setup(args = []) {
  const id = await extensionId();
  await install();
  console.log(`${bold("Browser Use MCP for Chrome")}: native host installed (extension id ${id}).`);
  let profiles = await chromeProfiles(id);
  if (!profiles.length) throw new Error("Could not read the Google Chrome profiles (has Chrome been opened on this computer?).");
  await mapConnected(profiles, await listHubs(), id);
  profiles = await status(profiles);

  console.log("\nGoogle Chrome profiles on this computer:");
  profiles.forEach((profile, index) => console.log(`  ${String(index + 1).padStart(2)}. ${label(profile)} — ${describeState(profile)}`));

  let selected;
  if (args.length) selected = choose(profiles, args);
  else {
    if (!process.stdin.isTTY) throw new Error("Name the profiles to set up, e.g. npm run setup -- \"Profile 1\"");
    const pending = profiles.filter((profile) => profile.state !== "connected");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`\nProfiles the AI may use (numbers or names, comma separated; Enter to skip): `);
    rl.close();
    selected = choose(profiles, [answer]);
    if (!selected.length) {
      console.log(pending.length ? "No profile chosen." : "Every profile is connected.");
      return 0;
    }
  }
  let done = 0;
  for (const profile of selected) {
    if (profile.state === "connected") {
      console.log(`\n${bold(`▶ ${label(profile)}`)}\n${green(`  ✓ Connected (profile "${profile.hub.name}").`)}`);
      const fileAccess = await ensureFileAccess(profile.hub.profileId);
      if (!fileAccess) console.log("  ! Allow access to file URLs is off: uploads fail until it is turned on.");
      done++;
    } else if (await setupProfile(profile)) done++;
  }
  console.log(`\n${done}/${selected.length} profile(s) ready. Check any time with npm run status.`);
  const map = await readProfileMap(DATA_DIR);
  const sample = selected.map((profile) => matchProfile(map, profile.dir)).find(Boolean);
  if (sample) console.log(`The MCP server can open closed profiles too: browser_open {profile: "${sample.name}"} opens ${sample.dir} when it has no window.`);
  return done;
}

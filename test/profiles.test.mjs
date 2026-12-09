import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chromeProfiles, matchProfile, readProfileMap, rememberProfile } from "../src/bridge/profiles.mjs";
import { openChrome, serveLaunchRequest } from "../src/platform/launcher.mjs";
import { PassThrough } from "node:stream";

const ID = "cknacnnipbhbdoeldfmoffgfpgfajbno";

test("Chrome profiles are read from Local State with their install state", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "chrome-profiles-"));
  try {
    await writeFile(path.join(dir, "Local State"), JSON.stringify({ profile: { info_cache: {
      "Profile 11": { name: "Personal", user_name: "me@example.com" },
      Default: { name: "Person 1", user_name: "" },
      "System Profile": { name: "System" },
    } } }));
    await mkdir(path.join(dir, "Profile 11"));
    await writeFile(path.join(dir, "Profile 11", "Secure Preferences"), JSON.stringify({ extensions: { settings: { [ID]: {} } } }));
    const profiles = await chromeProfiles(ID, dir);
    assert.deepEqual(profiles, [
      { dir: "Default", name: "Person 1", email: "", installed: false },
      { dir: "Profile 11", name: "Personal", email: "me@example.com", installed: true },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the profile map matches names and refuses ambiguous display names", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "chrome-profile-map-"));
  try {
    await rememberProfile(dataDir, { profileId: "chrome-aaaa1111", name: "acme", email: "team@example.com" }, { dir: "Profile 3", name: "Work", email: "team@example.com" });
    await rememberProfile(dataDir, { profileId: "chrome-bbbb2222", name: "me@example.com", email: "me@example.com" }, { dir: "Profile 10", name: "Work", email: "me@example.com" });
    const file = path.join(dataDir, "ext-bridge", "profiles.json");
    // Windows has no POSIX permission bits.
    if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o077, 0);
    const map = await readProfileMap(dataDir);
    assert.equal(matchProfile(map, "acme").dir, "Profile 3");
    assert.equal(matchProfile(map, "me").dir, "Profile 10");
    assert.equal(matchProfile(map, "profile 10").dir, "Profile 10");
    assert.equal(matchProfile(map, "Work"), null, "two profiles share the display name");
    // Recording the same folder with a new id (extension reinstalled) replaces the old entry.
    await rememberProfile(dataDir, { profileId: "chrome-cccc3333", name: "acme", email: "team@example.com" }, { dir: "Profile 3", name: "Work", email: "team@example.com" });
    assert.deepEqual(Object.keys(JSON.parse(await readFile(file, "utf8")).profiles).sort(), ["chrome-bbbb2222", "chrome-cccc3333"]);
    await assert.rejects(rememberProfile(dataDir, { profileId: "x" }, { dir: "../evil", name: "x" }), /Invalid profile folder/);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("only Chrome profile folder names reach the open command", async () => {
  await assert.rejects(openChrome({ profileDirectory: "--user-data-dir=/tmp/x" }), /Invalid profile folder/);
  const input = new PassThrough();
  const output = new PassThrough();
  const opened = [];
  input.end(`${JSON.stringify({ token: "t".repeat(64), profileDirectory: "Profile 1 --evil" })}\n`);
  const reply = await serveLaunchRequest(async (options) => opened.push(options), { token: "t".repeat(64) }, input, output);
  assert.equal(reply.code, "INVALID_ARGUMENTS");
  assert.equal(opened.length, 0);
});

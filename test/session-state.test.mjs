import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SessionStore } from "../src/server/session-state.mjs";

async function tempFile() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "cbu-state-"));
  return { file: path.join(dir, "ext-bridge", "sessions.json"), cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test("a restarted server of the same client gets back its profile and tab", async () => {
  const { file, cleanup } = await tempFile();
  try {
    const first = new SessionStore(file, { owner: 100 });
    first.update((entry) => { entry.profile = "work@example.com"; });
    await first.update((entry) => { entry.tabs = { "chrome-1": 42 }; });
    const restarted = new SessionStore(file, { owner: 100 });
    const entry = await restarted.read();
    assert.equal(entry.profile, "work@example.com");
    assert.equal(entry.tabs["chrome-1"], 42);
  } finally {
    await cleanup();
  }
});

test("clients do not see each other's entries, and entries of closed clients are dropped", async () => {
  const { file, cleanup } = await tempFile();
  try {
    const living = new Set([200]);
    const isAlive = (pid) => living.has(pid);
    await new SessionStore(file, { owner: 200, isAlive }).update((entry) => { entry.profile = "a"; });
    await new SessionStore(file, { owner: 300, isAlive }).update((entry) => { entry.profile = "b"; });
    assert.equal((await new SessionStore(file, { owner: 200, isAlive }).read()).profile, "a");
    living.delete(200);
    await new SessionStore(file, { owner: 300, isAlive }).update((entry) => { entry.tabs = {}; });
    assert.deepEqual(Object.keys(JSON.parse(await readFile(file, "utf8"))), ["300"]);
  } finally {
    await cleanup();
  }
});

test("old entries expire and a broken file is ignored", async () => {
  const { file, cleanup } = await tempFile();
  try {
    let now = Date.parse("2026-12-09T00:00:00Z");
    const store = new SessionStore(file, { owner: 400, now: () => now, isAlive: () => true });
    await store.update((entry) => { entry.profile = "a"; });
    now += 13 * 60 * 60 * 1000;
    assert.deepEqual(await store.read(), {});
    await writeFile(file, "{not json");
    assert.deepEqual(await store.read(), {});
    await store.update((entry) => { entry.profile = "b"; });
    assert.equal((await store.read()).profile, "b");
  } finally {
    await cleanup();
  }
});

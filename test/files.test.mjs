import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { uploadPaths, uploadRoots } from "../src/server/files.mjs";

const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "upload-paths-")));
after(() => rm(base, { recursive: true, force: true }));
const dataDir = path.join(base, "data");
const other = path.join(base, "social-video-mcp", "data", "projects", "clip");
await mkdir(other, { recursive: true });
await mkdir(path.join(dataDir, "profiles", "default"), { recursive: true });
await mkdir(path.join(base, ".ssh"));
const clip = path.join(other, "final-clip1.mp4");
await writeFile(clip, "video");
await writeFile(path.join(base, ".ssh", "notes.txt"), "x");
await writeFile(path.join(other, "server.pem"), "x");
await writeFile(path.join(dataDir, "profiles", "default", "Cookies"), "x");
await symlink(path.join(base, ".ssh", "notes.txt"), path.join(other, "link.txt"));
const roots = [base];

test("absolute path from another MCP folder is accepted", async () => {
  assert.deepEqual(await uploadPaths(dataDir, [clip], roots), [clip]);
});

test("bare names still resolve inside uploads", async () => {
  await writeFile(path.join(dataDir, "uploads", "a.png"), "x");
  assert.deepEqual(await uploadPaths(dataDir, ["a.png"], roots), [path.join(dataDir, "uploads", "a.png")]);
  await assert.rejects(uploadPaths(dataDir, ["../a.png"], roots));
});

test("hidden folders, secrets, symlinks into them and the Chrome profile are refused", async () => {
  for (const file of [
    path.join(base, ".ssh", "notes.txt"),
    path.join(other, "server.pem"),
    path.join(other, "link.txt"),
    path.join(dataDir, "profiles", "default", "Cookies"),
  ]) {
    await assert.rejects(uploadPaths(dataDir, [file], roots), /Refusing to upload/, file);
  }
});

test("paths outside the allowed roots or missing files are refused", async () => {
  await assert.rejects(uploadPaths(dataDir, [clip], [path.join(base, "elsewhere")]), /outside the folders allowed/);
  await assert.rejects(uploadPaths(dataDir, [path.join(other, "missing.mp4")], roots), /Regular file not found/);
});

test("upload roots default to home and honour CHROME_MCP_UPLOAD_DIRS", () => {
  assert.deepEqual(uploadRoots({}), [os.homedir()]);
  assert.deepEqual(uploadRoots({ CHROME_MCP_UPLOAD_DIRS: `~/Videos${path.delimiter}/tmp/x` }), [path.join(os.homedir(), "Videos"), path.resolve("/tmp/x")]);
});

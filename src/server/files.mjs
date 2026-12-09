import { lstat, mkdir, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export async function filesDirectory(dataDir, name) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const directory = path.join(await realpath(dataDir), name);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory() || (await realpath(directory)) !== directory) {
    throw new Error(`The ${name} folder must be directly inside the MCP data folder.`);
  }
  return directory;
}

// Folders that absolute upload paths may point into. The default is the home folder;
// set CHROME_MCP_UPLOAD_DIRS (separated by ":") to narrow it.
export function uploadRoots(env = process.env) {
  const value = env.CHROME_MCP_UPLOAD_DIRS?.trim();
  const roots = value ? value.split(path.delimiter).filter(Boolean) : [os.homedir()];
  return roots.map((root) => path.resolve(root.replace(/^~(?=$|\/)/, os.homedir())));
}

const SECRET_FILE = /^(id_[a-z0-9]+(\.pub)?|.*\.(pem|key|p12|pfx|keychain(-db)?|kdbx|ovpn))$/i;

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function absoluteUploadPath(dataDir, name, roots) {
  const file = await realpath(name).catch((error) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  });
  if (!file || !(await lstat(file)).isFile()) throw new Error(`Regular file not found: ${JSON.stringify(name)}.`);
  const realRoots = await Promise.all(roots.map((root) => realpath(root).catch(() => null)));
  const root = realRoots.filter(Boolean).find((candidate) => inside(candidate, file));
  if (!root) {
    throw new Error(`File ${JSON.stringify(name)} is outside the folders allowed for upload (${roots.join(", ")}). Set CHROME_MCP_UPLOAD_DIRS to allow more.`);
  }
  const segments = path.relative(root, file).split(path.sep);
  const home = await realpath(os.homedir());
  // Windows keeps app settings and browser profiles in AppData; its temp folder (AppData\Local\Temp) stays allowed,
  // because other tools write their output there.
  const temp = await realpath(os.tmpdir()).catch(() => os.tmpdir());
  const blocked = segments.some((segment) => segment.startsWith("."))
    || inside(path.join(home, "Library"), file)
    || (inside(path.join(home, "AppData"), file) && !inside(temp, file))
    || SECRET_FILE.test(path.basename(file));
  // The MCP data folder may hold Chrome profile data (cookies, sign-in sessions): only uploads and downloads are allowed.
  const data = await realpath(dataDir).catch(() => path.resolve(dataDir));
  const dataBlocked = inside(data, file) && !["uploads", "downloads"].some((name) => inside(path.join(data, name), file));
  if (blocked || dataBlocked) throw new Error(`Refusing to upload ${JSON.stringify(name)}: it is a hidden file, system configuration, a secret key or Chrome profile data.`);
  return file;
}

export async function uploadPaths(dataDir, names, roots = uploadRoots()) {
  const directory = await filesDirectory(dataDir, "uploads");
  return Promise.all(names.map(async (name) => {
    if (path.isAbsolute(name) || /^~(\/|$)/.test(name)) {
      return absoluteUploadPath(dataDir, path.resolve(name.replace(/^~(?=$|\/)/, os.homedir())), roots);
    }
    if (name === "." || name === ".." || /[/\\:\x00-\x1f]/.test(name)) {
      throw new Error("Pass a file name in the uploads folder (for example cover.png) or an absolute path (for example /Users/name/Videos/clip.mp4).");
    }
    const file = path.join(directory, name);
    const entry = await lstat(file).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!entry?.isFile()) throw new Error(`Regular file not found: ${JSON.stringify(name)} in ${directory}.`);
    return file;
  }));
}

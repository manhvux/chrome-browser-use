// macOS only: install / remove the LaunchAgent that opens Chrome for the MCP server when the server runs in an app
// sandbox (see launcher.mjs). npm run launcher:install | launcher:uninstall | launcher:status
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LAUNCHER_LABEL, LEGACY_LAUNCHER_LABEL, launcherConfig, launcherMarker } from "./launcher.mjs";
import { DATA_DIR } from "./paths.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const dataDir = DATA_DIR;
const marker = launcherMarker(dataDir);
const plistOf = (label) => path.join(os.homedir(), "Library", "LaunchAgents", `${label}.plist`);
const plistPath = plistOf(LAUNCHER_LABEL);
const logPath = path.join(os.homedir(), "Library", "Logs", "chrome-browser-use-launcher.log");
const domain = `gui/${process.getuid?.()}`;

const xml = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function launchctl(...args) {
  return new Promise((resolve) => {
    execFile("/bin/launchctl", args, (error, stdout, stderr) => resolve({ ok: !error, output: `${stdout}${stderr}`.trim() }));
  });
}

function plist(port) {
  const args = [process.execPath, path.join(scriptDir, "launcher-run.mjs"), dataDir];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHER_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((arg) => `    <string>${xml(arg)}</string>`).join("\n")}
  </array>
  <key>inetdCompatibility</key>
  <dict>
    <key>Wait</key>
    <false/>
  </dict>
  <key>Sockets</key>
  <dict>
    <key>Listener</key>
    <dict>
      <key>SockNodeName</key>
      <string>127.0.0.1</string>
      <key>SockServiceName</key>
      <string>${port}</string>
    </dict>
  </dict>
  <key>AbandonProcessGroup</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardErrorPath</key>
  <string>${xml(logPath)}</string>
</dict>
</plist>
`;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** The LaunchAgent of versions before 4.0 (com.inspireui label). */
async function removeLegacy() {
  await launchctl("bootout", `${domain}/${LEGACY_LAUNCHER_LABEL}`);
  await fs.rm(plistOf(LEGACY_LAUNCHER_LABEL), { force: true });
}

async function install() {
  // Keep the port and token on reinstall so running servers need not reread the config.
  const previous = await launcherConfig(dataDir);
  const port = previous?.port ?? (await freePort());
  const token = previous?.token ?? randomBytes(32).toString("hex");
  await fs.mkdir(path.dirname(marker), { recursive: true });
  await fs.mkdir(path.dirname(plistPath), { recursive: true });
  await fs.mkdir(path.dirname(logPath), { recursive: true });
  await launchctl("bootout", `${domain}/${LAUNCHER_LABEL}`);
  await removeLegacy();
  await fs.writeFile(plistPath, plist(port));
  const loaded = await launchctl("bootstrap", domain, plistPath);
  if (!loaded.ok) throw new Error(`launchctl bootstrap failed: ${loaded.output}`);
  const config = { label: LAUNCHER_LABEL, port, token, plist: plistPath, node: process.execPath, installedAt: new Date().toISOString() };
  await fs.writeFile(marker, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  console.log(`Installed LaunchAgent ${LAUNCHER_LABEL} (127.0.0.1:${port}).`);
  console.log(`  plist: ${plistPath}`);
  console.log(`  log:   ${logPath}`);
  console.log(`  node:  ${process.execPath} (reinstall after changing the Node version)`);
}

async function uninstall() {
  await launchctl("bootout", `${domain}/${LAUNCHER_LABEL}`);
  await fs.rm(plistPath, { force: true });
  await fs.rm(marker, { force: true });
  await removeLegacy();
  console.log(`Removed LaunchAgent ${LAUNCHER_LABEL}. The MCP server now opens Chrome itself (this fails inside an app sandbox).`);
}

async function status() {
  const loaded = await launchctl("print", `${domain}/${LAUNCHER_LABEL}`);
  const config = await launcherConfig(dataDir);
  console.log(`LaunchAgent ${LAUNCHER_LABEL}: ${loaded.ok ? "loaded" : "not loaded"}; the MCP server ${config ? `uses the launcher at 127.0.0.1:${config.port}` : "does not use a launcher"}.`);
  if (!loaded.ok || !config) process.exitCode = 1;
}

if (process.platform !== "darwin") {
  console.error("The LaunchAgent is macOS only. On Windows and Linux the MCP server opens Chrome itself.");
  process.exit(1);
}

const command = process.argv[2] ?? "install";
const actions = { install, uninstall, status };
if (!actions[command]) {
  console.error(`Unknown command: ${command}. Use install, uninstall or status.`);
  process.exit(1);
}
try {
  await actions[command]();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

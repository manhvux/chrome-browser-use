// Entry point of the LaunchAgent (launchd, inetd style): stdin/stdout is the connection from the MCP server, logs go to stderr.
import path from "node:path";
import { launcherConfig, openChrome, serveLaunchRequest } from "./launcher.mjs";
import { DATA_DIR } from "./paths.mjs";

const dataDir = process.argv[2] ? path.resolve(process.argv[2]) : DATA_DIR;
const log = (line) => console.error(`${new Date().toISOString()} ${line}`);

const config = await launcherConfig(dataDir);
if (!config) {
  log(`No launcher config in ${dataDir}. Run npm run launcher:install.`);
  process.stdout.write(`${JSON.stringify({ ok: false, code: "LAUNCHER_FAILED", message: "The launcher is not installed." })}\n`);
} else {
  await serveLaunchRequest(openChrome, config, process.stdin, process.stdout, log);
}
// The connection ends when this process exits; Chrome was started by LaunchServices and keeps running.
process.exit(0);

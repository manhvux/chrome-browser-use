#!/usr/bin/env node
// Command line for Browser Use MCP for Chrome. Run without arguments for help.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tty = process.stdout.isTTY;
const bold = (text) => (tty ? `\x1b[1m${text}\x1b[0m` : text);

const HELP = `${bold("Browser Use MCP for Chrome")}: lets AI assistants work in your everyday Chrome.

Usage: chrome-browser-use <command> [options]   (or: npm run <command> -- [options])

Commands:
  setup [profile ...]     Install the native host, then load the extension into Chrome profiles step by step.
                          Profiles can be given by number, name, email or folder ("Profile 1").
  status                  Show the native host registrations and the connected Chrome profiles.
  config                  Print the MCP client configuration (Claude, Codex, Gemini, Cursor, ...).
  install                 Install or repair only the native messaging host (after moving the folder or
                          changing the Node version).
  uninstall               Remove the native messaging host (and the macOS LaunchAgent).
  launcher <install|uninstall|status>
                          macOS only: LaunchAgent that lets sandboxed MCP clients start Chrome.
  serve                   Run the MCP server on stdio (what MCP clients start).

Options:
  --user-data-dir <dir>   install/uninstall/status for a Chrome started with --user-data-dir (testing).
`;

function option(args, name) {
  const index = args.indexOf(name);
  if (index < 0) return { value: undefined, rest: args };
  return { value: args[index + 1], rest: args.filter((_, i) => i !== index && i !== index + 1) };
}

async function status(userDataDir) {
  const { extensionId, registrations } = await import("../src/bridge/install.mjs");
  const { DATA_DIR, listHubs } = await import("../src/bridge/hubs.mjs");
  const { readProfileMap } = await import("../src/bridge/profiles.mjs");
  const { version } = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
  console.log(`Browser Use MCP for Chrome ${version}`);
  console.log(`Extension id: ${await extensionId()}`);
  if (!userDataDir) {
    console.log("Native host:");
    for (const { label, ok } of await registrations()) console.log(`  ${ok ? "✓" : "✗"} ${label}`);
  }
  const hubs = await listHubs();
  const map = await readProfileMap(DATA_DIR);
  const where = (hub) => (map[hub.profileId] ? ` [${map[hub.profileId].chromeName} · ${map[hub.profileId].dir}]` : "");
  console.log(hubs.length
    ? `Connected profiles:\n${hubs.map((h) => `  - ${h.name}${h.email && h.email !== h.name ? ` (${h.email})` : ""}${where(h)}, port ${h.port}, pid ${h.pid}`).join("\n")}`
    : "No Chrome profile is connected. Open Chrome, or run `npm run setup` to load the extension into a profile.");
}

async function main() {
  const [command, ...rawArgs] = process.argv.slice(2);
  const { value: userDataDir, rest: args } = option(rawArgs, "--user-data-dir");
  switch (command) {
    case "setup": {
      const { setup } = await import("../src/cli/setup.mjs");
      const { clientInstructions, writeMcpConfig } = await import("../src/cli/config.mjs");
      await setup(args);
      const file = await writeMcpConfig();
      console.log(`\n${bold("Connect your MCP client")} (also saved to ${file}):\n\n${clientInstructions()}`);
      return;
    }
    case "install": {
      const { install } = await import("../src/bridge/install.mjs");
      const { id, wrapper, done } = await install({ userDataDir });
      console.log(`Installed native host (extension id ${id}).\nWrapper: ${wrapper}`);
      for (const line of done) console.log(`  - ${line}`);
      if (!userDataDir) console.log("\nNext: npm run setup  (loads the extension into your Chrome profiles)");
      return;
    }
    case "uninstall": {
      const { uninstall } = await import("../src/bridge/install.mjs");
      const removed = await uninstall({ userDataDir });
      console.log(removed.length ? `Removed:\n${removed.map((file) => `  - ${file}`).join("\n")}` : "Nothing to remove.");
      if (process.platform === "darwin" && !userDataDir) {
        process.argv = [process.argv[0], "launcher", "uninstall"];
        await import("../src/platform/launcher-install.mjs");
      }
      console.log("Remove the extension from chrome://extensions in each profile to finish.");
      return;
    }
    case "status":
      return status(userDataDir);
    case "config": {
      const { clientInstructions, writeMcpConfig } = await import("../src/cli/config.mjs");
      const file = await writeMcpConfig();
      console.log(`${clientInstructions()}\n\n(saved to ${file})`);
      return;
    }
    case "launcher":
      process.argv = [process.argv[0], "launcher", ...args];
      await import("../src/platform/launcher-install.mjs");
      return;
    case "serve":
    case "mcp":
      await import(pathToFileURL(path.join(ROOT, "src", "mcp-server.mjs")).href);
      return;
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return;
    default:
      console.error(`Unknown command: ${command}\n\n${HELP}`);
      process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`✗ ${error.message}`);
  process.exitCode = 1;
});

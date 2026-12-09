// MCP client configuration for this checkout: the command that starts the server, and ready-to-paste snippets.
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { IS_MAC, IS_WINDOWS, ROOT } from "../platform/paths.mjs";

export const SERVER_ID = "chrome-browser-use";
export const SERVER_ENTRY = path.join(ROOT, "src", "mcp-server.mjs");

export function serverCommand() {
  return { command: process.execPath, args: [SERVER_ENTRY] };
}

const quote = (value) => (IS_WINDOWS
  ? `"${value}"`
  : /^[\w./:@=+-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`);

export function mcpConfig() {
  return { mcpServers: { [SERVER_ID]: serverCommand() } };
}

/** Write mcp-config.json (absolute paths for this machine) next to package.json. */
export async function writeMcpConfig() {
  const file = path.join(ROOT, "mcp-config.json");
  await writeFile(file, `${JSON.stringify(mcpConfig(), null, 2)}\n`);
  return file;
}

/** Human-readable instructions for the common MCP clients. */
export function clientInstructions() {
  const { command, args } = serverCommand();
  const line = [command, ...args].map(quote).join(" ");
  const json = JSON.stringify(mcpConfig(), null, 2);
  const sections = [
    ["Claude Code", `claude mcp add --scope user ${SERVER_ID} -- ${line}`],
    ["Codex CLI", `codex mcp add ${SERVER_ID} -- ${line}`],
    ["Gemini CLI", `gemini mcp add --scope user ${SERVER_ID} ${line}`],
    ["Claude Desktop, Cursor, Windsurf, Antigravity and other JSON-configured clients (add to mcpServers)", json],
  ];
  if (IS_MAC) sections.push(["Gemini for Mac (Customize → Connectors → + Custom → Local MCP → Command)", line]);
  return sections.map(([title, body]) => `${title}:\n${body.split("\n").map((row) => `  ${row}`).join("\n")}`).join("\n\n");
}

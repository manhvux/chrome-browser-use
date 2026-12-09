import { constants } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { filesDirectory } from "./files.mjs";

// Error messages from Chrome, Playwright and the SDK can contain request data.
// Keep only predefined codes in the log. Tool handlers report their code through
// errorCodes; these patterns cover errors raised by the SDK before a handler runs.
const errorPatterns = [
  [/Invalid arguments for tool|Input validation error/, "INVALID_ARGUMENTS"],
  [/^Profile .* is in use by Chrome/, "PROFILE_IN_USE"],
  [/^MCP is not connected to profile|^Chrome is not ready/, "BROWSER_NOT_CONNECTED"],
  [/^Google Chrome was not found/, "CHROME_NOT_FOUND"],
  [/kLSNoExecutableErr/, "LAUNCH_SERVICES_NO_EXECUTABLE"],
  [/\bSIGTRAP\b/, "CHROME_SIGTRAP"],
  [/^LaunchServices could not open Chrome/, "LAUNCH_SERVICES_FAILED"],
  [/^Could not start Chrome|^Chrome exited before/, "CHROME_LAUNCH_FAILED"],
  [/^Chrome did not create DevToolsActivePort/, "DEVTOOLS_PORT_MISSING"],
  [/^Chrome wrote the DevTools port|^Chrome disconnected before/, "DEVTOOLS_UNREACHABLE"],
  [/\bEACCES\b|\bEPERM\b|DevTools connection was refused/, "ACCESS_DENIED"],
  [/^locator\.click: Timeout/, "CLICK_TIMEOUT"],
  [/^locator\.fill: Timeout/, "FILL_TIMEOUT"],
  [/^locator\.evaluate: Timeout/, "LOCATOR_TIMEOUT"],
  [/\bTimeoutError\b|Timeout \d+ms exceeded|: timeout/, "TIMEOUT"],
  [/strict mode violation/, "AMBIGUOUS_SELECTOR"],
  [/^Ref is not from the snapshot|^The page or snapshot just changed/, "STALE_SNAPSHOT"],
  [/has been closed|Target closed/, "TARGET_CLOSED"],
  [/^Regular file not found/, "LOCAL_FILE_UNAVAILABLE"],
];

export class LoggingStdioTransport extends StdioServerTransport {
  constructor(dataDir, toolNames) {
    super();
    this.dataDir = dataDir;
    this.pending = new Map();
    /** requestId → error code set by the tool handler (see errors.mjs). */
    this.errorCodes = new Map();
    this.logUnavailable = false;

    this.onmessage = (message) => {
      if (message.method === "tools/call" && "id" in message) {
        const name = message.params?.name;
        const tool = toolNames.has(name) ? name : "unknown";
        this.pending.set(message.id, { tool, started: performance.now() });
      } else if (message.method === "notifications/cancelled") {
        void this.finish(message.params?.requestId, "cancelled");
      }
    };
    this.onclose = () => {
      for (const id of this.pending.keys()) void this.finish(id, "interrupted");
    };
  }

  async send(message) {
    if (("result" in message || "error" in message) && this.pending.has(message.id)) {
      const failed = "error" in message || message.result?.isError === true;
      const text = failed
        ? message.error?.message ?? message.result?.content?.find((entry) => entry.type === "text")?.text
        : undefined;
      await this.finish(message.id, failed ? "error" : "ok", text, message.error?.code);
    }
    return super.send(message);
  }

  async finish(id, status, text, rpcCode) {
    const request = this.pending.get(id);
    const handlerCode = this.errorCodes.get(id);
    this.errorCodes.delete(id);
    if (!request) return;
    this.pending.delete(id);
    const event = {
      timestamp: new Date().toISOString(),
      tool: request.tool,
      durationMs: Math.round(performance.now() - request.started),
      status,
    };
    if (status === "error") {
      const known = errorPatterns.find(([pattern]) => pattern.test(text ?? ""));
      event.errorCode = request.tool === "unknown" ? "UNKNOWN_TOOL" : handlerCode ?? known?.[1] ?? "TOOL_ERROR";
      if (typeof rpcCode === "number") event.rpcCode = rpcCode;
    }

    try {
      const directory = await filesDirectory(this.dataDir, "logs");
      const flag = constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0);
      await writeFile(path.join(directory, "mcp.jsonl"), `${JSON.stringify(event)}\n`, { flag, mode: 0o600 });
    } catch {
      if (!this.logUnavailable) {
        this.logUnavailable = true;
        console.error("chrome-browser-use: could not write the MCP log file.");
      }
    }
  }
}

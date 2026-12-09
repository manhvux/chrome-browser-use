// Native messaging host: Chrome starts this file when the extension calls connectNative.
// Each Chrome profile has its own extension, so it gets its own host process.
// The host opens a TCP port on 127.0.0.1 (token protected) for MCP servers to connect to, then relays commands both ways.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:net";
import { removeHub, writeHub } from "./hubs.mjs";

const token = randomBytes(32).toString("hex");
const clients = new Set();
const pending = new Map();
let nextId = 1;
let identity = null;
let hubFile = null;

// ───────────── Native messaging protocol: 4-byte length (little-endian) + JSON ─────────────

function sendToChrome(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([header, body]));
}

let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 4) {
    const size = buffer.readUInt32LE(0);
    if (buffer.length < 4 + size) break;
    const body = buffer.subarray(4, 4 + size);
    buffer = buffer.subarray(4 + size);
    try {
      onChromeMessage(JSON.parse(body.toString("utf8"))).catch((error) => console.error("native host:", error));
    } catch (error) {
      console.error("native host: bad message", error);
    }
  }
});

async function onChromeMessage(message) {
  if (message.type === "hello") {
    const previous = hubFile;
    identity = { name: message.name, email: message.email, profileId: message.profileId, version: message.version };
    hubFile = await writeHub({ ...identity, port: server.address().port, token, pid: process.pid });
    if (previous && previous !== hubFile) await removeHub(previous);
    return;
  }
  if (message.type === "response") {
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    const reply = { id: entry.clientId, ...(message.error ? { error: message.error } : { result: message.result }) };
    if (!entry.socket.destroyed) entry.socket.write(`${JSON.stringify(reply)}\n`);
  }
}

// ───────────── Port for MCP servers: one JSON message per line ─────────────

const server = createServer((socket) => {
  let authed = false;
  let lineBuffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    lineBuffer += chunk;
    if (lineBuffer.length > 2_000_000) socket.destroy();
    let index;
    while ((index = lineBuffer.indexOf("\n")) >= 0) {
      const line = lineBuffer.slice(0, index);
      lineBuffer = lineBuffer.slice(index + 1);
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        socket.destroy();
        return;
      }
      if (!authed) {
        const given = Buffer.from(String(message.token ?? ""));
        const expected = Buffer.from(token);
        if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
          socket.end(`${JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Wrong token." } })}\n`);
          return;
        }
        authed = true;
        clients.add(socket);
        socket.write(`${JSON.stringify({ hello: identity })}\n`);
        continue;
      }
      const id = nextId++;
      pending.set(id, { socket, clientId: message.id });
      sendToChrome({ type: "request", id, method: message.method, params: message.params });
    }
  });
  socket.on("close", () => {
    clients.delete(socket);
    for (const [id, entry] of pending) if (entry.socket === socket) pending.delete(id);
  });
  socket.on("error", () => {});
});

server.listen(0, "127.0.0.1");

// Chrome closes stdin when the extension disconnects or Chrome quits.
async function shutdown() {
  if (hubFile) await removeHub(hubFile).catch(() => {});
  for (const socket of clients) socket.destroy();
  server.close();
  process.exit(0);
}
process.stdin.on("end", shutdown);
process.stdin.on("close", shutdown);
process.on("SIGTERM", shutdown);

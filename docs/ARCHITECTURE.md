# Architecture

```text
MCP client ──stdio──▶ src/mcp-server.mjs ──TCP 127.0.0.1 + token──▶ src/bridge/native-host.mjs ──native messaging──▶ extension/
```

## Pieces

| Path | Role |
|---|---|
| `src/mcp-server.mjs` | The MCP server (stdio). Defines the 26 tools, keeps one session per Chrome profile, waits for pages to settle and renders snapshots and diffs. |
| `src/server/` | `snapshot.mjs` (accessibility-style snapshot, diff, search), `errors.mjs` (stable error codes), `files.mjs` (upload/download folders and checks), `tool-log.mjs` (privacy-safe JSONL log of tool calls). |
| `src/bridge/native-host.mjs` | Started by Chrome when the extension calls `connectNative`, one process per profile. Listens on a random 127.0.0.1 port with a random token and writes `data/ext-bridge/hubs/<profile>.json`. Relays requests between MCP servers and the extension. |
| `src/bridge/bridge.mjs` | Client the MCP server uses to reach a native host; picks the profile. |
| `src/bridge/hubs.mjs`, `profiles.mjs` | Connected profiles, and the map from extension profile ids to Chrome profile folders (`data/ext-bridge/profiles.json`). |
| `src/bridge/install.mjs` | Registers the native host for each browser and OS. |
| `src/platform/` | `paths.mjs` (per-OS folders and browsers), `chrome.mjs` (start Chrome, clipboard, file manager), `launcher*.mjs` (optional macOS LaunchAgent). |
| `src/cli/` | Guided setup and MCP client configuration, used by `bin/chrome-browser-use.mjs`. |
| `extension/background.js` | Service worker: AI tab group and window, tabs, screenshots, downloads, network log, `chrome.debugger` for trusted input, dialogs and file choosers. |
| `extension/content.js` | Content script in the isolated world: builds snapshots, resolves refs, performs synthetic actions, reports page changes. Injected into every frame. |

## Native messaging per OS

| OS | Host manifest | Wrapper Chrome runs |
|---|---|---|
| macOS | `~/Library/Application Support/<browser>/NativeMessagingHosts/io.github.manhvux.chrome_browser_use.json` | `~/Library/Application Support/chrome-browser-use/native-host.sh` |
| Linux | `~/.config/<browser>/NativeMessagingHosts/io.github.manhvux.chrome_browser_use.json` | `~/.local/share/chrome-browser-use/native-host.sh` |
| Windows | `%LOCALAPPDATA%\chrome-browser-use\io.github.manhvux.chrome_browser_use.json`, registered at `HKCU\Software\<browser>\NativeMessagingHosts\io.github.manhvux.chrome_browser_use` | `%LOCALAPPDATA%\chrome-browser-use\native-host.cmd` |

The wrapper pins the absolute path of the Node.js that ran the installer, so Chrome does not depend on `PATH`. Run `npm run ext:install` again after changing Node or moving the folder.

The extension id is fixed by the public `key` in `extension/manifest.json`, so the host's `allowed_origins` is the same on every machine.

## Refs and snapshots

Every document gets an id (`d3`); elements get refs such as `d3-e12` (or `d3-f7e4` inside an iframe). Refs are held with `WeakRef` in the content script's isolated world and nothing is written into the page's DOM. A ref from an older document is rejected, so a stale ref never acts on the wrong element.

## Input modes

- `trusted` (default): `chrome.debugger` is attached to the AI tab while working (domains `Input`, `Page`, `DOM`, `Emulation`) and detached after 30 idle seconds.
- `synthetic`: events are dispatched from the content script; no DevTools.

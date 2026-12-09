<p align="center">
  <img src="assets/logo.png" width="112" alt="Browser Use MCP for Chrome logo">
</p>

<h1 align="center">Browser Use MCP for Chrome</h1>

<p align="center">
  Let AI assistants work in <b>the Chrome you already use</b>, with your own logins,<br>
  inside a purple <b>AI</b> tab group that keeps them away from your other tabs.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-7c3aed"></a>
  <img alt="Node.js 22+" src="https://img.shields.io/badge/node-%E2%89%A522-7c3aed">
  <img alt="macOS | Windows | Linux" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-7c3aed">
  <img alt="MCP stdio" src="https://img.shields.io/badge/MCP-stdio-7c3aed">
</p>

<p align="center"><a href="README.vi.md">Tiếng Việt</a></p>

---

`chrome-browser-use` is a local [Model Context Protocol](https://modelcontextprotocol.io) server plus a Chrome extension. Any MCP client that speaks stdio (Claude Code, Claude Desktop, Codex, Gemini CLI, Cursor, Windsurf, Antigravity, the Gemini Mac app, ...) gets 26 browser tools: open pages, read them, click, type, fill forms, upload and download files, take screenshots, and inspect console logs and network requests.

- **Your real browser.** The AI uses your Chrome profile with its logins and cookies. No separate Chromium, no empty profile, no `--remote-debugging-port`, no Playwright.
- **Only the AI tab group.** The extension opens AI tabs in a purple tab group called **AI**, by default in a separate window that never steals focus. Tabs outside that group are never touched unless you hand one over.
- **You keep working.** The AI does not move your mouse or type on your keyboard; events go straight into its tab.
- **Several profiles.** Each Chrome profile with the extension is addressable by name (`browser_open {profile: "Work"}`), and closed profiles are opened on demand.
- **Stops for humans.** CAPTCHAs, "are you a robot" checks and logins are left to you.

## How it works

```text
MCP client ──stdio──▶ src/mcp-server.mjs
                          │  TCP on 127.0.0.1 + per-session token
                          ▼
                 src/bridge/native-host.mjs   (started by Chrome, one per profile)
                          │  Chrome native messaging
                          ▼
                 extension/   (service worker + content script)
                   ├─ "AI" tab group: chrome.tabs, chrome.tabGroups
                   ├─ read / act on pages: chrome.scripting (isolated world, iframes too)
                   ├─ screenshots: chrome.tabs.captureVisibleTab
                   ├─ network: chrome.webRequest · downloads: chrome.downloads
                   └─ when needed: chrome.debugger (real input events, file chooser, dialogs)
```

## Requirements

- **Node.js 22 or newer** ([nodejs.org](https://nodejs.org), Homebrew, nvm, `winget install OpenJS.NodeJS`, or your Linux package manager).
- **Google Chrome 116 or newer** on macOS, Windows 10/11 or Linux. Chromium, Microsoft Edge and Brave get the native host too, but guided setup targets Google Chrome.
- **git**, to clone the repository.

## Install

```bash
git clone https://github.com/manhvux/chrome-browser-use.git
cd chrome-browser-use
npm install
npm run setup
```

Keep the folder where it is: Chrome loads the extension from `extension/` and starts the native host from `src/`. On macOS, prefer a folder outside `~/Documents`, `~/Desktop` and `~/Downloads` (for example `~/chrome-browser-use`), which apps started from the Dock may not be allowed to read.

`npm run setup` does everything that can be automated and walks you through the rest:

1. Registers the native messaging host for Chrome (and for Chromium, Edge and Brave when installed).
   - macOS: `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/`
   - Linux: `~/.config/google-chrome/NativeMessagingHosts/`
   - Windows: `HKCU\Software\Google\Chrome\NativeMessagingHosts\io.github.manhvux.chrome_browser_use`
2. Lists your Chrome profiles. Pick the ones the AI may use (by number, name or email), or pass them directly: `npm run setup -- "Profile 1"`.
3. For each profile, opens a window of that profile and the `extension` folder in Finder / File Explorer / your file manager. On macOS it also opens `chrome://extensions`; on Windows and Linux the address is put on the clipboard (Chrome does not accept `chrome://` URLs from the command line).
4. You turn on **Developer mode** on the Extensions page and **drag the `extension` folder onto it** (or click **Load unpacked** and choose it). Chrome does not let programs install extensions that are not on the Chrome Web Store, so this step is manual, once per profile.
5. Once the extension connects, setup opens its details page; turn on **Allow access to file URLs** (needed for `browser_upload`).
6. Prints the configuration for your MCP client and saves it to `mcp-config.json`.

Check the state any time with `npm run status`.

## Connect your MCP client

`npm run setup` and `npm run config` print these with the real paths of your machine. The server command is always *your Node* + *`src/mcp-server.mjs` in this folder*.

**Claude Code**

```bash
claude mcp add --scope user chrome-browser-use -- node /path/to/chrome-browser-use/src/mcp-server.mjs
```

**Codex CLI**

```bash
codex mcp add chrome-browser-use -- node /path/to/chrome-browser-use/src/mcp-server.mjs
```

**Gemini CLI**

```bash
gemini mcp add --scope user chrome-browser-use node /path/to/chrome-browser-use/src/mcp-server.mjs
```

**Claude Desktop, Cursor, Windsurf, Antigravity** and other clients configured with an `mcpServers` JSON block:

```json
{
  "mcpServers": {
    "chrome-browser-use": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/chrome-browser-use/src/mcp-server.mjs"]
    }
  }
}
```

On Windows use paths such as `"C:\\Program Files\\nodejs\\node.exe"` and `"C:\\Users\\you\\chrome-browser-use\\src\\mcp-server.mjs"`. VS Code uses the same entry under `"servers"` in `.vscode/mcp.json`.

**Gemini for Mac**: Customize → Connectors → + Custom → Local MCP, name it *Browser Use*, and paste the command line printed by `npm run config`. That app runs MCP servers in a sandbox that cannot start Chrome; run `npm run launcher:install` once so the server can still open Chrome when it is closed (see [LaunchAgent](#macos-launchagent-for-sandboxed-clients)).

Then ask your assistant something like:

> Open github.com/trending in my browser and summarise the top five repositories.

## Tools

| Group | Tools | Notes |
|---|---|---|
| Session & tabs | `browser_open`, `browser_tabs`, `browser_select_tab`, `browser_close_tab`, `browser_window`, `browser_close` | Stable tab ids (`t123`). `browser_open {show: true}` brings the AI window to the front. `browser_select_tab {current: true}` hands the tab you are looking at to the AI. `browser_close` closes the AI tabs, never Chrome. |
| Reading | `browser_snapshot`, `browser_find`, `browser_text`, `browser_screenshot` | Snapshots include cross-origin iframes and mask password fields. `browser_find` searches by keyword, ignoring accents. |
| Acting | `browser_navigate`, `browser_click`, `browser_hover`, `browser_type`, `browser_fill_form`, `browser_press`, `browser_scroll`, `browser_drag`, `browser_wait`, `browser_dialog`, `browser_batch` | Every action waits for the page to settle and returns what changed. |
| Files | `browser_upload`, `browser_download` | Upload from an absolute path in your home folder; downloads land in Chrome's download folder. |
| Debugging | `browser_console`, `browser_network`, `browser_evaluate` | Console capture starts on demand; network requests of AI tabs are always recorded. |

Typical flow: `browser_open {url}` → `browser_find` or `browser_snapshot` → act with a `ref` such as `d3-e12` → read the **Changes** section of the result instead of taking a new snapshot. Refs stay valid within a document (SPA route changes included) and are rejected after the tab loads a new document, so a stale ref never clicks the wrong element.

### Profiles

Every Chrome profile with the extension is one profile for the AI. Name it on the extension's options page, or use the profile's display name in Chrome or its account email. Pass `profile` to `browser_open`; later calls reuse it. With a single connected profile you never need to pass it. If a name matches several profiles the server answers `PROFILE_AMBIGUOUS` instead of guessing.

## Working beside you

- **Separate AI window.** AI tabs open in their own Chrome window, created without focus. Prefer background tabs in your current window? Choose *Background tab in my window* on the extension's options page (or set `CHROME_MCP_WINDOW=shared`).
- **No real mouse or keyboard.** Input events are sent to the AI tab only.
- **Hidden pages keep running.** While DevTools is attached to the AI tab, Chrome keeps rendering it even when the window is covered: lazy loading, infinite scroll and `requestAnimationFrame` work.
- **No system dialogs.** The file chooser is intercepted and files are set directly. Popups opened by AI pages (OAuth, checkout) belong to the AI.

What you will notice: while the AI works, and for 30 seconds after its last action, Chrome shows the bar *"Browser Use MCP for Chrome started debugging this browser"* in every window of that profile. Clicking **Cancel** detaches it; the next action attaches again.

### Trusted (default) and synthetic input

By default (`CHROME_MCP_INPUT=trusted`) the extension attaches `chrome.debugger` to the AI tab while working and detaches after 30 idle seconds. Clicks, typing, wheel and drag are real input events (`isTrusted: true`, `:hover`, user activation for popups and clipboard), the mouse follows a curved path, typing has natural timing, and unexpected `alert`/`confirm` dialogs are dismissed and reported. Only the `Input`, `Page`, `DOM` and `Emulation` domains are used; `Runtime` is enabled only while you read the console.

`CHROME_MCP_INPUT=synthetic` never attaches DevTools: events are dispatched from the content script (`isTrusted: false`), so there is no debugging bar, but covered windows run in background mode, dialogs block the page and popups cannot open. A single action can still pass `trusted: true`.

### Dialogs, uploads and downloads

- **Dialogs**: unexpected dialogs are dismissed. To accept one (for example a delete confirmation), call `browser_dialog {accept: true}` before the action; the choice applies to the next dialog within 60 seconds.
- **Uploads**: `browser_upload` takes absolute paths inside your home folder (or file names in `data/uploads`). It fills `<input type=file>` directly, or clicks a *Select files* button and intercepts the chooser. Hidden files, `~/Library`, `AppData`, private keys and the server's own data are always refused. Requires *Allow access to file URLs*.
- **Downloads**: `browser_download` clicks the link or button, waits for `chrome.downloads` and returns the file path. Only downloads started by the AI tab are picked up.

## Configuration

Set these in the `env` of your MCP client entry.

| Variable | Default | Purpose |
|---|---|---|
| `CHROME_MCP_INPUT` | `trusted` | `synthetic` never attaches DevTools. |
| `CHROME_MCP_WINDOW` | (extension setting) | `separate` AI window or `shared` background tabs in your window. |
| `CHROME_MCP_UPLOAD_DIRS` | home folder | Folders uploads may come from, separated by `:` (`;` on Windows). |
| `CHROME_MCP_LAUNCHER` | on | `off`: never start Chrome automatically. |
| `CHROME_MCP_DATA_DIR` | `./data` | Profile map, connected hubs, uploads, screenshots and logs. |
| `CHROME_MCP_BROWSER` | auto | Windows/Linux: path of the Chrome executable to start. |
| `CHROME_MCP_APP` | `Google Chrome` | macOS: name of the Chrome app to start. |
| `CHROME_MCP_CHROME_DIR` | per OS | Chrome user data folder (where profiles are read from). |

### macOS LaunchAgent for sandboxed clients

Some Mac apps (such as Gemini for Mac) run MCP servers in their app sandbox, where starting Chrome fails. `npm run launcher:install` installs a LaunchAgent that listens on a random 127.0.0.1 port and opens Chrome on request (token-protected). Check with `npm run launcher:status`, remove with `npm run launcher:uninstall`. Not needed on Windows, Linux, or with Claude Code, Codex and the CLIs.

## Security and privacy

- Everything runs locally. Nothing is sent anywhere except the pages the AI opens.
- The native host listens on `127.0.0.1` only and requires a random token that is stored in the data folder with owner-only permissions.
- AI tabs can only open `http`, `https` and `about:blank`; `file://`, `chrome://` and `javascript:` are blocked, so a web page cannot trick the AI into reading local files.
- `browser_network` masks fields such as password, token, otp, card and cvv in request bodies, and does not record response bodies.
- The diagnostic log `data/logs/mcp.jsonl` records tool name, duration, status and error code only, never request content.
- Page content is treated as data, not instructions. The server tells the AI to confirm before posting, sending, buying or deleting, and to leave CAPTCHAs and sign-ins to you.
- This project does not hide automation signals and does not solve CAPTCHAs. Follow each website's terms of service.

See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Known limitations

- Uploading into a file input inside a cross-origin iframe is not supported (`FRAME_NOT_SUPPORTED`).
- `chrome://` pages, the Chrome Web Store and error pages cannot be read or controlled (Chrome blocks every extension there).
- `selector` accepts CSS selectors only.
- Snapshots are built from the DOM (implicit roles, `aria-*`, labels), not from Chrome's accessibility tree.

## Troubleshooting

See [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md). The most common fixes:

- *"No Chrome profile has the extension"*: run `npm run setup`, or open a Chrome window of that profile.
- *After moving the folder or changing Node*: run `npm run ext:install` again (it rewrites the native host with the new paths), then update the command in your MCP client (`npm run config`).
- *Extension shows "Native host not connected"*: run `npm run status`; then click **Reconnect** in the extension popup. Native host errors are logged to `~/Library/Logs/chrome-browser-use-host.log` (macOS), `~/.local/state/chrome-browser-use/native-host.log` (Linux) or `%LOCALAPPDATA%\chrome-browser-use\native-host.log` (Windows).

## Updating

```bash
git pull
npm install
npm run ext:install
```

Then click the reload button of the extension in `chrome://extensions` of each profile.

## Uninstall

```bash
npm run uninstall-host
```

Then remove the extension from `chrome://extensions` in each profile, remove the server from your MCP client, and delete the folder.

## Development

```bash
npm run test:unit   # fast tests, any OS
npm test            # also the end-to-end test
```

The end-to-end test starts Chrome for Testing (which still supports `--load-extension`) headless, with a temporary profile, download folder and native host, so your own Chrome is untouched. It finds the build Playwright downloads to `~/Library/Caches/ms-playwright` (`npx playwright install chromium`), or uses `CHROME_TEST_BINARY=<path>`. Set `HEADFUL=1` to watch it. See [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## License

[MIT](LICENSE) © Manh Vu

# Troubleshooting

Start with:

```bash
npm run status
```

It shows the extension id, which browsers have the native host registered, and which Chrome profiles are connected.

## "No Chrome profile has the extension" / `EXTENSION_NOT_CONNECTED`

- Chrome is closed, or no window of a profile with the extension is open. Open one; the server also starts Chrome itself when it is closed (on macOS inside an app sandbox only with the LaunchAgent).
- The extension is not loaded in that profile: `npm run setup`.

## The extension popup says "Native host not connected"

1. Run `npm run ext:install` in the project folder.
2. Click **Reconnect** in the popup.
3. Still failing? Read the native host log:
   - macOS: `~/Library/Logs/chrome-browser-use-host.log`
   - Linux: `~/.local/state/chrome-browser-use/native-host.log`
   - Windows: `%LOCALAPPDATA%\chrome-browser-use\native-host.log`

Common causes: Node.js was upgraded or removed (the wrapper points at the old `node`), the project folder moved, or on macOS the project is under `~/Documents`/`~/Desktop`/`~/Downloads` and Chrome is not allowed to read it.

## `PROFILE_NOT_CONNECTED` / `PROFILE_AMBIGUOUS`

Give each profile a distinct name on the extension's options page (click the extension icon), then use that name in `browser_open {profile: "..."}`.

## Uploads fail with `FILE_ACCESS_REQUIRED`

Open `chrome://extensions` → **Browser Use MCP for Chrome** → **Details** → turn on **Allow access to file URLs**.

## The MCP client does not see the tools

- Run `npm run config` and compare the command with your client's configuration; both paths must be absolute.
- Run the server by hand to see startup errors: `node src/mcp-server.mjs` (it waits on stdin; press Ctrl+C).

## Windows notes

- If `npm run setup` cannot find Chrome, set `CHROME_MCP_BROWSER` to the full path of `chrome.exe`.
- Registry entries are per user (`HKCU`); no administrator rights are needed.

## Linux notes

- Google Chrome from Google's `.deb`/`.rpm` uses `~/.config/google-chrome`. Snap and Flatpak builds of Chromium are sandboxed and may not run native messaging hosts; use the official Google Chrome package.
- Clipboard support in setup uses `wl-copy`, `xclip` or `xsel` when installed; otherwise type `chrome://extensions` yourself.

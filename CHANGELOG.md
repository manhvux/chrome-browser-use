# Changelog

All notable changes to this project. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## Unreleased

### Fixed

- With several Chrome profiles connected, tools called without `profile` (such as `browser_upload`) no longer fail with `PROFILE_REQUIRED` after the MCP client restarts the server (the Gemini Mac app stops idle servers) or after a second profile connects. The chosen profile and the controlled tab are kept per client in `data/ext-bridge/sessions.json`, and a profile picked because it was the only one connected stays the default.
- The `PROFILE_REQUIRED` error now says to pass `profile` to the tool itself, with an example name.
- With several Chrome profiles connected, a tool called without `profile` no longer acts in another profile's tab after an earlier tool named a profile. The default profile was only changed by `browser_open`, so after `browser_upload {profile: B}` a later `browser_click` without profile clicked in profile A's tab. Now the profile last named in any tool (or picked as the only connected one) is the default, and a profile that fails to connect never becomes it.
- `browser_select_tab` and `browser_close_tab` with a `tabId` and no `profile` use the profile that has that tab, instead of failing with `NOT_FOUND` in the default profile.
- With several profiles connected, results name the profile next to the tab (`Tab [t123] in profile "work@example.com"`), and so does the tab list.

## 4.0.0 — 2026-12-09

First public release, at [github.com/manhvux/chrome-browser-use](https://github.com/manhvux/chrome-browser-use).

### Added

- **Windows and Linux support.** The native messaging host is registered per OS: manifest files under each browser's `NativeMessagingHosts` folder on macOS and Linux, registry values under `HKCU\Software\<browser>\NativeMessagingHosts` on Windows (with a `.cmd` wrapper). Chrome is started with the right executable on each OS (`CHROME_MCP_BROWSER` overrides it), and guided setup opens the profile window and the extension folder in Finder, File Explorer or the Linux file manager.
- `chrome-browser-use` command line (`bin/`): `setup`, `status`, `config`, `install`, `uninstall`, `launcher`, `serve`.
- `npm run config` prints ready-to-paste configuration for Claude Code, Codex CLI, Gemini CLI, Claude Desktop, Cursor, Windsurf, Antigravity and the Gemini Mac app. `npm run setup` prints it at the end.
- New logo and extension icons.
- CI on macOS, Windows and Linux; license (MIT), security policy, contributing guide, architecture and troubleshooting docs.

### Changed

- **Everything is in English**: tool descriptions, server instructions, results, error messages, the extension UI and the docs.
- The extension is now called **Browser Use MCP for Chrome**. Its id stays `cknacnnipbhbdoeldfmoffgfpgfajbno`.
- The native host is now `io.github.manhvux.chrome_browser_use` and the macOS LaunchAgent `io.github.manhvux.chrome-browser-use.launcher`. Installing removes the old `com.inspireui.*` registrations.
- Source layout: `src/server/` (snapshot, errors, files, tool log), `src/bridge/` (native host, bridge client, hubs, profiles, installer), `src/platform/` (OS paths, starting Chrome, LaunchAgent), `src/cli/` (setup, client config). `src/mcp-server.mjs` stays where it was, so existing MCP client entries keep working.
- `npm run setup` replaces `setup-chrome-mcp.sh` + `npm run ext:setup`. The old `ext:*` and `launcher:*` scripts still work.

### Upgrading from 3.x

Run `npm install && npm run setup` once (it registers the new native host name), reload the extension in `chrome://extensions` of each profile, and if you installed the LaunchAgent, run `npm run launcher:install` again.

## 3.2.0 — 2026-12-09

- DevTools input by default while the AI works (`CHROME_MCP_INPUT=trusted`): real `isTrusted` events, covered windows keep rendering, unexpected dialogs are dismissed and reported. `synthetic` keeps the old behaviour.
- Safety: AI tabs can only open `http`/`https`; text clicks no longer climb to large containers; iframe refs are bound to their document; a closed tab reports `TAB_CLOSED` instead of switching; ambiguous profile names report `PROFILE_AMBIGUOUS`; sensitive request body fields are masked; the user's window is never resized.
- Fixes: larger snapshots (30,000 elements), faster settling after actions, popups belong to the AI, the AI window is reused after reloads, downloads from `target=_blank` links, screenshots double-check the tab, size limits towards the native host.

## 3.1.0 — 2026-12-09

- Guided setup that loads the extension into each Chrome profile and records which profile folder belongs to which extension, so closed profiles can be opened by name.
- The AI works in its own unfocused window; screenshots never switch the user's tab; focus emulation while DevTools is attached.
- The native host wrapper moved out of `~/Documents` (macOS blocks Chrome from running it there).
- Option to open AI tabs as background tabs in the user's window (`CHROME_MCP_WINDOW=shared`).

## 3.0.0 — 2026-12-09

- New architecture: control the user's everyday Chrome through an MV3 extension, a native messaging host and a purple "AI" tab group, instead of a separate Chrome driven by Playwright over CDP. Same 26 tools.

## 2.x — 2026-12-08

- Playwright + CDP on a dedicated profile; 26 tools including `browser_find`, `browser_fill_form`, `browser_batch`, console, network and evaluate; page diffs after every action; human-like input; LaunchAgent for sandboxed clients; uploads from absolute paths.

## 1.0.0

- First version: 17 browser tools over Playwright.

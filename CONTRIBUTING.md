# Contributing

Thanks for helping. Bug reports, fixes and new tools are welcome.

## Set up

```bash
git clone https://github.com/manhvux/chrome-browser-use.git
cd chrome-browser-use
npm install
npm run setup        # loads the extension into a Chrome profile you use for testing
```

After changing files in `extension/`, click the reload button of the extension in `chrome://extensions`. After changing `src/`, restart the MCP server (restart your MCP client or reconnect the server).

## Tests

```bash
npm run test:unit    # any OS, no browser needed
npm test             # also the end-to-end test with Chrome for Testing
```

The end-to-end test needs Chrome for Testing: `npx playwright install chromium`, or set `CHROME_TEST_BINARY`. It never touches your own Chrome.

## Guidelines

- Node.js 22+, ES modules, no build step, as few dependencies as possible (today: the MCP SDK and zod).
- Keep behaviour the same on macOS, Windows and Linux. OS-specific code belongs in `src/platform/`.
- Tool descriptions and error messages are read by AI models: keep them short, precise, and say what to do next. Every error has a stable code (see `src/server/errors.mjs`).
- Never log page content or request data; the diagnostic log stores codes only.
- The AI must stay inside the "AI" tab group and must not open non-http(s) URLs. Changes that widen what the AI can reach need a clear reason in the pull request.
- Add a line to `CHANGELOG.md` under an "Unreleased" heading.

## Pull requests

1. Fork and create a branch.
2. Make the change with tests where possible.
3. Run `npm run test:unit` (and `npm test` if you touched the extension or the server).
4. Open a pull request describing what changed and how you tested it, including the OS.

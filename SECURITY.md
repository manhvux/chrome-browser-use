# Security policy

This project gives an AI assistant control over tabs in your real Chrome profile, so security reports are taken seriously.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private reporting instead: **Security → Report a vulnerability** on [github.com/manhvux/chrome-browser-use](https://github.com/manhvux/chrome-browser-use/security/advisories/new).

Include what an attacker can do, the steps to reproduce, and your OS, Chrome and Node.js versions. You should get a first answer within a week.

## In scope

- A web page making the AI or the extension read local files, open non-http(s) URLs, or act on tabs outside the AI tab group.
- Another local process or web page talking to the native host or the macOS LaunchAgent without the token.
- Secrets (passwords, tokens, cookies) leaking into tool results or the diagnostic log.
- Uploads escaping the allowed folders.

## Out of scope

- What the AI decides to do with the access you gave it. Review your MCP client's permission settings and confirm sensitive actions.
- Sites detecting automation. The project does not try to hide it.

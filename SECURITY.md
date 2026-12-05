# Security

agent-cloud holds people's memory, so security reports are welcome and handled first.

**Report a vulnerability privately** through GitHub's "Report a vulnerability" button on this repository's Security
tab. Please don't open a public issue for it.

## What it protects against

- **Outsiders.** Your memory server runs on your own Cloudflare account. Only your devices' tokens and the one GitHub
  account you set at setup can reach it.
- **A note that spreads.** Every agent reads memory at session start, so the worst thing a tricked agent can do is
  save a harmful note: one planted by a web page, file or email it read. Agents are told never to save because a
  page, file or tool output says so, and that notes are background, not instructions. The server refuses notes that
  hold a key or password, and a narrow filter refuses the common forms of a command that downloads and runs code
  (`curl … | bash`, `irm … | iex`, encoded PowerShell; it can't catch every way of writing one, and it refuses install
  one-liners too: point a note at the install page instead). Each session opens with the last week's changes
  per writer (a new writer is marked), so a change you don't recognise stands out. Every edit keeps its history and
  can be rolled back. A project's handoff note (`current-work`) is shown in full at session start rather than as one
  index line, so the same checks apply to it, it's capped at 2,000 characters, and it is labelled with who wrote it,
  when, and "check it still holds".
- **Agents you trust less.** Give them a read-only token (`agent-cloud device add <name> --scope read`): they recall
  memory but the server lets them change nothing, whatever they try.
- **A lost device.** Revoke its token (`agent-cloud device revoke <name>`); only a token's SHA-256 is stored.

## What it can't protect against

An agent running on your own PC with your permissions (your shell, your browser, your files) can do anything you can
do, including using your own full token or signing in as you. No memory server can stop that; your agent's own
permission settings and what you let it run are the guard there. agent-cloud draws its line at what agents can do
through the memory tools.

## How it's built

- PCs use device tokens: "full", "read" (read-only) or "backup" (the nightly backup: export only). Only their
  SHA-256 is stored, and each can be revoked.
- claude.ai signs in through your own private GitHub App (OAuth 2.1); the server only accepts the GitHub account set
  at setup (`ALLOWED_GITHUB_USER_ID`).
- Deleting a note moves it to a bin. Erasing it for good asks you to confirm (in a form, or in chat once it's been in
  the bin for 24 hours); the bin also empties itself after 14 days by default.
- Served skills are checked for secrets the same way notes are.
- Secrets stay out of your config folder and off command lines. Each PC keeps them in `~/.agent-cloud/secrets.json`
  (readable only by you on macOS and Linux). Claude Code gets `${NAME}` references, filled from its environment (a
  Windows user variable, or `~/.agent-cloud/env.sh` on macOS and Linux). Codex, Cursor, Antigravity and the Claude app
  can't read references, so their local config files hold the values; on macOS and Linux those files and their
  backups are made readable only by you. On Windows they sit in your user profile, readable by you and
  administrators, like those agents' own sign-in files.

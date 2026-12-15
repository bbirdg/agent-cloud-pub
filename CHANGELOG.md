# Changelog

## 0.5.1

- `device revoke` says what it did on every backend. With the local development database (`--local`) it always
  answered "No active device" even after revoking, because Wrangler's local output has no row count; it now reads
  back the revoked device itself.
- A revoke is recorded in the change log only when a device was actually revoked (revoking twice, or a name that
  doesn't exist, used to record a revoke that never happened).

## 0.5.0

- Cloudflare's `cf` CLI: `setup`, `deploy` and `device` use it when it is installed, signed in, and can see the
  database in `agent-cloud.json`. Otherwise they use Wrangler exactly as before, so nothing changes until you switch
  (`cf auth login`). `AGENT_CLOUD_CLI=cf|wrangler` picks one. With `cf`, the memory server's `cloudflare.config.ts`
  is generated into `.agent-cloud/cf/` from `agent-cloud.json`, like the Wrangler config; your folder needs no
  change. A `cf` deploy never creates resources (`--no-provision`).
- The local development database (`device --local`) and `restore` stay on Wrangler: the local data is where it always
  was, and `cf` has no command that runs a SQL file.

## 0.4.0

- Session handoff: each project can have one note, `current-work`, that agents update when they finish or pause real
  work (what's done, what's next, open questions, under 2,000 characters). It is shown in full at the top of the
  session start, with its age and writer, so the next session, in any agent, picks up where the last one stopped.
- The sync also writes the session hook for Codex, Cursor and Antigravity (`~/.codex/hooks.json`,
  `~/.cursor/hooks.json`, `~/.gemini/config/hooks.json`), answering each in the format its docs give, so they can load
  shared memory at session start like Claude Code. The memory rules stay in every agent's rules file as the fallback,
  for an agent version that ignores the hook. Codex runs a new hook only after you trust it once.
- The hook gives up waiting for its input after a second, so an agent that leaves it open never stalls a session.
- Internal cleanup: types and helpers used in only one file are no longer exported.

Run `agent-cloud sync --apply` after updating: the hooks are new and the memory rules changed.

## 0.3.3

- `memory_read` takes `id` for one note, like every other memory tool (`ids` still reads several). Agents that call a
  tool before loading its schema guessed `id`, and about a quarter of reads failed with a validation error.
- The memory rules name each tool's arguments, so agents stop guessing (`title`, `summary` or `content` for a save).
  Run `agent-cloud sync --apply` after updating: the rules in each agent's file changed.

## 0.3.2

- `memory_save` says plainly what it did: `Created <note> (new note)`, `Updated <note>: version 1 → 2 (changed: body)`,
  or `No change: <note> already says this`. A new note's similar notes are listed by title only, as something to check.
- Saving a note with the same text again writes nothing (no new version, no change-log entry).
- Internal cleanup: helpers used in only one file are no longer exported.

## 0.3.1

- The weekly summary no longer marks every writer "NEW" in a memory younger than a week: with no changes from before
  this week there's nothing to compare against, so nobody is marked new until there is.

## 0.3.0

- Read-only device tokens: `agent-cloud device add <name> --scope read` (and `--save-as NAME`). Such an agent recalls
  memory, gets the session index, and is told it's read-only; the server lists no write tools for it and refuses
  every change.
- The server refuses notes that contain the common forms of a command that downloads and runs code (`curl … | bash`,
  `irm … | iex`, encoded PowerShell), like it refuses keys and passwords: every agent reads memory, so it never holds
  run-this commands. It's a narrow filter, not a sandbox; install one-liners are refused too (link the install page).
- Each session opens with the last 7 days of memory changes per writer (notes, new projects, folder and repo links); a
  writer new this week is marked, and devices added or revoked are listed.
- SECURITY.md says what agent-cloud protects against and what it can't.
- Database update (applied by `agent-cloud deploy`): the devices table takes the new scope; the change log is indexed.

## 0.2.0

- The bin empties itself: once a day, notes deleted more than 14 days ago are erased for good. Change it with
  `memory.binDays` in `agent-cloud.json` (0 = never), then `agent-cloud deploy`.
- `memory_purge` works in apps that declare confirmation forms but can't show them (they decline every form unseen):
  the agent confirms with you in chat and calls again with `no_form`, for notes in the bin 24 hours or more.
- `memory_save` won't save over a note in the bin (its new text would be erased with it): restore it first.
- `agent-cloud restore` gives notes restored into the bin their full bin time again.
- Run `agent-cloud sync` (the memory rules mention the bin's time limit) and `agent-cloud deploy` after updating. On
  the next daily run after deploying, notes already in the bin for more than 14 days are erased.

## 0.1.3

- Fix: `agent-cloud off memory` now removes the memory skill from Antigravity too. It used to come back as a copy of
  another agent's skills folder in the same run.

## 0.1.2

- The release workflow skips a version that is already on npm.
- No changes to the CLI or the memory server.

## 0.1.1

- The first release built and signed by GitHub Actions: npm shows its provenance (which commit and workflow made it).
  Releases are now staged by the workflow and go live only after a maintainer approves them with a security key.
- No changes to the CLI or the memory server.

## 0.1.0

First public version, under the GNU AGPL-3.0.

- `init`, `setup`, `deploy`, `status`: create your folder, deploy your memory server on your Cloudflare account
  (workers.dev or your own domain), connect a PC, switch on the nightly backup.
- `sync`: rules, skills, subagents, the session hook and MCP servers for Claude Code, Codex, Antigravity, Cursor and
  the Claude app; ownership-safe, preview first.
- `off memory|all` / `on`: unplug a PC and plug it back in.
- `skills`: installed skills kept current from public GitHub repos.
- Secrets per PC in `~/.agent-cloud/secrets.json`; `${home}` and `${memoryUrl}` keep the config portable.

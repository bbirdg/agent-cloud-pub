-- A third device scope, 'read': agents that may recall memory but never change it.
-- SQLite can't change a CHECK constraint in place, so the table is rebuilt with every row and column kept.
CREATE TABLE devices_new (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,       -- SHA-256 hex of the token; the token itself is never stored
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_used_at TEXT,
  revoked_at   TEXT,
  -- 'full': agents (MCP, session hook, setup). 'read': agents that may only read memory.
  -- 'backup': the GitHub Action, limited to /export routes.
  scope        TEXT NOT NULL DEFAULT 'full' CHECK (scope IN ('full', 'read', 'backup'))
);

INSERT INTO devices_new (id, name, token_hash, created_at, last_used_at, revoked_at, scope)
  SELECT id, name, token_hash, created_at, last_used_at, revoked_at, scope FROM devices;

DROP TABLE devices;
ALTER TABLE devices_new RENAME TO devices;

-- The weekly summary at session start reads the change log by date and writer.
CREATE INDEX audit_at ON audit (at);
CREATE INDEX audit_actor_at ON audit (actor, at);

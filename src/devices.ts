/**
 * Device tokens: one per PC (scope "full": agents, the session hook, setup), read-only ones for agents you trust
 * less (scope "read": they recall memory but never change it), or one for the backup workflow (scope "backup":
 * export routes only). Only a token's SHA-256 is stored; the token is shown once, or saved straight to this PC
 * (--save as AGENT_MEMORY_TOKEN, --save-as NAME for another secret name) or handed to another command (--stdout),
 * never both shown and saved.
 *
 *   agent-cloud device add <name> [--scope full|read|backup] [--save | --save-as NAME | --stdout]
 *   agent-cloud device list
 *   agent-cloud device revoke <name>
 *   add --local to use the local dev database instead of the deployed one.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chooseCli, wranglerCli } from "./cloudflare-cli.ts";
import { readSettings, requireProject, saveSecret } from "./project.ts";

const sql = (v: string) => `'${v.replace(/'/g, "''")}'`;

export function newToken(): { token: string; hash: string } {
  const token = `amem_${randomBytes(32).toString("base64url")}`;
  return { token, hash: createHash("sha256").update(token).digest("hex") };
}

export async function main(args: string[]): Promise<void> {
  const value = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const project = requireProject(value("--project"));
  const settings = readSettings(project);
  // The local development database is Wrangler's (src/cloudflare-cli.ts); the deployed one goes through cf or Wrangler.
  const cli = args.includes("--local") ? null : chooseCli(project, settings);
  const d1 = (command: string) => (cli ? cli.d1(settings, command) : wranglerCli(project).d1Local(settings, command));
  const [action, name] = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.match(/^--(scope|project|save-as)$/));

  if (action === "add" || action === "issue") {
    if (!name) throw new Error("Name the device: agent-cloud device add <name>");
    const scope = value("--scope") ?? "full";
    if (scope !== "full" && scope !== "read" && scope !== "backup") throw new Error("--scope is full, read or backup");
    const saveAs = args.includes("--save") ? "AGENT_MEMORY_TOKEN" : value("--save-as");
    if (saveAs !== undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(saveAs)) throw new Error("--save-as takes a secret name (letters, digits, _)");
    const token = issue(d1, name, scope);
    if (args.includes("--stdout")) return void process.stdout.write(token);
    if (saveAs) {
      saveSecret(saveAs, token);
      return console.log(`Device "${name}" added (${scope}) and saved on this PC as ${saveAs}. Run \`agent-cloud sync --apply\`, then restart your agents.`);
    }
    console.log(`Device "${name}" added (${scope}). Its token, shown only now:\n\n  ${token}\n`);
    console.log("On that PC, save it with:  npx agent-cloud secret set AGENT_MEMORY_TOKEN   (then paste it)");
    return;
  }
  if (action === "list") {
    const rows = d1("SELECT name, scope, created_at, last_used_at, revoked_at FROM devices ORDER BY created_at")[0]?.results ?? [];
    console.table(rows);
    return;
  }
  if (action === "revoke") {
    if (!name) throw new Error("Name the device: agent-cloud device revoke <name>");
    // RETURNING says which device was revoked in every backend's output (Wrangler's local one has no row count), and
    // the change is recorded only when there was one.
    const result = d1(
      `UPDATE devices SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE name = ${sql(name)} AND revoked_at IS NULL RETURNING name; ` +
        `INSERT INTO audit (actor, action, detail) SELECT 'agent-cloud', 'device-revoke', ${sql(name)} WHERE changes() > 0;`,
    );
    console.log(result[0]?.results.length ? `Revoked "${name}". It can no longer reach memory.` : `No active device named "${name}".`);
    return;
  }
  throw new Error("Use: agent-cloud device add <name> | list | revoke <name>");
}

/** Adds a device and returns its token. */
export function issue(d1: (command: string) => unknown, name: string, scope: "full" | "read" | "backup"): string {
  const { token, hash } = newToken();
  d1(
    `INSERT INTO devices (id, name, token_hash, scope) VALUES (${sql(randomUUID())}, ${sql(name)}, '${hash}', '${scope}'); ` +
      `INSERT INTO audit (actor, action, detail) VALUES ('agent-cloud', 'device-issue', ${sql(`${name} (${scope})`)});`,
  );
  return token;
}

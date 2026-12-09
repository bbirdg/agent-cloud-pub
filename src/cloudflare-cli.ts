/**
 * The Cloudflare command-line tool agent-cloud drives. Cloudflare's cf CLI when it is installed, signed in, and can
 * see your memory server's database; otherwise Wrangler (a dependency of this package), exactly as before.
 * AGENT_CLOUD_CLI=cf or AGENT_CLOUD_CLI=wrangler picks one (auto by default).
 *
 * With cf, the memory server's project is generated into <project>/.agent-cloud/cf/ (git-ignored): a
 * cloudflare.config.ts from agent-cloud.json, and node_modules links to cf and to this package's Wrangler, which
 * bundles the Worker. Your folder needs no change either way.
 *
 * Local databases (`device --local`) and `restore` always use Wrangler: its local data is where it always was, and cf
 * has no command that runs a SQL file.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { npmRun } from "./npm.ts";
import { packageRoot, type Settings } from "./project.ts";
import { buildDir, relativePath, runNode, type RunOptions, workerSpec, wranglerBin, wranglerConfigPath, wranglerDir, writeWranglerConfig } from "./wrangler.ts";

/** One statement's result, in the shape both `wrangler d1 execute --json` and `cf d1 query` print. */
export interface D1Result {
  results: Record<string, unknown>[];
  meta?: { changes?: number };
}

export interface CloudflareCli {
  readonly name: "cf" | "Wrangler";
  /** The signed-in account's email ("your account" when it shows none), or null when signed out. */
  account(): string | null;
  /** Signs in (a browser window). */
  login(): void;
  /** Creates a D1 database and returns its id, or "" when it couldn't (it may exist already: findD1). */
  createD1(name: string): string;
  findD1(name: string): string;
  /** Creates a KV namespace and returns its id, or "" when it couldn't (it may exist already: findKv). */
  createKv(title: string): string;
  findKv(title: string): string;
  secretNames(s: Settings): string[];
  putSecret(s: Settings, name: string, value: string): void;
  /** Runs SQL on the deployed database: one result per statement. */
  d1(s: Settings, sql: string): D1Result[];
  /** Applies the memory server's database migrations to the deployed database. */
  applyMigrations(s: Settings): void;
  /** Deploys and returns what the CLI printed (also shown). */
  deploy(s: Settings): string;
  /** Bundles and checks the Worker without uploading anything. */
  deployDryRun(s: Settings): void;
}

/** Runs a Node CLI script (`node <script> ...args`); returns its output. Swapped out in tests. */
export type Runner = (script: string, args: string[], opts: RunOptions) => string;

const json = <T,>(text: string): T => JSON.parse(text) as T;

/** Wrangler, as agent-cloud has always run it: with the generated wrangler.jsonc. */
export function wranglerCli(project: string, run: Runner = runNode): CloudflareCli & { d1Local(s: Settings, sql: string): D1Result[] } {
  const cwd = buildDir(project);
  // Account-level commands run without the Worker config; Worker commands with it, written fresh from the settings.
  const plain = (args: string[], opts: Omit<RunOptions, "cwd"> = {}) => (mkdirSync(cwd, { recursive: true }), run(wranglerBin(), args, { cwd, input: "", ...opts }));
  const withConfig = (s: Settings, args: string[], opts: Omit<RunOptions, "cwd"> = {}) => {
    writeWranglerConfig(project, s);
    return plain([...args, "--config", wranglerConfigPath(project)], opts);
  };
  const d1 = (s: Settings, sql: string, where: "--remote" | "--local") =>
    json<D1Result[]>(withConfig(s, ["d1", "execute", s.memory.d1.name, where, "--json", "--command", sql]));
  return {
    name: "Wrangler",
    account() {
      // `whoami --json` exits non-zero when signed out (plain `whoami` exits 0 either way).
      try {
        const me = json<{ loggedIn?: boolean; email?: string }>(plain(["whoami", "--json"]));
        return me.loggedIn === false ? null : (me.email ?? "your account");
      } catch {
        return null;
      }
    },
    login: () => void plain(["login"], { inherit: true }),
    createD1(name: string) {
      try {
        return /"?database_id"?\s*[:=]\s*"([0-9a-f-]{36})"/.exec(plain(["d1", "create", name]))?.[1] ?? "";
      } catch {
        return "";
      }
    },
    findD1: (name: string) => json<{ name: string; uuid: string }[]>(plain(["d1", "list", "--json"])).find((d) => d.name === name)?.uuid ?? "",
    createKv(title: string) {
      try {
        return /"?id"?\s*[:=]\s*"([0-9a-f]{32})"/.exec(plain(["kv", "namespace", "create", title]))?.[1] ?? "";
      } catch {
        return "";
      }
    },
    findKv: (title: string) => json<{ id: string; title: string }[]>(plain(["kv", "namespace", "list"])).find((n) => n.title === title || n.title.endsWith(`-${title}`))?.id ?? "",
    secretNames: (s: Settings) => json<{ name: string }[]>(withConfig(s, ["secret", "list"])).map((x) => x.name),
    putSecret: (s: Settings, name: string, value: string) => void withConfig(s, ["secret", "put", name], { input: value }),
    d1: (s: Settings, sql: string) => d1(s, sql, "--remote"),
    /** The local development database in .agent-cloud/.wrangler (`device --local`). */
    d1Local: (s: Settings, sql: string) => d1(s, sql, "--local"),
    applyMigrations: (s: Settings) => void withConfig(s, ["d1", "migrations", "apply", s.memory.d1.name, "--remote"], { inherit: true }),
    deploy(s: Settings) {
      const out = withConfig(s, ["deploy"]);
      process.stdout.write(out);
      return out;
    },
    deployDryRun: (s: Settings) => void withConfig(s, ["deploy", "--dry-run", "--outdir", path.join(cwd, "dist")], { inherit: true }),
  };
}

/** The folder of the generated cf project. */
export const cfProjectDir = (project: string) => path.join(buildDir(project), "cf");

/** cf, run from its package folder (an install of the `cf` npm package). */
export function cfCli(project: string, cfDir: string, run: Runner = runNode): CloudflareCli & { hasD1(id: string): boolean } {
  const cwd = cfProjectDir(project);
  const bin = path.join(cfDir, "bin", "cf");
  const cf = (args: string[], opts: Omit<RunOptions, "cwd"> = {}) => (mkdirSync(cwd, { recursive: true }), run(bin, args, { cwd, input: "", ...opts }));
  return {
    name: "cf",
    account() {
      // Exits 0 signed in or out; the JSON says which.
      try {
        const me = json<{ authenticated?: boolean; email?: string }>(cf(["auth", "whoami"]));
        return me.authenticated ? (me.email ?? "your account") : null;
      } catch {
        return null;
      }
    },
    /** Whether the signed-in account has this D1 database (cf takes ids, so this also checks it's the right account). */
    hasD1(id: string) {
      try {
        return json<{ uuid?: string }>(cf(["d1", "get", id])).uuid === id;
      } catch {
        return false;
      }
    },
    login: () => void cf(["auth", "login"], { inherit: true }),
    createD1(name: string) {
      try {
        return json<{ uuid?: string }>(cf(["d1", "create", "--name", name])).uuid ?? "";
      } catch {
        return "";
      }
    },
    findD1: (name: string) => json<{ name: string; uuid: string }[]>(cf(["d1", "list", "--name", name])).find((d) => d.name === name)?.uuid ?? "",
    createKv(title: string) {
      try {
        return json<{ id?: string }>(cf(["kv", "namespaces", "create", "--title", title])).id ?? "";
      } catch {
        return "";
      }
    },
    findKv: (title: string) =>
      json<{ id: string; title: string }[]>(cf(["kv", "namespaces", "list", "--per-page", "1000"])).find((n) => n.title === title || n.title.endsWith(`-${title}`))?.id ?? "",
    secretNames: (s: Settings) => json<{ name: string }[]>(cf(["workers", "secrets", "list", "--worker", s.memory.worker])).map((x) => x.name),
    // The value goes in on standard input, never on the command line.
    putSecret: (s: Settings, name: string, value: string) => void cf(["workers", "secrets", "update", name, "--worker", s.memory.worker, "--type", "secret_text"], { input: value }),
    d1: (s: Settings, sql: string) => json<D1Result[]>(cf(["d1", "query", s.memory.d1.id, "--sql", sql])),
    applyMigrations: (s: Settings) => void cf(["d1", "migrations", "apply", s.memory.d1.id, "--dir", workerSpec(s).migrationsDir], { inherit: true }),
    deploy(s: Settings) {
      writeCfProject(project, s, cfDir);
      // --no-provision: the database and KV ids come from agent-cloud.json; never create new, empty ones.
      // cf prints its progress (and the address) on standard error, so both are shown and returned.
      return cf(["deploy", "--no-provision"], { both: true });
    },
    deployDryRun(s: Settings) {
      writeCfProject(project, s, cfDir);
      cf(["deploy", "--dry-run", "--no-provision"], { inherit: true });
    },
  };
}

/** Finds an installed cf: one your folder (or this package) depends on, else the global one. Its folder, or null. */
export function findCf(project: string): string | null {
  const isCf = (dir: string) => {
    try {
      return (json<{ name?: string }>(readFileSync(path.join(dir, "package.json"), "utf8")).name === "cf" && existsSync(path.join(dir, "bin", "cf")));
    } catch {
      return false;
    }
  };
  for (const from of [project, packageRoot]) {
    try {
      const dir = path.dirname(createRequire(path.join(from, "package.json")).resolve("cf/package.json"));
      if (isCf(dir)) return dir;
    } catch {
      // not a dependency there
    }
  }
  try {
    const dir = path.join(String(npmRun("npm", ["root", "--global"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 })).trim(), "cf");
    if (isCf(dir)) return dir;
  } catch {
    // no npm, or no global cf
  }
  return null;
}

/**
 * Picks the CLI. Users without cf (or with cf signed out) get Wrangler, silently, exactly as before.
 * cf only when it can see the database in agent-cloud.json, so a cf signed in to another account never deploys there.
 */
export function chooseCli(
  project: string,
  s: Settings,
  deps: { env?: NodeJS.ProcessEnv; findCf?: (project: string) => string | null; run?: Runner } = {},
): CloudflareCli {
  const env = deps.env ?? process.env;
  const run = deps.run ?? runNode;
  const want = (env.AGENT_CLOUD_CLI ?? "").trim().toLowerCase() || "auto";
  if (!["auto", "cf", "wrangler"].includes(want)) throw new Error(`AGENT_CLOUD_CLI is "cf", "wrangler" or "auto" (it is "${env.AGENT_CLOUD_CLI}").`);
  const wrangler = wranglerCli(project, run);
  if (want === "wrangler") return wrangler;
  const dir = (deps.findCf ?? findCf)(project);
  if (!dir) {
    if (want === "cf") throw new Error("AGENT_CLOUD_CLI=cf, but the cf CLI isn't installed (npm install --global cf).");
    return wrangler;
  }
  const cf = cfCli(project, dir, run);
  if (want === "cf") return cf;
  const account = cf.account();
  if (!account) {
    console.warn("cf is installed but not signed in, so this uses Wrangler (`cf auth login` switches to cf).");
    return wrangler;
  }
  if (s.memory.d1.id && !cf.hasD1(s.memory.d1.id)) {
    console.warn(`cf is signed in as ${account}, but that account doesn't have the database in agent-cloud.json, so this uses Wrangler.`);
    return wrangler;
  }
  console.warn(`Using the cf CLI (signed in as ${account}).`);
  return cf;
}

/**
 * Writes the cf project for these settings into .agent-cloud/cf/: cloudflare.config.ts, wrangler.config.ts (the
 * Wrangler bundler's options), a package.json, and node_modules links to cf and Wrangler (the config imports
 * "cf/config", and cf bundles with the Wrangler it finds there). Returns the config's path.
 */
export function writeCfProject(project: string, s: Settings, cfDir: string): string {
  const dir = cfProjectDir(project);
  mkdirSync(path.join(buildDir(project), "assets"), { recursive: true });
  mkdirSync(path.join(dir, "node_modules"), { recursive: true });
  const version = (pkgDir: string) => json<{ version: string }>(readFileSync(path.join(pkgDir, "package.json"), "utf8")).version;
  const links: Record<string, string> = { cf: cfDir, wrangler: wranglerDir() };
  for (const [name, target] of Object.entries(links)) {
    const link = path.join(dir, "node_modules", name);
    let existing: ReturnType<typeof lstatSync> | undefined;
    try {
      existing = lstatSync(link);
    } catch {
      // not there yet
    }
    // Only ever the link itself is removed, never what it points at (your cf install, this package's Wrangler).
    if (existing?.isSymbolicLink()) unlinkSync(link);
    else if (existing) throw new Error(`${link} should be a link this command makes; move it away and try again.`);
    symlinkSync(path.resolve(target), link, "junction");
  }
  const generated = "// Generated by agent-cloud from agent-cloud.json; changes here are overwritten.";
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "agent-cloud-memory-server", private: true, type: "module", devDependencies: { cf: version(cfDir), wrangler: version(wranglerDir()) } }, null, 2) + "\n",
  );
  writeFileSync(
    path.join(dir, "wrangler.config.ts"),
    `${generated}\nimport { defineWranglerConfig } from "wrangler/experimental-config";\n\nexport default defineWranglerConfig({ assetsDirectory: "../assets" });\n`,
  );
  const file = path.join(dir, "cloudflare.config.ts");
  writeFileSync(file, cfConfigSource(dir, s));
  return file;
}

/** cloudflare.config.ts for these settings, with paths relative to `dir` (the folder it is written to). */
export function cfConfigSource(dir: string, s: Settings): string {
  const w = workerSpec(s);
  const q = (v: unknown) => JSON.stringify(v);
  return [
    "// Generated by agent-cloud from agent-cloud.json; changes here are overwritten.",
    'import { bindings, defineConfig, triggers } from "cf/config";',
    "",
    "export default defineConfig({",
    "  worker: {",
    `    name: ${q(w.name)},`,
    `    entrypoint: ${q(relativePath(dir, w.entry))},`,
    `    compatibilityDate: ${q(w.compatibilityDate)},`,
    `    compatibilityFlags: ${q(w.compatibilityFlags)},`,
    `    workersDev: ${!w.domain},`,
    "    previewUrls: false,",
    ...(w.domain ? [`    domains: [${q(w.domain)}],`] : []),
    "    observability: { enabled: true },",
    "    // Your skills, served over MCP: reachable only through the SKILLS binding, never as public files.",
    "    assets: { runWorkerFirst: true },",
    `    triggers: [${w.crons.map((c) => `triggers.scheduled({ schedule: ${q(c)} })`).join(", ")}],`,
    "    env: {",
    `      PUBLIC_URL: bindings.text(${q(w.vars.PUBLIC_URL)}),`,
    `      BIN_DAYS: bindings.text(${q(w.vars.BIN_DAYS)}),`,
    `      DB: bindings.d1({ name: ${q(w.d1.name)}, id: ${q(w.d1.id)} }),`,
    `      OAUTH_KV: bindings.kv({ id: ${q(w.kvId)} }),`,
    "      SKILLS: bindings.assets(),",
    "    },",
    "  },",
    "});",
    "",
  ].join("\n");
}

import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cfCli, cfConfigSource, cfProjectDir, chooseCli, findCf, type Runner, wranglerCli, writeCfProject } from "../src/cloudflare-cli.ts";
import { deploy } from "../src/deploy.ts";
import type { Settings } from "../src/project.ts";
import { packageRoot } from "../src/project.ts";
import { wranglerDir } from "../src/wrangler.ts";
import { quiet, world } from "./helpers.ts";

let w: Awaited<ReturnType<typeof world>> | undefined;
afterEach(() => w?.cleanup());

const DB_ID = "11111111-2222-3333-4444-555555555555";
const settingsOf = (project: string): Settings => {
  const s = JSON.parse(readFileSync(path.join(project, "agent-cloud.json"), "utf8")) as Settings;
  return { ...s, memory: { ...s.memory, d1: { ...s.memory.d1, id: DB_ID } } };
};

/** A stand-in cf install: a package folder named cf with its bin script. */
function fakeCf(root: string): string {
  const dir = path.join(root, "global", "cf");
  mkdirSync(path.join(dir, "bin"), { recursive: true });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "cf", version: "1.0.0" }));
  writeFileSync(path.join(dir, "bin", "cf"), "");
  return dir;
}

type Call = { tool: "cf" | "wrangler"; args: string[]; input?: string };

/** Records every command; answers cf and Wrangler the way they answer (their JSON shapes). */
function recorder(answers: { cfSignedIn?: boolean; cfSeesDb?: boolean } = {}) {
  const calls: Call[] = [];
  const run: Runner = (script, args, opts) => {
    const tool = path.basename(script) === "cf" ? "cf" : "wrangler";
    calls.push({ tool, args, input: opts.input });
    const a = args.join(" ");
    if (tool === "cf") {
      if (a === "auth whoami") return JSON.stringify(answers.cfSignedIn ? { authenticated: true, email: "me@example.com" } : { authenticated: false, error: "Not logged in" });
      if (a.startsWith("d1 get ")) {
        if (!answers.cfSeesDb) throw new Error("not found");
        return JSON.stringify({ uuid: args[2], name: "agent-memory" });
      }
      if (a.startsWith("d1 query ")) return JSON.stringify([{ results: [{ n: 3 }], success: true, meta: { changes: 0 } }]);
      if (a.startsWith("workers secrets list")) return JSON.stringify([{ name: "MCP_STATE_SECRET", type: "secret_text" }]);
      if (a.startsWith("deploy")) return "Deployed agent-memory\nhttps://agent-memory.example.workers.dev\n";
      return "";
    }
    if (a.startsWith("d1 execute")) return JSON.stringify([{ results: [{ n: 3 }], success: true, meta: { changes: 0 } }]);
    if (a.startsWith("secret list")) return JSON.stringify([{ name: "MCP_STATE_SECRET", type: "secret_text" }]);
    if (a.startsWith("deploy")) return "Deployed agent-memory\n";
    return "";
  };
  return { calls, run };
}

describe("choosing cf or Wrangler", () => {
  it("uses Wrangler, silently, when cf isn't installed (everyone's setup before cf)", async () => {
    w = await world();
    const r = recorder();
    let cli;
    const out = await quiet(() => (cli = chooseCli(w!.project, settingsOf(w!.project), { env: {}, findCf: () => null, run: r.run })));
    expect(cli!.name).toBe("Wrangler");
    expect(out).toBe("");
    expect(r.calls).toEqual([]);
  });

  it("uses Wrangler when cf is installed but signed out, and says how to switch", async () => {
    w = await world();
    const r = recorder({ cfSignedIn: false });
    let cli;
    const out = await quiet(() => (cli = chooseCli(w!.project, settingsOf(w!.project), { env: {}, findCf: () => fakeCf(w!.root), run: r.run })));
    expect(cli!.name).toBe("Wrangler");
    expect(out).toMatch(/cf auth login/);
  });

  it("uses cf when it is signed in to the account that has the database", async () => {
    w = await world();
    const r = recorder({ cfSignedIn: true, cfSeesDb: true });
    let cli;
    const out = await quiet(() => (cli = chooseCli(w!.project, settingsOf(w!.project), { env: {}, findCf: () => fakeCf(w!.root), run: r.run })));
    expect(cli!.name).toBe("cf");
    expect(out).toMatch(/cf CLI \(signed in as me@example.com\)/);
    expect(r.calls.map((c) => c.args.join(" "))).toEqual(["auth whoami", `d1 get ${DB_ID}`]);
  });

  it("uses Wrangler when cf is signed in to an account without the database", async () => {
    w = await world();
    const r = recorder({ cfSignedIn: true, cfSeesDb: false });
    let cli;
    const out = await quiet(() => (cli = chooseCli(w!.project, settingsOf(w!.project), { env: {}, findCf: () => fakeCf(w!.root), run: r.run })));
    expect(cli!.name).toBe("Wrangler");
    expect(out).toMatch(/doesn't have the database/);
  });

  it("before setup (no database id yet) a signed-in cf is enough", async () => {
    w = await world();
    const s = settingsOf(w.project);
    const r = recorder({ cfSignedIn: true });
    let cli;
    await quiet(() => (cli = chooseCli(w!.project, { ...s, memory: { ...s.memory, d1: { ...s.memory.d1, id: "" } } }, { env: {}, findCf: () => fakeCf(w!.root), run: r.run })));
    expect(cli!.name).toBe("cf");
    expect(r.calls.map((c) => c.args.join(" "))).toEqual(["auth whoami"]);
  });

  it("AGENT_CLOUD_CLI forces one; a bad value or a missing cf is an error", async () => {
    w = await world();
    const s = settingsOf(w.project);
    const r = recorder({ cfSignedIn: true, cfSeesDb: true });
    const noFind = () => {
      throw new Error("must not look for cf");
    };
    expect(chooseCli(w.project, s, { env: { AGENT_CLOUD_CLI: "wrangler" }, findCf: noFind, run: r.run }).name).toBe("Wrangler");
    expect(chooseCli(w.project, s, { env: { AGENT_CLOUD_CLI: "cf" }, findCf: () => fakeCf(w!.root), run: r.run }).name).toBe("cf");
    expect(r.calls).toEqual([]); // forced: no sign-in or database check
    expect(() => chooseCli(w!.project, s, { env: { AGENT_CLOUD_CLI: "cf" }, findCf: () => null, run: r.run })).toThrow(/isn't installed/);
    expect(() => chooseCli(w!.project, s, { env: { AGENT_CLOUD_CLI: "wranglr" }, findCf: () => null, run: r.run })).toThrow(/AGENT_CLOUD_CLI/);
  });

  it("finds a cf that the folder depends on", async () => {
    w = await world();
    const dir = path.join(w.project, "node_modules", "cf");
    mkdirSync(path.join(dir, "bin"), { recursive: true });
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "cf", version: "1.0.0" }));
    writeFileSync(path.join(dir, "bin", "cf"), "");
    expect(realpathSync(findCf(w.project)!)).toBe(realpathSync(dir));
  });
});

describe("the two backends", () => {
  it("Wrangler deploys exactly as before: migrations by database name, then deploy, with the generated wrangler.jsonc", async () => {
    w = await world();
    const s = settingsOf(w.project);
    const r = recorder();
    const out = await quiet(() => deploy(w!.project, s, { cli: wranglerCli(w!.project, r.run) }));
    const config = path.join(w.project, ".agent-cloud", "wrangler.jsonc");
    expect(r.calls.map((c) => [c.tool, ...c.args])).toEqual([
      ["wrangler", "d1", "migrations", "apply", "agent-memory", "--remote", "--config", config],
      ["wrangler", "deploy", "--config", config],
    ]);
    expect(out).toContain("Deployed agent-memory");
  });

  it("cf deploys with the database id, the package's migrations, and never provisions new resources", async () => {
    w = await world();
    const s = settingsOf(w.project);
    const r = recorder();
    const out = await quiet(() => deploy(w!.project, s, { cli: cfCli(w!.project, fakeCf(w!.root), r.run) }));
    expect(r.calls.map((c) => [c.tool, ...c.args])).toEqual([
      ["cf", "d1", "migrations", "apply", DB_ID, "--dir", path.join(packageRoot, "server", "migrations")],
      ["cf", "deploy", "--no-provision"],
    ]);
    expect(out).toContain("Skills served over MCP");
    expect(readFileSync(path.join(cfProjectDir(w.project), "cloudflare.config.ts"), "utf8")).toContain(`id: "${DB_ID}"`);
  });

  it("dry runs: Wrangler writes its bundle to .agent-cloud/dist; cf checks without provisioning", async () => {
    w = await world();
    const s = settingsOf(w.project);
    const r = recorder();
    await quiet(() => deploy(w!.project, s, { dryRun: true, cli: wranglerCli(w!.project, r.run) }));
    await quiet(() => deploy(w!.project, s, { dryRun: true, cli: cfCli(w!.project, fakeCf(w!.root), r.run) }));
    expect(r.calls.map((c) => [c.tool, ...c.args.slice(0, 3)])).toEqual([
      ["wrangler", "deploy", "--dry-run", "--outdir"],
      ["cf", "deploy", "--dry-run", "--no-provision"],
    ]);
  });

  it("both read the deployed database in the same shape and pass secrets on standard input, never as arguments", async () => {
    w = await world();
    const s = settingsOf(w.project);
    for (const cli of [wranglerCli(w.project, recorder().run), cfCli(w.project, fakeCf(w.root), recorder().run)]) {
      expect(cli.d1(s, "SELECT COUNT(*) AS n FROM notes")[0]!.results).toEqual([{ n: 3 }]);
      expect(cli.secretNames(s)).toEqual(["MCP_STATE_SECRET"]);
    }
    const wr = recorder();
    const cf = recorder();
    wranglerCli(w.project, wr.run).putSecret(s, "MCP_STATE_SECRET", "s3cret");
    cfCli(w.project, fakeCf(w.root), cf.run).putSecret(s, "MCP_STATE_SECRET", "s3cret");
    expect(wr.calls[0]!.args.slice(0, 3)).toEqual(["secret", "put", "MCP_STATE_SECRET"]);
    expect(cf.calls[0]!.args).toEqual(["workers", "secrets", "update", "MCP_STATE_SECRET", "--worker", s.memory.worker, "--type", "secret_text"]);
    for (const call of [...wr.calls, ...cf.calls]) {
      expect(call.input).toBe("s3cret");
      expect(call.args.join(" ")).not.toContain("s3cret");
    }
  });

  it("the local database is always Wrangler's", async () => {
    w = await world();
    const r = recorder();
    wranglerCli(w.project, r.run).d1Local(settingsOf(w.project), "SELECT 1");
    expect(r.calls[0]!.args.slice(0, 4)).toEqual(["d1", "execute", "agent-memory", "--local"]);
  });
});

describe("the cf project", () => {
  it("describes the same Worker as the Wrangler config: name, address, bindings, the bin's daily run", async () => {
    w = await world();
    const s = settingsOf(w.project);
    const dir = cfProjectDir(w.project);
    const src = cfConfigSource(dir, s);
    expect(src).toContain('import { bindings, defineConfig, triggers } from "cf/config";');
    expect(src).toContain('name: "agent-memory",');
    expect(src).toContain("workersDev: true,");
    expect(src).not.toContain("domains:");
    expect(src).toContain('PUBLIC_URL: bindings.text("https://memory.example.com"),');
    expect(src).toContain('BIN_DAYS: bindings.text("14"),');
    expect(src).toContain(`DB: bindings.d1({ name: "agent-memory", id: "${DB_ID}" }),`);
    expect(src).toContain('OAUTH_KV: bindings.kv({ id: "kv-id" }),');
    expect(src).toContain("SKILLS: bindings.assets(),");
    expect(src).toContain('triggers: [triggers.scheduled({ schedule: "23 3 * * *" })],');
    const entry = /entrypoint: "([^"]+)"/.exec(src)![1]!;
    expect(path.resolve(dir, entry)).toBe(path.join(packageRoot, "server", "src", "index.ts"));

    const custom = cfConfigSource(dir, { ...s, memory: { ...s.memory, domain: "memory.example.com", binDays: 0 } });
    expect(custom).toContain("workersDev: false,");
    expect(custom).toContain('domains: ["memory.example.com"],');
    expect(custom).toContain("triggers: [],");
    expect(custom).toContain('BIN_DAYS: bindings.text("0"),');
  });

  it("links cf and the package's Wrangler (replacing old links, never what they point at) and finds the shared skills", async () => {
    w = await world();
    const s = settingsOf(w.project);
    const cf = fakeCf(w.root);
    writeCfProject(w.project, s, cf);
    writeCfProject(w.project, s, cf); // again: the links are replaced
    const dir = cfProjectDir(w.project);
    for (const [name, target] of [["cf", cf], ["wrangler", wranglerDir()]] as const) {
      expect(lstatSync(path.join(dir, "node_modules", name)).isSymbolicLink()).toBe(true);
      expect(realpathSync(path.join(dir, "node_modules", name))).toBe(realpathSync(target));
    }
    expect(readFileSync(path.join(cf, "package.json"), "utf8")).toContain('"cf"'); // the install is untouched
    expect(JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).devDependencies.cf).toBe("1.0.0");
    expect(readFileSync(path.join(dir, "wrangler.config.ts"), "utf8")).toContain('assetsDirectory: "../assets"');

    // Something that isn't a link where a link goes is left alone.
    const w2 = await world();
    try {
      mkdirSync(path.join(cfProjectDir(w2.project), "node_modules", "cf"), { recursive: true });
      expect(() => writeCfProject(w2.project, settingsOf(w2.project), cf)).toThrow(/should be a link/);
    } finally {
      w2.cleanup();
    }
  });
});

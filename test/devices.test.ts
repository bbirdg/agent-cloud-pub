import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { wranglerCli } from "../src/cloudflare-cli.ts";
import { main as device } from "../src/devices.ts";
import { readSettings } from "../src/project.ts";
import { buildDir, wranglerBin, wranglerConfigPath, writeWranglerConfig } from "../src/wrangler.ts";
import { quiet, world } from "./helpers.ts";

let w: Awaited<ReturnType<typeof world>> | undefined;
afterEach(() => w?.cleanup());

describe("device revoke on Wrangler's local database", () => {
  // Wrangler's local output has no row count: revoke always said "No active device" and recorded a revoke that never
  // happened. Run for real against a local D1, since that output is what broke.
  it("says what it revoked and records only a real revoke", { timeout: 180_000 }, async () => {
    w = await world();
    const project = w.project;
    const settings = readSettings(project);
    writeWranglerConfig(project, settings);
    execFileSync(process.execPath, [wranglerBin(), "d1", "migrations", "apply", settings.memory.d1.name, "--local", "--config", wranglerConfigPath(project)], {
      cwd: buildDir(project),
      input: "",
      stdio: ["pipe", "ignore", "ignore"],
    });
    const run = (...args: string[]) => quiet(() => device([...args, "--local", "--project", project]));

    await run("add", "old-laptop");
    expect(await run("revoke", "old-laptop")).toContain('Revoked "old-laptop"');
    expect(await run("revoke", "old-laptop")).toContain('No active device named "old-laptop"');
    expect(await run("revoke", "never-added")).toContain('No active device named "never-added"');

    const audit = wranglerCli(project).d1Local(settings, "SELECT action, detail FROM audit WHERE action = 'device-revoke'")[0]!.results;
    expect(audit).toEqual([{ action: "device-revoke", detail: "old-laptop" }]);
  });
});
